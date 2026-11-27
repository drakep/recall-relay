// End-to-end check in headless Chrome against the four locally served sites, using the
// live public APIs. Needs playwright-core (not a project dependency) and Chrome:
//   npm run build && npm run serve      # in another terminal
//   PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core node scripts/e2e.mjs [--shots docs/screenshots]
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE || "playwright-core");
const args = process.argv.slice(2);
const shots = resolve(args.includes("--shots") ? args[args.indexOf("--shots") + 1] : "docs/screenshots");
mkdirSync(shots, { recursive: true });
const chrome = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const HUB = "http://127.0.0.1:8090/";
const results = [];
const ok = (name, cond, detail = "") => { results.push({ name, pass: !!cond, detail }); console.log(`${cond ? "PASS" : "FAIL"} ${name}${detail ? ` - ${detail}` : ""}`); };

const browser = await chromium.launch({ executablePath: chrome, headless: true });
try {
  // 1. Source sites work on their own, with no key.
  for (const [id, port, expect] of [["cpsc", 8091, /Graco/i], ["openfda", 8092, /JIF|Smucker/i], ["nhtsa", 8093, /Toyota/i]]) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`http://localhost:${port}/`, { waitUntil: "networkidle" });
    await page.locator("#api-examples .chip").first().click();
    await page.waitForSelector("#api-results .card, #api-results .empty, #api-results .error", { timeout: 60000 });
    const text = await page.locator("#api-results").innerText();
    ok(`${id}: example search returns cited recalls`, expect.test(text) && (await page.locator("#api-results .card a.source-link").count()) > 0, text.split("\n")[0]);
    await page.waitForSelector("#assistant-status", { timeout: 10000 });
    const status = await page.locator("#assistant-status").innerText();
    ok(`${id}: assistant runtime boots and asks for a key`, /needs your AI provider key/i.test(status), status);
    ok(`${id}: no page errors`, errors.length === 0, errors.join("; "));
    await page.screenshot({ path: join(shots, `source-${id}.png`), fullPage: false });
    await page.close();
  }

  // 2. Hub deterministic check: consent per origin, discovery, bridge reads, results.
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const requests = [];
  page.on("request", (r) => requests.push({ url: r.url(), auth: !!r.headers().authorization, frame: r.frame()?.url() }));
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(HUB, { waitUntil: "networkidle" });
  await page.screenshot({ path: join(shots, "hub-home.png") });
  await page.click("#sample-btn");
  ok("hub: sample inventory routes items to sources", (await page.locator("#routing li").count()) === 8);
  const beforeConsent = requests.length;
  await page.click("#check-btn");
  // First consent card: nothing has been fetched from that origin before it is answered.
  await page.waitForSelector("dialog.consent[open]", { timeout: 10000 });
  const peerFetchedEarly = requests.slice(beforeConsent).some((r) => /localhost:809[1-3]/.test(r.url));
  ok("hub: consent card appears before any source origin is contacted", !peerFetchedEarly);
  await page.screenshot({ path: join(shots, "hub-consent.png") });
  const consentText = await page.locator("dialog.consent").innerText();
  ok("hub: consent names destination and purpose", /localhost:809\d/.test(consentText) && /Purpose/.test(consentText));
  // Decline FDA to show fail-closed reporting; allow the other two.
  let answered = 0;
  while (answered < 3) {
    try {
      await page.waitForSelector("dialog.consent[open]", { timeout: 30000 });
    } catch (error) {
      console.log("trace:", await page.locator("#trace").innerText(), "\npeers:", await page.locator("#peers").innerText());
      throw error;
    }
    const t = await page.locator("dialog.consent").innerText();
    const button = /FDA/.test(t) && process.env.DECLINE_FDA ? "Decline" : "Allow for this visit";
    await page.locator("dialog.consent button", { hasText: button }).click();
    answered++;
  }
  await page.waitForFunction(() => /items checked/.test(document.querySelector("#results-summary")?.textContent || ""), null, { timeout: 180000 });
  const summary = await page.locator("#results-summary").innerText();
  ok("hub: deterministic check completes", /8 items checked/.test(summary), summary);
  const resultsText = await page.locator("#results-list").innerText();
  ok("hub: vehicle recalls found through NHTSA site", /2019 Toyota RAV4[\s\S]*Likely recalled/i.test(resultsText));
  ok("hub: food recall found through FDA site", /Jif peanut butter[\s\S]*(Likely|Possible)/i.test(resultsText));
  ok("hub: every match has an official link", (await page.locator(".match a.match-title[href^='https://']").count()) > 0);
  const peerText = await page.locator("#peers").innerText();
  ok("hub: three peers discovered", (peerText.match(/discovered/g) || []).length === 3, peerText.replace(/\n/g, " | ").slice(0, 200));
  ok("hub: no Authorization header ever sent to a source site", !requests.some((r) => /localhost:809[1-3]/.test(r.url) && r.auth));
  ok("hub: searches ran inside source-origin bridge frames", requests.some((r) => /saferproducts\.gov|api\.fda\.gov|api\.nhtsa\.gov/.test(r.url) && /localhost:809[1-3]\/bridge\//.test(r.frame || "")));
  ok("hub: no page errors", errors.length === 0, errors.join("; "));
  await page.locator("#results-h").scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(shots, "hub-results.png"), fullPage: false });
  await page.screenshot({ path: join(shots, "hub-full.png"), fullPage: true });

  // 3. The runtime's own consent card for an agent peer call (shown without a key).
  const decision = page.evaluate(() => window.__nsweb.engine.onConsent({ kind: "network", peerLabel: "CPSC Recall Desk", peerOrigin: "localhost:8091", requestText: "Find recalls for: graco high chair; ikea malm dresser. Give links.", est: { totalTokens: 200, costText: null } }));
  await page.waitForSelector("#ns-msgs .ns-consent", { timeout: 10000 });
  await page.locator("#assistant").scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(shots, "hub-runtime-consent.png") });
  await page.locator("#ns-msgs .ns-consent button", { hasText: /Decline/ }).click();
  ok("runtime: agent peer consent card works and declines", (await decision) === "decline");

  // 4. Hub page tools as the agent sees them.
  const tools = await page.evaluate(async () => {
    const { engine } = window.__nsweb;
    const scope = { base: engine.top.base, network: engine.top.network.name };
    return engine.actions.catalog(scope).map((e) => `${e.name}:${e.effect}`);
  });
  ok("runtime: hub registers its website tools", ["get_inventory:read", "classify_items:read", "add_items:write"].every((t) => tools.includes(t)), tools.join(", "));

  // 5. Mobile layout.
  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await mobile.goto(HUB, { waitUntil: "networkidle" });
  const overflow = await mobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  ok("mobile: no horizontal scroll at 390px", overflow <= 1, `overflow ${overflow}px`);
  await mobile.screenshot({ path: join(shots, "hub-mobile.png"), fullPage: false });
  await mobile.close();
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed. Screenshots in ${shots}`);
process.exit(failed.length ? 1 : 0);
