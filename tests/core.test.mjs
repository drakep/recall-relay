// Unit tests for shared/recall-core.mjs, with recorded API responses (no network).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import * as core from "../shared/recall-core.mjs";

const fixture = async (name) => JSON.parse(await readFile(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));

/** A fetch stand-in that answers by URL pattern and records every URL. */
function fakeFetch(routes) {
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    for (const [pattern, reply] of routes) {
      if (pattern.test(url)) {
        const r = typeof reply === "function" ? reply(url, calls.length) : reply;
        return { ok: r.status === undefined || r.status < 300, status: r.status ?? 200, json: async () => r.body };
      }
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  impl.calls = calls;
  return impl;
}

test("tokenize drops stopwords, one-letter and short numeric tokens", () => {
  assert.deepEqual(core.tokenize("Children's Tylenol 8 oz"), ["children", "tylenol"]);
  assert.deepEqual(core.stems("Strollers and batteries"), ["stroller", "battery"]);
});

test("parseVehicle reads year, make (with aliases) and model", () => {
  assert.deepEqual(core.parseVehicle("2019 Toyota RAV4"), { year: 2019, make: "toyota", model: "rav4" });
  assert.deepEqual(core.parseVehicle("Chevy Bolt EV 2017"), { year: 2017, make: "chevrolet", model: "bolt ev" });
  assert.equal(core.parseVehicle("Graco high chair"), null);
  assert.equal(core.parseVehicle("2019 calendar"), null);
});

test("classifyItem routes items to the right sources", () => {
  assert.deepEqual(core.classifyItem("2018 Honda Accord").sources, ["nhtsa"]);
  assert.deepEqual(core.classifyItem("Jif peanut butter").sources, ["openfda"]);
  assert.deepEqual(core.classifyItem("Jif peanut butter").fdaCategories, ["food"]);
  assert.deepEqual(core.classifyItem("Children's Tylenol").fdaCategories, ["drug"]);
  const cpap = core.classifyItem("Philips CPAP machine");
  assert.deepEqual(cpap.sources, ["cpsc", "openfda"]);
  assert.deepEqual(cpap.fdaCategories, ["device"]);
  assert.deepEqual(core.classifyItem("IKEA Malm dresser").sources, ["cpsc"]);
});

test("parseInventory keeps model years, drops bullets, numbering and duplicates", () => {
  assert.deepEqual(core.parseInventory("- 2019 Toyota RAV4\n1. Jif peanut butter\n2) crib\n• lamp\n\nLAMP; kettle"), ["2019 Toyota RAV4", "Jif peanut butter", "crib", "lamp", "kettle"]);
  assert.equal(core.parseInventory(Array.from({ length: 60 }, (_, i) => `item ${i}`).join("\n")).length, 40);
});

test("URL builders produce exact, encoded public API queries", () => {
  const c = new URL(core.cpscUrl({ product: "high chair", title: "graco", since: "2020-01-01" }));
  assert.equal(c.origin + c.pathname, "https://www.saferproducts.gov/RestWebServices/Recall");
  assert.equal(c.searchParams.get("ProductName"), "high chair");
  assert.equal(c.searchParams.get("RecallTitle"), "graco");
  const f = new URL(core.openFdaUrl({ category: "drug", terms: ["eye", "drops;DROP"], limit: 5 }));
  assert.equal(f.pathname, "/drug/enforcement.json");
  assert.match(f.searchParams.get("search"), /product_description:\(eye AND dropsDROP\)/);
  assert.throws(() => core.openFdaUrl({ category: "cosmetics", terms: ["x"] }), /Unknown FDA category/);
  assert.match(core.nhtsaUrl({ make: "toyota", model: "rav4", year: 2019 }), /make=toyota&model=rav4&modelYear=2019/);
});

test("normalizers keep a citation link for every source", async () => {
  const cpsc = core.normalizeCpsc((await fixture("cpsc-high-chair.json"))[0]);
  assert.match(cpsc.url, /^https:\/\/www\.cpsc\.gov\//);
  assert.match(cpsc.id, /^CPSC-/);
  assert.match(cpsc.date, /^\d{4}-\d{2}-\d{2}$/);
  const fda = core.normalizeOpenFda((await fixture("fda-jif.json")).results[0], "food");
  assert.match(fda.url, /^https:\/\/api\.fda\.gov\/food\/enforcement\.json\?search=recall_number/);
  assert.match(fda.date, /^\d{4}-\d{2}-\d{2}$/);
  const n = core.normalizeNhtsa((await fixture("nhtsa-rav4.json")).results[0], { year: 2019, make: "toyota", model: "rav4" });
  assert.match(n.url, /^https:\/\/www\.nhtsa\.gov\/recalls\?nhtsaId=\d+V\d+/);
  assert.match(n.date, /^\d{4}-\d{2}-\d{2}$/);
});

test("searchCpsc merges product and brand queries and ranks Graco first", async () => {
  const rows = await fixture("cpsc-high-chair.json");
  const fetchImpl = fakeFetch([[/RecallTitle=graco/, { body: rows.filter((r) => /graco/i.test(r.Title)) }], [/ProductName=high/, { body: rows }]]);
  const out = await core.searchCpsc({ product: "high chair", brand: "graco" }, fetchImpl);
  assert.equal(out.ok, true);
  assert.equal(out.query_urls.length, 2);
  assert.match(out.results[0].title, /Graco/);
  assert.ok(out.results[0].score >= 0.75);
});

test("searchCpsc retries a phrase with its last word when nothing is found", async () => {
  const fetchImpl = fakeFetch([[/ProductName=malm\+dresser|ProductName=malm%20dresser/, { body: [] }], [/ProductName=dresser/, { body: [] }]]);
  const out = await core.searchCpsc({ product: "malm dresser" }, fetchImpl);
  assert.equal(out.query_urls.length, 2);
  assert.match(out.query_urls[1], /ProductName=dresser/);
});

test("searchCpsc refuses an empty search without fetching", async () => {
  const fetchImpl = fakeFetch([]);
  const out = await core.searchCpsc({}, fetchImpl);
  assert.equal(out.ok, false);
  assert.equal(fetchImpl.calls.length, 0);
});

test("searchOpenFda treats 404 as no match and retries busy (5xx) answers", async () => {
  const empty = await core.searchOpenFda({ terms: "zzqx" }, fakeFetch([[/api\.fda\.gov/, { status: 404, body: {} }]]));
  assert.equal(empty.ok, true);
  assert.equal(empty.results.length, 0);
  const body = await fixture("fda-jif.json");
  const flaky = fakeFetch([[/api\.fda\.gov/, (url, n) => (n === 1 ? { status: 500, body: {} } : { body })]]);
  const out = await core.searchOpenFda({ category: "food", terms: "jif peanut butter" }, flaky);
  assert.equal(flaky.calls.length, 2);
  assert.ok(out.results.length > 0);
  await assert.rejects(core.searchOpenFda({ terms: "jif" }, fakeFetch([[/api\.fda\.gov/, { status: 400, body: {} }]])), /HTTP 400/);
});

test("searchNhtsa needs make, model and year", async () => {
  assert.equal((await core.searchNhtsa({ make: "toyota" }, fakeFetch([]))).ok, false);
  const out = await core.searchNhtsa({ make: "Toyota", model: "RAV4", year: 2019 }, fakeFetch([[/api\.nhtsa\.gov/, { body: await fixture("nhtsa-rav4.json") }]]));
  assert.ok(out.results.length >= 5);
});

test("matchItem never calls anything safe and needs most words to match", async () => {
  const fda = (await fixture("fda-jif.json")).results.map((r) => core.normalizeOpenFda(r, "food"));
  assert.equal(core.matchItem("Jif peanut butter", fda).verdict, "likely");
  const none = core.matchItem("Bounty paper towels", fda);
  assert.equal(none.verdict, "none");
  assert.equal(none.matches.length, 0);
  // One generic word of two is not enough for even a possible match.
  assert.equal(core.verdict(0.5, "drug"), "none");
  assert.ok(!Object.values({ a: core.verdict(0, "x"), b: core.verdict(1, "x") }).includes("safe"));
});
