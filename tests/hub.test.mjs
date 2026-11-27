// Tests for the hub: its published network and peer links, the deterministic relay
// (discovery, consent, validation, fail-closed, budgets), its page actions, and the
// runtime's consent gate when the agent calls a source network.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { AgentNetwork, validateNetwork } from "../vendor/agentify-website/runtime/kernel.js";
import { ActionRegistry } from "../vendor/agentify-website/runtime/actions.js";
import { buildToolTable, runAgent } from "../vendor/agentify-website/runtime/runner.js";
import { TraceBus } from "../vendor/agentify-website/runtime/trace.js";
import { Relay, splitNetworkUrl, reportMarkdown } from "../dist/local/hub/relay.mjs";
import { Hub, parseReceiptItems } from "../dist/local/hub/app.mjs";
import { hubNetwork, hubManifest, peerUrls } from "../hub/build-hub.mjs";
import { ScriptedModel } from "./scripted_model.mjs";

const DIST = fileURLToPath(new URL("../dist/local/", import.meta.url));
const deploy = JSON.parse(await readFile(new URL("../config/deploy.json", import.meta.url), "utf8"));
const LOCAL = deploy.profiles.local;
const json = async (p) => JSON.parse(await readFile(p, "utf8"));

// ------------------------------------------------------------------ published network

test("hub network names the three source networks by exact URL, with labels and allowed origins", async () => {
  const config = await json(`${DIST}hub/recall_relay.network.json`);
  const manifest = await json(`${DIST}hub/agent-manifest.json`);
  const urls = Object.values(peerUrls(LOCAL));
  const front = config.tools.find((t) => t.name === "recall_relay_assistant");
  for (const u of urls) {
    assert.ok(front.tools.includes(u), `front agent links ${u}`);
    assert.ok(config.link_labels[u], `consent label for ${u}`);
    assert.ok(manifest.allowed_peers.includes(new URL(u).origin));
  }
  assert.ok(front.tools.includes("household_triage"), "two-agent network");
  assert.equal(manifest.allowed_peers.length, 3);
  const links = await json(`${DIST}hub/links.json`);
  assert.deepEqual(Object.values(links.networks.recall_relay).sort(), urls.sort());
  const { errors, externals } = validateNetwork(new AgentNetwork(config, "recall_relay"));
  assert.deepEqual(errors, []);
  assert.deepEqual(externals.sort(), urls.sort());
});

test("production profile uses HTTPS for every peer, and sly_data is never forwarded", async () => {
  const net = await hubNetwork(deploy.profiles.production);
  for (const u of Object.values(peerUrls(deploy.profiles.production))) assert.match(u, /^https:\/\//);
  for (const agent of net.tools) assert.equal(agent.allow, undefined, "no private-context allow rules: deny by default");
  const m = hubManifest(deploy.profiles.production);
  assert.ok(m.allowed_peers.every((o) => o.startsWith("https://")));
  assert.notEqual(m.llm_router.base_url, undefined);
});

// ------------------------------------------------------------------ runtime consent gate

function hubContext(config, manifest, model, { consent, resolveRemote }) {
  const network = new AgentNetwork(config, "recall_relay");
  return {
    network,
    manifest,
    actions: new ActionRegistry(),
    baseOrigin: LOCAL.hub,
    displayOrigin: new URL(LOCAL.hub).host,
    trace: new TraceBus(),
    isTop: true,
    frontMan: network.findFrontMan(),
    history: [],
    llm: model,
    requestConsent: consent,
    resolveRemote,
    composition: { remoteCalls: 0, agentCalls: 0, started: Date.now(), remoteTargets: new Set() },
  };
}

test("runtime offers the source networks as tools without contacting them", async () => {
  const config = await json(`${DIST}hub/recall_relay.network.json`);
  const manifest = await json(`${DIST}hub/agent-manifest.json`);
  let contacted = 0;
  const ctx = hubContext(config, manifest, null, { consent: async () => "allow", resolveRemote: async () => { contacted++; } });
  const spec = ctx.network.getAgentSpec("recall_relay_assistant");
  const table = await buildToolTable(ctx, spec, [], null);
  for (const name of ["cpsc_recalls", "openfda_recalls", "nhtsa_recalls", "household_triage"]) assert.ok(table.toolByName.has(name), name);
  assert.equal(contacted, 0, "building the tool list fetches nothing from peers");
});

test("a declined consent card means the peer is never fetched, and the agent is told", async () => {
  const config = await json(`${DIST}hub/recall_relay.network.json`);
  const manifest = await json(`${DIST}hub/agent-manifest.json`);
  const cards = [];
  let contacted = 0;
  const model = new ScriptedModel([
    { tool: "cpsc_recalls", arguments: { request: "Find recalls for: graco high chair. Give links." } },
    { text: "I could not ask the CPSC Recall Desk because you declined." },
  ]);
  const ctx = hubContext(config, manifest, model, {
    consent: async (info) => { cards.push(info); return "decline"; },
    resolveRemote: async () => { contacted++; throw new Error("must not be called"); },
  });
  const result = await runAgent(ctx, "recall_relay_assistant", "Is my Graco high chair recalled?", null, []);
  assert.equal(contacted, 0);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].peerOrigin, "localhost:8091");
  assert.equal(cards[0].peerLabel, "CPSC Recall Desk");
  assert.match(cards[0].requestText, /graco high chair/);
  const toolMessages = model.calls[1].messages.filter((m) => m.role === "tool").map((m) => m.content).join(" ");
  assert.match(toolMessages, /declined to contact localhost:8091/);
  assert.match(result.text || JSON.stringify(result), /declined/);
});

// ------------------------------------------------------------------ deterministic relay

const PEERS = {
  cpsc: { url: "http://localhost:8091/cpsc_recalls", label: "CPSC Recall Desk" },
  openfda: { url: "http://localhost:8092/openfda_recalls", label: "FDA Recall Desk" },
  nhtsa: { url: "http://localhost:8093/nhtsa_recalls", label: "Vehicle Recall Desk" },
};

/** Serve the built dist/local files for the three peers as a fetch stand-in. */
async function distFetch(overrides = {}) {
  const calls = [];
  const ports = { 8091: "cpsc", 8092: "openfda", 8093: "nhtsa" };
  const impl = async (url, init = {}) => {
    calls.push({ url, init });
    if (overrides[url]) return overrides[url]();
    const u = new URL(url);
    const dir = ports[u.port];
    try {
      const body = await readFile(`${DIST}${dir}${u.pathname}`, "utf8");
      return { ok: true, status: 200, json: async () => JSON.parse(body) };
    } catch {
      return { ok: false, status: 404, json: async () => ({}) };
    }
  };
  impl.calls = calls;
  return impl;
}

function fakeBridge(log, answers) {
  return (url) => ({
    url,
    async connect() { log.push(["connect", url]); },
    async request(type, payload) {
      log.push([type, url, payload]);
      if (type === "catalog") return answers.catalog(url);
      return answers.execute(url, payload);
    },
    dispose() { log.push(["dispose", url]); },
  });
}

const CATALOGS = {
  8091: [{ name: "search_recalls", effect: "read" }],
  8092: [{ name: "search_food_recalls", effect: "read" }, { name: "search_drug_recalls", effect: "read" }, { name: "search_device_recalls", effect: "read" }],
  8093: [{ name: "vehicle_recalls", effect: "read" }],
};

function validate(config, name) {
  const { errors } = validateNetwork(new AgentNetwork(config, name));
  if (errors.length) throw new Error(errors.join("; "));
}

test("relay: consent, exact-name discovery, validation, bridge reads and cited results", async () => {
  const log = [];
  const fetchImpl = await distFetch();
  const consents = [];
  const relay = new Relay({
    fetch: fetchImpl,
    consent: async (info) => { consents.push(info.origin); return "allow"; },
    validate,
    bridge: fakeBridge(log, {
      catalog: (url) => CATALOGS[new URL(url).port],
      execute: (url, p) => ({
        ok: true,
        query_urls: [`https://api.example/${p.name}`],
        total_found: 1,
        results: p.name === "vehicle_recalls"
          ? [{ source: "nhtsa", id: "NHTSA-20V682000", title: "Toyota: FUEL PUMP", date: "2020-11-04", url: "https://www.nhtsa.gov/recalls?nhtsaId=20V682000" }]
          : p.name === "search_food_recalls"
            ? [{ source: "openfda", id: "FDA-F-1126-2022", title: "The JM Smucker Company LLC: JIF CREAMY PEANUT BUTTER", products: ["JIF PEANUT BUTTER"], date: "2022-05-20", url: "https://api.fda.gov/food/enforcement.json?search=recall_number:%22F-1126-2022%22" }]
            : [],
      }),
    }),
  });
  const out = await relay.check("Jif peanut butter\n2019 Toyota RAV4\nBounty paper towels", PEERS);
  assert.deepEqual(consents, ["http://localhost:8091", "http://localhost:8092", "http://localhost:8093"]);
  // Before consent nothing is fetched; after it, the manifest comes first, then the definition.
  const urls = fetchImpl.calls.map((c) => c.url);
  assert.equal(urls[0], "http://localhost:8091/agent-manifest.json");
  assert.equal(urls[1], "http://localhost:8091/cpsc_recalls.network.json");
  assert.ok(fetchImpl.calls.every((c) => c.init.credentials === "omit" && !c.init.headers?.Authorization), "no credentials to peers");
  assert.ok(log.some(([t, u]) => t === "connect" && u === "http://localhost:8092/bridge/action-bridge.html"));
  const byItem = Object.fromEntries(out.items.map((i) => [i.item, i]));
  assert.equal(byItem["Jif peanut butter"].verdict, "likely");
  assert.equal(byItem["2019 Toyota RAV4"].verdict, "likely");
  assert.equal(byItem["Bounty paper towels"].verdict, "none");
  assert.equal(byItem["Bounty paper towels"].checkedAll, true);
  assert.equal(out.peers.cpsc.frontMan, "cpsc_recall_desk");
  assert.ok(log.filter(([t]) => t === "dispose").length >= 3, "bridge frames are closed");
  const md = reportMarkdown(out);
  assert.match(md, /JIF CREAMY PEANUT BUTTER\]\(https:\/\/api\.fda\.gov/);
  assert.match(md, /never means safe/);
});

test("relay: a declined origin is never fetched and its items are reported as not checked", async () => {
  const fetchImpl = await distFetch();
  const relay = new Relay({ fetch: fetchImpl, consent: async () => "decline", validate, bridge: () => { throw new Error("no bridge"); } });
  const out = await relay.check("IKEA Malm dresser", PEERS);
  assert.equal(fetchImpl.calls.length, 0);
  assert.equal(out.items[0].checkedAll, false);
  assert.match(out.items[0].errors[0].error, /declined/);
  assert.equal(out.peers.cpsc.status, "declined");
});

test("relay: no exact network name in the manifest fails closed", async () => {
  const fetchImpl = await distFetch();
  const relay = new Relay({ fetch: fetchImpl, consent: async () => "allow", validate, bridge: () => { throw new Error("no bridge"); } });
  const peer = await relay.discover("cpsc", "http://localhost:8091/cpsc_recall", "CPSC");
  assert.equal(peer.status, "error");
  assert.match(peer.error, /no network named exactly "cpsc_recall"/);
});

test("relay: an invalid network definition is rejected before anything runs", async () => {
  const fetchImpl = await distFetch({
    "http://localhost:8091/cpsc_recalls.network.json": () => ({ ok: true, status: 200, json: async () => ({ tools: [{ name: "cpsc_recall_desk", function: { description: "x" }, instructions: "y", tools: ["ghost_agent"] }] }) }),
  });
  let bridged = false;
  const relay = new Relay({ fetch: fetchImpl, consent: async () => "allow", validate, bridge: () => { bridged = true; } });
  const peer = await relay.discover("cpsc", PEERS.cpsc.url, "CPSC");
  assert.equal(peer.status, "error");
  assert.equal(bridged, false);
});

test("relay: http peers are refused except on loopback; remote-call budget is enforced", async () => {
  assert.throws(() => splitNetworkUrl("http://peer.example/x/net"), /HTTPS/);
  assert.deepEqual(splitNetworkUrl("https://peer.example/agents/transit"), { base: "https://peer.example/agents", name: "transit", origin: "https://peer.example" });
  const log = [];
  const relay = new Relay({
    fetch: await distFetch(), consent: async () => "always", validate,
    bridge: fakeBridge(log, { catalog: (url) => CATALOGS[new URL(url).port], execute: () => ({ ok: true, results: [] }) }),
    limits: { maxRemoteCalls: 2 },
  });
  const out = await relay.check("crib\nstroller\nhigh chair\nlamp", PEERS);
  const errors = out.items.flatMap((i) => i.errors.map((e) => e.error));
  assert.ok(errors.some((e) => /remote call budget/.test(e)));
  assert.equal(log.filter(([t]) => t === "execute").length, 2);
});

// ------------------------------------------------------------------ page actions

function stubDoc(value = "") {
  const box = { value };
  return { querySelector: (sel) => (sel === "#inventory" ? box : null), box };
}

test("hub page: get_inventory, classify_items and add_items share the page's state", () => {
  const doc = stubDoc("Graco high chair\n2019 Toyota RAV4");
  const hub = new Hub(doc, { peers: PEERS });
  assert.deepEqual(hub.getState().items, ["Graco high chair", "2019 Toyota RAV4"]);
  const cls = hub.classify();
  assert.equal(cls.items[1].sources[0].network_tool, "nhtsa_recalls");
  assert.equal(cls.items[1].search_words, "2019 toyota rav4");
  const added = hub.addItems(["Jif peanut butter", "graco HIGH chair"]);
  assert.equal(added.ok, true);
  assert.deepEqual(added.added, ["Jif peanut butter"]);
  assert.match(doc.box.value, /Jif peanut butter$/);
  assert.equal(hub.addItems([]).ok, false);
});

test("receipt reader output is parsed defensively", () => {
  assert.deepEqual(parseReceiptItems("```json\n{\"items\":[\"Jif Peanut Butter 16oz\",\" x \",\"Tide Pods\"]}\n```").items, ["Jif Peanut Butter 16oz", "Tide Pods"]);
  assert.equal(parseReceiptItems("I cannot read this").ok, false);
});
