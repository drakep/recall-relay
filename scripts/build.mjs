// Builds the four Recall Relay sites into dist/<profile>/{hub,cpsc,openfda,nhtsa}.
//   node scripts/build.mjs --profile local|production
import { readFile } from "node:fs/promises";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { buildApiSite } from "../packages/agentic-api-site/src/build-site.mjs";
import { buildHub } from "../hub/build-hub.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const profileName = args.includes("--profile") ? args[args.indexOf("--profile") + 1] : "local";
const deploy = JSON.parse(await readFile(join(ROOT, "config/deploy.json"), "utf8"));
const profile = deploy.profiles[profileName];
if (!profile) throw new Error(`Unknown profile ${profileName}`);
const out = join(ROOT, "dist", profileName);
const shared = [[join(ROOT, "shared/recall-core.mjs"), "shared/recall-core.mjs"]];

for (const id of ["cpsc", "openfda", "nhtsa"]) {
  const { config, log } = await buildApiSite(join(ROOT, "sources", id, "api.config.mjs"), join(out, id), {
    copy: shared,
    siteUrl: profile[id],
    extraNav: `<a href="${profile.hub}/">Recall Relay hub</a>`,
  });
  const warnings = log.split("\n").filter((l) => /warn/i.test(l));
  console.log(`built ${config.network} (${profile[id]})${warnings.length ? `\n  ${warnings.join("\n  ")}` : ""}`);
}
const hub = await buildHub(join(out, "hub"), profile);
console.log(`built ${hub.network} (${profile.hub})${hub.warnings.length ? `\n  ${hub.warnings.join("\n  ")}` : ""}`);
console.log(`\nOutput: ${out}`);
