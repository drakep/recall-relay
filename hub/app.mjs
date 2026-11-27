// Recall Relay hub page. Owns the household inventory, the deterministic check (no AI
// key), the receipt reader (vision model on the visitor's own key) and the page state the
// assistant reads through website_* tools.
import { Relay, reportMarkdown } from "./relay.mjs";
import { classifyItem, parseInventory, searchPlan } from "./shared/recall-core.mjs";

import { PEER_LABELS } from "./peer-labels.mjs";

export { PEER_LABELS };

export const SAMPLE_INVENTORY = [
  "Graco high chair",
  "IKEA Malm dresser",
  "Jif peanut butter",
  "Philips CPAP machine",
  "Children's Tylenol",
  "2019 Toyota RAV4",
  "Fisher-Price Rock 'n Play sleeper",
  "Bounty paper towels",
].join("\n");

export class Hub {
  constructor(doc, { peers = {}, deps = null } = {}) {
    this.doc = doc;
    this.peers = peers; // {cpsc:{url,label,page}, ...}
    this.version = 0;
    this.lastResult = null;
    this.deps = deps;
    this.relay = deps ? new Relay(deps) : null;
  }

  // ------------------------------------------------------------- state & operations

  inventoryText() {
    return this.doc.querySelector("#inventory")?.value || "";
  }

  getState() {
    const items = parseInventory(this.inventoryText());
    return JSON.parse(JSON.stringify({
      version: this.version,
      items,
      sources: Object.entries(this.peers).map(([id, p]) => ({ id, name: p.label, network_url: p.url, page_url: p.page })),
      last_check: this.lastResult ? this.lastResult.items.map((it) => ({
        item: it.item,
        verdict: it.verdict,
        top: it.matches.slice(0, 2).map((m) => ({ id: m.id, title: m.title, date: m.date, url: m.url })),
        not_checked: it.errors.map((e) => e.label || e.source),
      })) : null,
    }));
  }

  /** Append items to the inventory, skipping duplicates. Returns the new state. */
  addItems(items) {
    if (!Array.isArray(items) || !items.length) return { ok: false, reason: "Give at least one item.", field: "items" };
    const current = parseInventory(this.inventoryText());
    const lower = new Set(current.map((x) => x.toLowerCase()));
    const added = [];
    for (const raw of items) {
      const item = String(raw).replace(/\s+/g, " ").trim().slice(0, 120);
      if (item.length < 2 || lower.has(item.toLowerCase())) continue;
      lower.add(item.toLowerCase());
      added.push(item);
    }
    if (current.length + added.length > 40) return { ok: false, reason: "The inventory holds at most 40 items.", field: "items" };
    const box = this.doc.querySelector("#inventory");
    if (box) box.value = [...current, ...added].join("\n");
    this.version += 1;
    this.updateCount();
    return { ok: true, added, ...this.getState() };
  }

  /** Classify items into the sources and search words a check would use. */
  classify(items) {
    const list = (Array.isArray(items) && items.length ? items : parseInventory(this.inventoryText())).slice(0, 40);
    return {
      ok: true,
      items: list.map((item) => {
        const plan = searchPlan(item);
        return {
          item,
          kind: plan.kind,
          sources: plan.sources.map((id) => ({ id, name: this.peers[id]?.label || id, network_tool: this.peers[id] ? new URL(this.peers[id].url).pathname.split("/").filter(Boolean).join("_") : id })),
          fda_categories: plan.fdaCategories,
          vehicle: plan.vehicle || null,
          search_words: plan.kind === "vehicle" ? `${plan.vehicle.year} ${plan.vehicle.make} ${plan.vehicle.model}` : plan.words.slice(0, 3).join(" "),
        };
      }),
    };
  }

  async runCheck() {
    if (!this.relay) throw new Error("Relay is not set up.");
    const text = this.inventoryText();
    if (!parseInventory(text).length) return { ok: false, reason: "Add at least one item first." };
    this.renderStart();
    const result = await this.relay.check(text, this.peers, { onItem: (item) => this.renderItem(item) });
    this.lastResult = result;
    this.version += 1;
    this.renderDone(result);
    return result;
  }

  // ------------------------------------------------------------- DOM helpers

  $(sel) { return this.doc.querySelector(sel); }

  el(tag, attrs = {}, ...kids) {
    const node = this.doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === "class") node.className = v;
      else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? "" : String(v));
    }
    for (const kid of kids.flat()) {
      if (kid === null || kid === undefined || kid === false) continue;
      node.append(typeof kid === "string" ? this.doc.createTextNode(kid) : kid);
    }
    return node;
  }

  updateCount() {
    const n = parseInventory(this.inventoryText()).length;
    const c = this.$("#inv-count");
    if (c) c.textContent = `${n} item${n === 1 ? "" : "s"}`;
    const preview = this.$("#routing");
    if (!preview) return;
    const chips = parseInventory(this.inventoryText()).slice(0, 40).map((line) => {
      const cls = classifyItem(line);
      return this.el("li", {}, this.el("span", { class: "route-item" }, line), ...cls.sources.map((s) => this.el("span", { class: `src src-${s}` }, PEER_LABELS[s]?.split(" ")[0] || s)));
    });
    preview.replaceChildren(...(chips.length ? chips : [this.el("li", { class: "muted" }, "Type items or use the sample home to see which recall site each one goes to.")]));
  }

  renderPeers() {
    const box = this.$("#peers");
    if (!box) return;
    box.replaceChildren(...Object.entries(this.peers).map(([id, p]) => {
      const info = this.relay?.peers.get(id);
      const status = info?.status || "not contacted";
      return this.el("li", { class: `peer peer-${status.replace(/\s/g, "-")}` },
        this.el("div", { class: "peer-head" },
          this.el("span", { class: `src src-${id}` }, p.label),
          this.el("span", { class: "peer-status" }, status === "ready" ? "discovered" : status)),
        this.el("code", { class: "peer-url" }, p.url),
        info?.status === "ready" ? this.el("p", { class: "peer-detail" }, `Front agent ${info.frontMan}; shares ${info.catalog.map((c) => c.name).join(", ")}.`) : null,
        info?.error ? this.el("p", { class: "peer-error" }, info.error) : null,
        this.el("a", { href: p.page, target: "_blank", rel: "noopener" }, "Open site ↗"));
    }));
  }

  renderStart() {
    this.$("#results-list")?.replaceChildren();
    const s = this.$("#results-summary");
    if (s) s.textContent = "Checking… each source site is asked for consent first.";
    const btn = this.$("#check-btn");
    if (btn) btn.disabled = true;
    this.$("#report-actions")?.setAttribute("hidden", "");
  }

  renderItem(item) {
    const list = this.$("#results-list");
    if (!list) return;
    const verdictText = { likely: "Likely recalled", possible: "Possible match", none: item.checkedAll ? "No match found" : "Not fully checked" }[item.verdict];
    const verdictClass = item.verdict === "none" && !item.checkedAll ? "unknown" : item.verdict;
    const matches = item.matches.slice(0, 3).map((m) => this.el("li", { class: "match" },
      this.el("div", { class: "match-top" }, this.el("span", { class: `src src-${m.source}` }, PEER_LABELS[m.source]?.split(" ")[0] || m.source), this.el("span", { class: "date" }, m.date), this.el("span", { class: "rid" }, m.id), m.park_it ? this.el("span", { class: "flag danger" }, "Park it") : null),
      this.el("a", { href: m.url, target: "_blank", rel: "noopener", class: "match-title" }, m.title),
      m.hazard ? this.el("p", { class: "match-hazard" }, m.hazard) : null,
      m.remedy ? this.el("p", { class: "match-remedy" }, this.el("strong", {}, "Remedy: "), m.remedy) : null));
    const searched = this.el("details", { class: "cite" }, this.el("summary", {}, `Sources checked (${item.searched.length})`),
      this.el("ul", {}, ...item.searched.map((s) => this.el("li", {}, `${s.label} · ${s.action} · ${s.found} found — `, ...s.query_urls.map((u) => this.el("a", { href: u, target: "_blank", rel: "noopener" }, "API query")))),
        ...item.errors.map((e) => this.el("li", { class: "peer-error" }, `Not checked: ${e.label || e.source}: ${e.error}`))));
    list.append(this.el("li", { class: `result result-${verdictClass}` },
      this.el("div", { class: "result-head" }, this.el("h3", {}, item.item), this.el("span", { class: `verdict v-${verdictClass}` }, verdictText)),
      matches.length ? this.el("ol", { class: "matches" }, matches) : this.el("p", { class: "muted" }, item.checkedAll ? "No published recall matched these words in the sources checked. This is not a safety guarantee; check model numbers on the official sites." : "Some sources could not be checked, so this item has no answer yet."),
      searched));
    this.renderPeers();
  }

  renderDone(result) {
    const counts = { likely: 0, possible: 0, none: 0 };
    for (const it of result.items) counts[it.verdict]++;
    const s = this.$("#results-summary");
    if (s) s.textContent = `${result.items.length} items checked: ${counts.likely} likely recalled, ${counts.possible} possible matches, ${counts.none} with no match found.`;
    const btn = this.$("#check-btn");
    if (btn) btn.disabled = false;
    this.$("#report-actions")?.removeAttribute("hidden");
    this.renderPeers();
  }

  downloadReport() {
    if (!this.lastResult) return;
    const blob = new Blob([reportMarkdown(this.lastResult)], { type: "text/markdown" });
    const a = this.el("a", { href: URL.createObjectURL(blob), download: "recall-relay-report.md" });
    this.doc.body.append(a);
    a.click();
    a.remove();
  }

  // ------------------------------------------------------------- consent

  consentDialog({ origin, purpose, label }) {
    return new Promise((resolve) => {
      const dialog = this.el("dialog", { class: "consent", "aria-labelledby": "consent-title" });
      const done = (answer) => { dialog.close(answer); };
      dialog.append(
        this.el("h2", { id: "consent-title", tabindex: "-1" }, `Contact ${label}?`),
        this.el("p", {}, this.el("strong", {}, "Destination: "), this.el("code", {}, new URL(origin).host)),
        this.el("p", {}, this.el("strong", {}, "Purpose: "), purpose),
        this.el("p", { class: "muted" }, "No AI key, cookies or personal details are sent. You can decline; that source is then skipped and marked as not checked."),
        this.el("div", { class: "consent-actions" },
          this.el("button", { class: "primary", onclick: () => done("allow") }, "Allow once"),
          this.el("button", { class: "btn-ghost", onclick: () => done("always") }, "Allow for this visit"),
          this.el("button", { class: "btn-ghost", onclick: () => done("decline") }, "Decline")));
      dialog.addEventListener("close", () => { dialog.remove(); resolve(dialog.returnValue || "decline"); });
      this.doc.body.append(dialog);
      dialog.showModal();
      dialog.querySelector("h2").focus();
    });
  }

  // ------------------------------------------------------------- receipt reader

  /** The visitor's active BYOK router, model and key from the runtime, or null. */
  visionTarget() {
    const engine = globalThis.window?.__nsweb?.engine;
    if (!engine || !engine.byokKey || engine.byokKey === "demo") return null;
    const base = engine.userRouter?.baseUrl || engine.routerOverride || "";
    if (!/^https?:\/\//.test(base)) return null;
    return { base: base.replace(/\/$/, ""), key: engine.byokKey, model: engine.modelOverride || engine.top?.network?.config?.llm_config?.model_name || "" };
  }

  refreshReceiptAvailability() {
    const target = this.visionTarget();
    const input = this.$("#receipt");
    const note = this.$("#receipt-note");
    if (input) input.disabled = !target;
    if (note) note.textContent = target
      ? `Uses your model ${target.model || "(router default)"} at ${new URL(target.base).host}. The photo goes only to that provider, with your key. Pick a model that accepts images.`
      : "Add your AI key in the assistant's AI model settings to read a receipt photo with a vision model. Typing items works without a key.";
  }

  async readReceipt(file) {
    const target = this.visionTarget();
    if (!target) return { ok: false, reason: "No AI key is set." };
    if (!file || !/^image\//.test(file.type)) return { ok: false, reason: "Choose an image file." };
    if (file.size > 8 * 1024 * 1024) return { ok: false, reason: "The photo is over 8 MB. Use a smaller one." };
    const dataUrl = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(file); });
    const response = await fetch(`${target.base}/chat/completions`, {
      method: "POST",
      credentials: "omit",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${target.key}` },
      body: JSON.stringify({
        model: target.model,
        messages: [
          { role: "system", content: "You read shopping receipts. Return only JSON: {\"items\":[\"brand and product name\", ...]}. Expand abbreviations when obvious, drop prices, taxes, bags, coupons and store lines. At most 30 items." },
          { role: "user", content: [{ type: "text", text: "List the products on this receipt." }, { type: "image_url", image_url: { url: dataUrl } }] },
        ],
        temperature: 0,
      }),
    });
    if (!response.ok) return { ok: false, reason: `The provider answered HTTP ${response.status}. The model may not accept images.` };
    const data = await response.json();
    const text = data?.choices?.[0]?.message?.content || "";
    return parseReceiptItems(text);
  }
}

/** Pull {"items":[...]} out of a model reply, tolerating code fences and prose. */
export function parseReceiptItems(text) {
  const match = String(text).match(/\{[\s\S]*\}/);
  try {
    const obj = JSON.parse(match ? match[0] : text);
    const items = (obj.items || []).map((x) => String(x).replace(/\s+/g, " ").trim()).filter((x) => x.length >= 2).slice(0, 30);
    return items.length ? { ok: true, items } : { ok: false, reason: "No products were found on the receipt." };
  } catch {
    return { ok: false, reason: "The model's reply was not the expected list." };
  }
}

/** Boot the page in a browser. */
export async function startHub() {
  const [{ AgentNetwork, validateNetwork }, { ActionBridgeClient }] = await Promise.all([
    import("./runtime/kernel.js"),
    import("./runtime/action-transport.js"),
  ]);
  const site = await (await fetch("./hub.config.json")).json();
  let hub;
  const deps = {
    fetch: (url, init) => fetch(url, init),
    consent: (info) => hub.consentDialog(info),
    validate: (config, name) => {
      const { errors } = validateNetwork(new AgentNetwork(config, name));
      if (errors.length) throw new Error(`Invalid network ${name}: ${errors.join("; ")}`);
    },
    bridge: (url, brand) => new ActionBridgeClient(url, brand),
    onEvent: (e) => {
      const log = document.querySelector("#trace");
      if (!log) return;
      const text = e.kind === "call" ? `→ ${e.id}.${e.action} ${JSON.stringify(e.args)}`
        : e.kind === "discovered" ? `✓ discovered ${e.network} at ${e.origin} (front agent ${e.frontMan}; reads: ${e.actions.join(", ")})`
          : e.kind === "consent" ? `? consent for ${e.origin}: ${e.answer}` : `✗ ${e.origin}: ${e.error}`;
      log.append(Object.assign(document.createElement("li"), { textContent: text }));
    },
  };
  hub = new Hub(document, { peers: site.peers, deps });
  Hub.page = hub;
  const box = document.querySelector("#inventory");
  box.addEventListener("input", () => hub.updateCount());
  document.querySelector("#sample-btn").addEventListener("click", () => { box.value = SAMPLE_INVENTORY; hub.updateCount(); });
  document.querySelector("#clear-btn").addEventListener("click", () => { box.value = ""; hub.updateCount(); });
  document.querySelector("#check-form").addEventListener("submit", (event) => {
    event.preventDefault();
    hub.runCheck().catch((error) => {
      document.querySelector("#results-summary").textContent = `The check stopped: ${error.message}`;
      document.querySelector("#check-btn").disabled = false;
    });
  });
  document.querySelector("#download-btn").addEventListener("click", () => hub.downloadReport());
  const receipt = document.querySelector("#receipt");
  receipt.addEventListener("change", async () => {
    const status = document.querySelector("#receipt-status");
    status.textContent = "Reading the receipt…";
    try {
      const out = await hub.readReceipt(receipt.files[0]);
      if (!out.ok) { status.textContent = out.reason; return; }
      const res = hub.addItems(out.items);
      status.textContent = res.ok ? `Added ${res.added.length} item(s) from the receipt. Check them before running the check.` : res.reason;
    } catch (error) {
      status.textContent = `Could not read the receipt: ${error.message}`;
    } finally {
      receipt.value = "";
    }
  });
  hub.updateCount();
  hub.renderPeers();
  hub.refreshReceiptAvailability();
  // The runtime boots in site.js; re-check once it has loaded saved AI settings.
  setInterval(() => hub.refreshReceiptAvailability(), 2000);
  return hub;
}

if (typeof window !== "undefined" && typeof document !== "undefined" && document.querySelector("#inventory")) {
  await startHub();
}
