// Recall Relay core: query builders, response normalizers and the deterministic matcher.
//
// Every source site uses the query and normalize functions in its actions, and the hub
// uses the matcher. The module has no DOM access and no dependencies, so it runs in a
// page, in an action-bridge frame and in Node tests alike. Network access goes through an
// injectable fetch so tests can replay recorded responses.

export const SOURCES = {
  cpsc: {
    id: "cpsc",
    name: "U.S. Consumer Product Safety Commission",
    short: "CPSC",
    api: "https://www.saferproducts.gov/RestWebServices/Recall",
    docs: "https://www.cpsc.gov/Recalls/CPSC-Recalls-Application-Program-Interface-API-Information",
  },
  openfda: {
    id: "openfda",
    name: "U.S. Food and Drug Administration (openFDA enforcement reports)",
    short: "FDA",
    api: "https://api.fda.gov",
    docs: "https://open.fda.gov/apis/food/enforcement/",
  },
  nhtsa: {
    id: "nhtsa",
    name: "U.S. National Highway Traffic Safety Administration",
    short: "NHTSA",
    api: "https://api.nhtsa.gov/recalls/recallsByVehicle",
    docs: "https://www.nhtsa.gov/nhtsa-datasets-and-apis",
  },
};

export const FDA_CATEGORIES = ["food", "drug", "device"];

const STOPWORDS = new Set([
  "a", "an", "and", "the", "of", "for", "with", "in", "on", "to", "my", "our", "by", "from",
  "oz", "ct", "pack", "pk", "lb", "lbs", "g", "kg", "ml", "l", "size", "new", "old", "set",
  "brand", "item", "items", "x", "inch", "in.", "count", "machine", "device", "product", "products", "unit",
]);

/** Lowercase word tokens, without stopwords, numbers-only tokens shorter than 3, or punctuation. */
export function tokenize(text) {
  const out = [];
  for (const raw of String(text || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").split(/[^a-z0-9]+/)) {
    if (!raw || raw.length < 2 || STOPWORDS.has(raw)) continue;
    if (/^\d+$/.test(raw) && raw.length < 3) continue;
    out.push(raw);
  }
  return out;
}

/** A light singularizer so "strollers" matches "stroller" and "batteries" matches "battery". */
export function stem(token) {
  if (token.length > 4 && token.endsWith("ies")) return token.slice(0, -3) + "y";
  if (token.length > 4 && /(ches|shes|sses|xes)$/.test(token)) return token.slice(0, -2);
  if (token.length > 3 && token.endsWith("s") && !token.endsWith("ss")) return token.slice(0, -1);
  return token;
}

export function stems(text) {
  return [...new Set(tokenize(text).map(stem))];
}

// ---------------------------------------------------------------------------------------
// Item classification
// ---------------------------------------------------------------------------------------

export const VEHICLE_MAKES = [
  "acura", "alfa romeo", "audi", "bmw", "buick", "cadillac", "chevrolet", "chevy", "chrysler",
  "dodge", "fiat", "ford", "genesis", "gmc", "harley-davidson", "honda", "hyundai", "infiniti",
  "jaguar", "jeep", "kia", "land rover", "lexus", "lincoln", "lucid", "mazda", "mercedes-benz",
  "mercedes", "mini", "mitsubishi", "nissan", "polestar", "porsche", "ram", "rivian", "subaru",
  "tesla", "toyota", "volkswagen", "vw", "volvo", "yamaha", "kawasaki", "suzuki", "ducati",
  "triumph", "can-am", "polaris", "winnebago", "airstream", "forest river", "thor",
];

const MAKE_ALIASES = { chevy: "chevrolet", vw: "volkswagen", mercedes: "mercedes-benz" };

const DRUG_WORDS = [
  "tablet", "tablets", "capsule", "capsules", "mg", "mcg", "syrup", "medicine", "medication",
  "drops", "ointment", "cream", "lotion", "sunscreen", "spf", "acetaminophen", "ibuprofen",
  "naproxen", "aspirin", "tylenol", "advil", "motrin", "aleve", "benadryl", "claritin", "zyrtec",
  "allegra", "nyquil", "dayquil", "mucinex", "robitussin", "antacid", "laxative", "vitamin",
  "supplement", "inhaler", "insulin", "eye drops", "saline", "hand sanitizer", "sanitizer",
  "cough", "cold", "allergy", "pain reliever", "metformin", "lisinopril", "atorvastatin",
  "losartan", "omeprazole", "levothyroxine", "amlodipine", "melatonin", "toothpaste",
];

const DEVICE_WORDS = [
  "cpap", "bipap", "thermometer", "glucose", "glucometer", "test strips", "lancet", "pulse oximeter",
  "oximeter", "blood pressure", "nebulizer", "hearing aid", "contact lens", "contacts", "catheter",
  "syringe", "needle", "pump", "infusion", "stent", "pacemaker", "defibrillator", "wheelchair",
  "walker", "crutch", "bandage", "gauze", "mask", "respirator", "covid test", "test kit",
  "pregnancy test", "condom", "breast pump", "tens unit", "heating pad", "humidifier", "monitor",
];

const FOOD_WORDS = [
  "butter", "peanut", "cheese", "milk", "yogurt", "cereal", "bread", "flour", "cookie", "cookies",
  "cracker", "crackers", "chips", "salad", "lettuce", "spinach", "cucumber", "tomato", "onion",
  "onions", "egg", "eggs", "chicken", "beef", "pork", "turkey", "sausage", "ham", "fish", "salmon",
  "tuna", "shrimp", "rice", "pasta", "sauce", "soup", "juice", "water", "tea", "coffee", "chocolate",
  "candy", "snack", "bar", "granola", "nuts", "almond", "cashew", "seeds", "spice", "cinnamon",
  "frozen", "ice cream", "formula", "baby food", "pouch", "fruit", "berries", "apple", "apples",
  "cantaloupe", "mango", "deli", "hummus", "tofu", "honey", "syrup", "oil", "seasoning", "dressing",
];

function containsPhrase(text, phrase) {
  return new RegExp(`(^|[^a-z])${phrase.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&")}([^a-z]|$)`).test(text);
}

/**
 * Parse "2019 Toyota RAV4" or "Toyota RAV4 2019" into a vehicle, or return null.
 */
export function parseVehicle(line) {
  const text = String(line || "").toLowerCase().replace(/\s+/g, " ").trim();
  const yearMatch = text.match(/\b(19[5-9]\d|20[0-4]\d)\b/);
  if (!yearMatch) return null;
  const rest = (text.slice(0, yearMatch.index) + " " + text.slice(yearMatch.index + 4)).replace(/\s+/g, " ").trim();
  for (const make of [...VEHICLE_MAKES].sort((a, b) => b.length - a.length)) {
    if (rest.startsWith(make + " ")) {
      const model = rest.slice(make.length).trim().split(" ").slice(0, 3).join(" ");
      if (!model) return null;
      return { year: Number(yearMatch[1]), make: MAKE_ALIASES[make] || make, model };
    }
  }
  return null;
}

/**
 * Decide which sources and FDA categories to query for one inventory line.
 * Returns {kind, vehicle?, sources: [...], fdaCategories: [...]}.
 */
export function classifyItem(line) {
  const vehicle = parseVehicle(line);
  if (vehicle) return { kind: "vehicle", vehicle, sources: ["nhtsa"], fdaCategories: [] };
  const text = String(line || "").toLowerCase();
  const hits = (words) => words.filter((w) => containsPhrase(text, w)).length;
  const drug = hits(DRUG_WORDS);
  const device = hits(DEVICE_WORDS);
  const food = hits(FOOD_WORDS);
  const fdaCategories = [];
  if (drug) fdaCategories.push("drug");
  if (device) fdaCategories.push("device");
  if (food) fdaCategories.push("food");
  // Consumer products are the CPSC's domain. A clear drug or food item skips CPSC, but
  // anything else, including devices sold to households, is checked there too.
  const sources = [];
  if (!(drug || food) || device) sources.push("cpsc");
  if (fdaCategories.length) sources.push("openfda");
  const kind = fdaCategories.length && !sources.includes("cpsc") ? fdaCategories[0] : (fdaCategories.length ? "mixed" : "product");
  return { kind, sources, fdaCategories };
}

/** Split a typed inventory into trimmed, de-duplicated, non-empty lines (max 40). */
export function parseInventory(text) {
  const seen = new Set();
  const lines = [];
  for (const raw of String(text || "").split(/\r?\n|;/)) {
    // Drop list bullets and "1." / "2)" numbering, but keep a leading model year.
    const line = raw.replace(/^\s*(?:[-*•]+|\d{1,2}[.)])\s*/, "").replace(/\s+/g, " ").trim();
    if (!line || line.length < 2) continue;
    const key = line.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(line.slice(0, 120));
    if (lines.length >= 40) break;
  }
  return lines;
}

// ---------------------------------------------------------------------------------------
// Query builders. Each returns the exact public URL that is fetched, which is also cited.
// ---------------------------------------------------------------------------------------

export function cpscUrl({ product, title, since } = {}) {
  const url = new URL(SOURCES.cpsc.api);
  url.searchParams.set("format", "json");
  if (product) url.searchParams.set("ProductName", product);
  if (title) url.searchParams.set("RecallTitle", title);
  if (since) url.searchParams.set("RecallDateStart", since);
  return url.href;
}

function luceneTerm(word) {
  return word.replace(/[^a-z0-9]/gi, "");
}

export function openFdaUrl({ category, terms, recallNumber, limit = 20, since } = {}) {
  if (!FDA_CATEGORIES.includes(category)) throw new Error(`Unknown FDA category: ${category}`);
  const url = new URL(`${SOURCES.openfda.api}/${category}/enforcement.json`);
  const clauses = [];
  if (recallNumber) clauses.push(`recall_number:"${String(recallNumber).replace(/[^A-Za-z0-9-]/g, "")}"`);
  const words = (terms || []).map(luceneTerm).filter(Boolean).slice(0, 6);
  if (words.length) clauses.push(`(product_description:(${words.join(" AND ")}) OR recalling_firm:(${words.join(" AND ")}))`);
  if (since) clauses.push(`recall_initiation_date:[${since.replace(/-/g, "")} TO ${new Date().toISOString().slice(0, 10).replace(/-/g, "")}]`);
  if (!clauses.length) throw new Error("openFDA query needs search terms or a recall number.");
  url.searchParams.set("search", clauses.join(" AND "));
  url.searchParams.set("sort", "recall_initiation_date:desc");
  url.searchParams.set("limit", String(Math.max(1, Math.min(100, limit))));
  return url.href;
}

export function nhtsaUrl({ make, model, year }) {
  const url = new URL(SOURCES.nhtsa.api);
  url.searchParams.set("make", make);
  url.searchParams.set("model", model);
  url.searchParams.set("modelYear", String(year));
  return url.href;
}

// ---------------------------------------------------------------------------------------
// Normalizers: every source becomes the same small record with a citation link.
// ---------------------------------------------------------------------------------------

const clip = (s, n = 400) => {
  const text = String(s || "").replace(/\s+/g, " ").trim();
  return text.length > n ? text.slice(0, n - 1) + "…" : text;
};

const names = (list) => (Array.isArray(list) ? list.map((x) => x && x.Name).filter(Boolean) : []);

export function normalizeCpsc(r) {
  const products = names(r.Products);
  return {
    source: "cpsc",
    id: `CPSC-${r.RecallNumber || r.RecallID}`,
    title: clip(r.Title, 200),
    date: String(r.RecallDate || "").slice(0, 10),
    products: products.slice(0, 5),
    firms: [...names(r.Manufacturers), ...names(r.Importers), ...names(r.Distributors)].slice(0, 4).map((x) => clip(x, 120)),
    hazard: clip(names(r.Hazards).join(" "), 300),
    remedy: clip(names(r.Remedies).join(" "), 300),
    description: clip(r.Description, 400),
    units: (r.Products || []).map((p) => p && p.NumberOfUnits).filter(Boolean)[0] || "",
    url: r.URL || `https://www.cpsc.gov/Recalls`,
  };
}

function fdaDate(s) {
  const t = String(s || "");
  return t.length === 8 ? `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}` : t;
}

export function normalizeOpenFda(r, category) {
  const recallNumber = r.recall_number || "";
  const recordUrl = recallNumber ? openFdaUrl({ category, recallNumber, limit: 1 }) : "";
  return {
    source: "openfda",
    category,
    id: `FDA-${recallNumber || r.event_id}`,
    title: clip(`${r.recalling_firm || "Recall"}: ${r.product_description || ""}`, 200),
    date: fdaDate(r.recall_initiation_date),
    products: [clip(r.product_description, 240)],
    firms: [r.recalling_firm].filter(Boolean),
    hazard: clip(r.reason_for_recall, 300),
    remedy: "",
    classification: r.classification || "",
    status: r.status || "",
    description: clip(`${r.code_info || ""} ${r.distribution_pattern || ""}`, 300),
    units: clip(r.product_quantity, 80),
    url: recordUrl,
    search_url: `https://www.accessdata.fda.gov/scripts/ires/index.cfm`,
  };
}

export function normalizeNhtsa(r, vehicle) {
  const id = r.NHTSACampaignNumber || "";
  return {
    source: "nhtsa",
    id: `NHTSA-${id}`,
    title: clip(`${r.Manufacturer || ""}: ${r.Component || "Vehicle recall"}`, 200),
    date: (() => {
      const m = String(r.ReportReceivedDate || "").match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
      return m ? `${m[3]}-${m[2]}-${m[1]}` : String(r.ReportReceivedDate || "");
    })(),
    products: vehicle ? [`${vehicle.year} ${vehicle.make} ${vehicle.model}`.toUpperCase()] : [],
    firms: [r.Manufacturer].filter(Boolean),
    hazard: clip(r.Consequence, 300),
    remedy: clip(r.Remedy, 300),
    description: clip(r.Summary, 400),
    park_it: !!r.parkIt,
    park_outside: !!r.parkOutSide,
    url: id ? `https://www.nhtsa.gov/recalls?nhtsaId=${encodeURIComponent(id)}` : "https://www.nhtsa.gov/recalls",
  };
}

// ---------------------------------------------------------------------------------------
// Fetchers. These are what the source sites' actions run.
// ---------------------------------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * GET JSON from a public API. These are idempotent reads, so a busy answer (429 or 5xx)
 * is retried twice with a short backoff; anything else fails at once.
 */
async function getJson(url, fetchImpl, { notFoundIsEmpty = false, retries = 2 } = {}) {
  for (let attempt = 0; ; attempt++) {
    const response = await fetchImpl(url, { headers: { Accept: "application/json" }, credentials: "omit" });
    if (notFoundIsEmpty && response.status === 404) return null;
    if (response.ok) return response.json();
    const busy = response.status === 429 || response.status >= 500;
    if (!busy || attempt >= retries) throw new Error(`${new URL(url).host} answered HTTP ${response.status}`);
    await sleep(400 * (attempt + 1));
  }
}

function sinceDate(years) {
  if (!years) return "";
  const d = new Date();
  d.setUTCFullYear(d.getUTCFullYear() - years);
  return d.toISOString().slice(0, 10);
}

/** Search CPSC recalls by product words and/or a firm or brand in the title. */
export async function searchCpsc({ product = "", brand = "", years = 15, limit = 10 } = {}, fetchImpl = fetch) {
  const since = sinceDate(years);
  product = String(product).trim();
  brand = String(brand).trim();
  if (!product && !brand) return { ok: false, reason: "Give a product word or a brand to search CPSC recalls." };
  const queries = [];
  const byId = new Map();
  const run = async (url) => {
    queries.push(url);
    const rows = await getJson(url, fetchImpl);
    const list = Array.isArray(rows) ? rows : [];
    for (const r of list) {
      const rec = normalizeCpsc(r);
      byId.set(rec.id, rec);
    }
    return list.length;
  };
  if (product) {
    const found = await run(cpscUrl({ product, since }));
    // A phrase such as "malm dresser" may not appear verbatim; retry with its last word.
    const last = product.split(/\s+/).pop();
    if (!found && last && last !== product) await run(cpscUrl({ product: last, since }));
  }
  if (brand) await run(cpscUrl({ title: brand, since }));
  const words = stems(`${product} ${brand}`);
  const results = rankRecords([...byId.values()], words).slice(0, Math.max(1, Math.min(25, limit)));
  return { ok: true, source: SOURCES.cpsc.name, query_urls: queries, total_found: byId.size, results };
}

/** Search openFDA enforcement reports (food, drug or device). */
export async function searchOpenFda({ category = "food", terms = "", years = 10, limit = 10 } = {}, fetchImpl = fetch) {
  const words = tokenize(terms).slice(0, 6);
  if (!words.length) return { ok: false, reason: "Give product or firm words to search FDA enforcement reports." };
  const query_urls = [];
  let data = null;
  // Every word must match, so when nothing is found, retry with fewer words (keeping the
  // first, usually the brand) before reporting no match.
  for (let n = words.length; n >= 1 && !data?.results?.length; n = n > 2 ? 2 : n - 1) {
    const url = openFdaUrl({ category, terms: words.slice(0, n), limit: 50, since: sinceDate(years) });
    query_urls.push(url);
    data = await getJson(url, fetchImpl, { notFoundIsEmpty: true });
    if (n === 1) break;
  }
  const records = (data?.results || []).map((r) => normalizeOpenFda(r, category));
  const results = rankRecords(records, words.map(stem)).slice(0, Math.max(1, Math.min(25, limit)));
  return { ok: true, source: SOURCES.openfda.name, category, query_urls, total_found: data?.meta?.results?.total || 0, results };
}

/** List NHTSA recalls for one vehicle make, model and model year. */
export async function searchNhtsa({ make, model, year } = {}, fetchImpl = fetch) {
  if (!make || !model || !year) return { ok: false, reason: "Give the vehicle make, model and model year." };
  const vehicle = { make: String(make).toLowerCase(), model: String(model).toLowerCase(), year: Number(year) };
  const url = nhtsaUrl(vehicle);
  const data = await getJson(url, fetchImpl);
  const results = (data?.results || []).map((r) => normalizeNhtsa(r, vehicle));
  return { ok: true, source: SOURCES.nhtsa.name, vehicle, query_urls: [url], total_found: results.length, results };
}

// ---------------------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------------------

function recordText(rec) {
  return [rec.title, ...(rec.products || []), ...(rec.firms || []), rec.description].join(" ");
}

/** Score a record against item words: share of item words present, brand weighted. */
export function scoreRecord(rec, itemStems) {
  if (!itemStems.length) return 0;
  const hay = new Set(stems(recordText(rec)));
  const titleHay = new Set(stems(`${rec.title} ${(rec.products || []).join(" ")}`));
  let hit = 0;
  let weight = 0;
  for (const w of itemStems) {
    const wt = w.length >= 5 ? 1.2 : 1;
    weight += wt;
    if (hay.has(w)) hit += titleHay.has(w) ? wt : wt * 0.7;
  }
  return Math.round((hit / weight) * 100) / 100;
}

export function rankRecords(records, itemStems) {
  return records
    .map((r) => ({ ...r, score: scoreRecord(r, itemStems) }))
    .sort((a, b) => b.score - a.score || String(b.date).localeCompare(String(a.date)));
}

/** Label a match. Never "safe": no match only means none was found in the sources checked. */
export function verdict(score, kind) {
  if (kind === "vehicle") return score > 0 ? "likely" : "none";
  if (score >= 0.75) return "likely";
  if (score >= 0.55) return "possible";
  return "none";
}

/**
 * Turn one item's search results into a verdict with the top matches.
 * results: normalized records from any sources (already fetched).
 */
export function matchItem(line, records) {
  const cls = classifyItem(line);
  if (cls.kind === "vehicle") {
    const top = records.filter((r) => r.source === "nhtsa").map((r) => ({ ...r, score: 1 }));
    return { item: line, classification: cls, verdict: top.length ? "likely" : "none", matches: top.slice(0, 10) };
  }
  const itemStems = stems(line);
  const ranked = rankRecords(records, itemStems).filter((r) => verdict(r.score, cls.kind) !== "none");
  const best = ranked[0];
  return {
    item: line,
    classification: cls,
    verdict: best ? verdict(best.score, cls.kind) : "none",
    matches: ranked.slice(0, 5),
  };
}

/** Pick the most specific search words for an item: brand-ish first word plus nouns. */
export function searchPlan(line) {
  const cls = classifyItem(line);
  const words = tokenize(line);
  const product = words.filter((w) => !/^\d/.test(w)).slice(-2).join(" ");
  const brand = words.length > 1 && !/^\d/.test(words[0]) ? words[0] : "";
  return { ...cls, words, product, brand };
}
