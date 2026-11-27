// Deterministic Recall Relay: discover the source sites' published agent networks and
// run their shared read actions, with no LLM. The page uses it when no AI key is set,
// and the assistant's flow mirrors it with an LLM.
//
// Discovery follows MVP spec section 3.2: the peer URL's last path component is the
// network name, agent-manifest.json is fetched from the preceding path, the entry whose
// name matches exactly is selected (or the call fails), and the network definition it
// names is fetched and validated before anything runs. Every origin is contacted only
// after the consent callback approves it. The source's reads run in a hidden frame on the
// source's own origin, through its bridge, exactly as when a peer agent calls them.
import { classifyItem, matchItem, searchPlan, parseInventory } from "./shared/recall-core.mjs";

export const SOURCE_TOOLS = {
  cpsc: (plan) => [{ action: "search_recalls", args: compact({ product: plan.product, brand: plan.brand }) }],
  openfda: (plan) => plan.fdaCategories.map((c) => ({ action: `search_${c}_recalls`, args: { terms: plan.words.slice(0, 3).join(" ") } })),
  nhtsa: (plan) => [{ action: "vehicle_recalls", args: { make: plan.vehicle.make, model: plan.vehicle.model, year: plan.vehicle.year } }],
};

function compact(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== "" && v !== undefined && v !== null));
}

/** Split a peer network URL into its site base and network name (spec 3.2 step 1). */
export function splitNetworkUrl(networkUrl) {
  const url = new URL(networkUrl);
  if (!/^https?:$/.test(url.protocol)) throw new Error(`Peer URL must be http(s): ${networkUrl}`);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !loopback) throw new Error(`Peer URL must use HTTPS: ${networkUrl}`);
  const parts = url.pathname.replace(/\/$/, "").split("/");
  const name = parts.pop();
  if (!name) throw new Error(`Peer URL has no network name: ${networkUrl}`);
  return { base: `${url.origin}${parts.join("/")}`, name, origin: url.origin };
}

export class Relay {
  /**
   * deps.fetch: fetch implementation (credentials are never included).
   * deps.consent({origin, purpose, label}): resolves "allow" | "always" | "decline".
   * deps.validate(config, name): throws when the network is invalid (runtime kernel).
   * deps.bridge(url, brand): returns {connect(), request(type, payload), dispose()}.
   * deps.limits: {maxItems, maxRemoteCalls, timeoutMs}.
   */
  constructor(deps) {
    this.deps = deps;
    this.limits = { maxItems: 25, maxRemoteCalls: 60, timeoutMs: 90000, ...(deps.limits || {}) };
    this.approved = new Set();
    this.peers = new Map();
    this.log = [];
    this.seq = 0;
  }

  note(kind, detail) {
    const entry = { at: new Date().toISOString(), kind, ...detail };
    this.log.push(entry);
    this.deps.onEvent?.(entry);
    return entry;
  }

  async ensureConsent(origin, purpose, label) {
    if (this.approved.has(origin)) return true;
    const answer = await this.deps.consent({ origin, purpose, label });
    this.note("consent", { origin, label, answer });
    if (answer === "always") this.approved.add(origin);
    return answer === "allow" || answer === "always";
  }

  /** Resolve, fetch and validate one peer network. Returns the peer record or throws. */
  async discover(id, networkUrl, label) {
    if (this.peers.get(id)?.status === "ready") return this.peers.get(id);
    const { base, name, origin } = splitNetworkUrl(networkUrl);
    const ok = await this.ensureConsent(origin, `Read the public agent manifest and network "${name}", then run its shared recall search reads in a hidden frame on that site. Only item words are sent.`, label);
    if (!ok) {
      const declined = { id, label, networkUrl, origin, status: "declined", error: `You declined to contact ${new URL(origin).host}. Nothing was fetched.` };
      this.peers.set(id, declined);
      return declined;
    }
    const peer = { id, label, networkUrl, origin, base, name, status: "pending" };
    try {
      const manifestUrl = `${base}/agent-manifest.json`;
      const manifest = await this.getJson(manifestUrl);
      const entry = (manifest.networks || []).find((n) => n && n.name === name);
      if (!entry) throw new Error(`${manifestUrl} publishes no network named exactly "${name}".`);
      if (typeof entry.hocon !== "string" || !entry.front_man) throw new Error(`Manifest entry for ${name} lacks hocon or front_man.`);
      const defUrl = new URL(entry.hocon, `${base}/`).href;
      const config = await this.getJson(defUrl);
      this.deps.validate(config, name);
      const front = (config.tools || []).find((t) => t.name === entry.front_man);
      if (!front) throw new Error(`Front agent ${entry.front_man} is not defined in ${defUrl}.`);
      if (!manifest.actions?.bridge) throw new Error(`${name} shares no action bridge, so its reads cannot run here.`);
      const bridgeUrl = new URL(manifest.actions.bridge, `${base}/`).href;
      if (new URL(bridgeUrl).origin !== origin) throw new Error("Action bridge must be on the peer's own origin.");
      const client = this.deps.bridge(bridgeUrl, manifest.brand);
      await client.connect();
      const catalog = await client.request("catalog");
      client.dispose();
      Object.assign(peer, {
        status: "ready",
        brand: manifest.brand,
        description: entry.description || config.metadata?.description || "",
        frontMan: entry.front_man,
        agents: (config.tools || []).map((t) => t.name),
        manifestUrl,
        definitionUrl: defUrl,
        bridgeUrl,
        catalog: (catalog || []).map((c) => ({ name: c.name, effect: c.effect, description: c.description })),
      });
      this.note("discovered", { id, origin, network: name, frontMan: entry.front_man, actions: peer.catalog.map((c) => c.name) });
    } catch (error) {
      peer.status = "error";
      peer.error = String(error.message || error);
      this.note("error", { id, origin, error: peer.error });
    }
    this.peers.set(id, peer);
    return peer;
  }

  async getJson(url) {
    const response = await this.deps.fetch(url, { credentials: "omit" });
    if (!response.ok) throw new Error(`${url} answered HTTP ${response.status}`);
    return response.json();
  }

  /** Run one shared read action on a peer through a fresh bridge frame. */
  async callPeer(peer, action, args) {
    if (peer.status !== "ready") throw new Error(peer.error || `${peer.label} is not available.`);
    if (!peer.catalog.some((c) => c.name === action && c.effect === "read")) throw new Error(`${peer.label} does not share the read "${action}".`);
    if (++this.remoteCalls > this.limits.maxRemoteCalls) throw new Error("Over the remote call budget for one check.");
    if (Date.now() > this.deadline) throw new Error("Over the time budget for one check.");
    // One bridge frame per peer per check; requests on it run one at a time.
    if (!peer.client) {
      peer.client = this.deps.bridge(peer.bridgeUrl, peer.brand);
      await peer.client.connect();
    }
    const requestId = `relay-${Date.now().toString(36)}-${++this.seq}`;
    this.note("call", { id: peer.id, action, args });
    try {
      return await peer.client.request("execute", { name: action, args, requestId });
    } catch (error) {
      peer.client.dispose();
      peer.client = null;
      throw error;
    }
  }

  closeBridges() {
    for (const peer of this.peers.values()) {
      peer.client?.dispose();
      peer.client = null;
    }
  }

  /**
   * Check a household inventory. peers: {cpsc:{url,label}, openfda:{...}, nhtsa:{...}}.
   * Returns {items:[{item, verdict, matches, searched, errors}], peers, log}.
   */
  async check(inventoryText, peers, { onItem } = {}) {
    const lines = parseInventory(inventoryText).slice(0, this.limits.maxItems);
    this.remoteCalls = 0;
    this.deadline = Date.now() + this.limits.timeoutMs;
    const needed = new Set(lines.flatMap((l) => classifyItem(l).sources));
    for (const id of ["cpsc", "openfda", "nhtsa"]) {
      if (needed.has(id) && peers[id]) await this.discover(id, peers[id].url, peers[id].label);
    }
    const items = [];
    for (const line of lines) {
      const plan = searchPlan(line);
      const records = [];
      const searched = [];
      const errors = [];
      for (const id of plan.sources) {
        const peer = this.peers.get(id);
        if (!peer) { errors.push({ source: id, error: "No peer configured." }); continue; }
        if (peer.status !== "ready") { errors.push({ source: id, label: peer.label, error: peer.error }); continue; }
        for (const call of SOURCE_TOOLS[id](plan)) {
          try {
            const result = await this.callPeer(peer, call.action, call.args);
            if (result?.ok === false) { errors.push({ source: id, label: peer.label, error: result.reason }); continue; }
            searched.push({ source: id, label: peer.label, action: call.action, args: call.args, query_urls: result.query_urls || [], found: result.total_found ?? (result.results || []).length });
            records.push(...(result.results || []));
          } catch (error) {
            errors.push({ source: id, label: peer.label, error: String(error.message || error) });
          }
        }
      }
      const match = matchItem(line, records);
      const item = { ...match, searched, errors, checkedAll: errors.length === 0 };
      items.push(item);
      onItem?.(item);
    }
    this.closeBridges();
    const peerInfo = {};
    for (const [id, p] of this.peers) {
      const { client, ...rest } = p;
      peerInfo[id] = rest;
    }
    return { items, peers: peerInfo, log: this.log };
  }
}

/** A plain-text report a visitor can save or share. */
export function reportMarkdown(result, when = new Date()) {
  const label = { likely: "LIKELY RECALLED", possible: "POSSIBLE MATCH", none: "No matching recall found in the sources checked" };
  const lines = [`# Recall Relay household check`, ``, `Checked ${when.toISOString().slice(0, 16).replace("T", " ")} UTC. "No match" never means safe: it means no published recall matched these words.`, ``];
  for (const it of result.items) {
    lines.push(`## ${it.item} - ${label[it.verdict]}`);
    for (const m of it.matches.slice(0, 3)) lines.push(`- [${m.title}](${m.url}) (${m.date}, ${m.id})${m.hazard ? ` - ${m.hazard}` : ""}`);
    for (const s of it.searched) for (const q of s.query_urls) lines.push(`  - searched ${s.label}: ${q}`);
    for (const e of it.errors) lines.push(`  - could not check ${e.label || e.source}: ${e.error}`);
    lines.push("");
  }
  return lines.join("\n");
}
