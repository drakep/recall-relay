// Serves the four local sites on their own origins, as config/deploy.json "local" lists:
//   hub 127.0.0.1:8090, CPSC localhost:8091, FDA localhost:8092, NHTSA localhost:8093.
// The hub and the sources use different host names, so a key saved on the hub (which the
// runtime mirrors into a loopback cookie) is never sent to a source site.
// Uses the agentify-website server, which sends CORS on the public agent files.
//   node scripts/serve.mjs [--log-dir logs]
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const logDir = args.includes("--log-dir") ? resolve(args[args.indexOf("--log-dir") + 1]) : null;
if (logDir) mkdirSync(logDir, { recursive: true });
const sites = [
  ["hub", 8090, "127.0.0.1"],
  ["cpsc", 8091, "localhost"],
  ["openfda", 8092, "localhost"],
  ["nhtsa", 8093, "localhost"],
];
const children = sites.map(([id, port, openAs]) => {
  const argv = [join(ROOT, "vendor/agentify-website/scripts/serve_site.mjs"), join(ROOT, "dist/local", id), "--port", String(port), "--open-as", openAs];
  if (logDir) argv.push("--log", join(logDir, `${id}.jsonl`));
  const child = spawn(process.execPath, argv, { stdio: ["ignore", "pipe", "inherit"] });
  child.stdout.on("data", (d) => process.stdout.write(`[${id}] ${d}`));
  return child;
});
const stop = () => { for (const c of children) c.kill(); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
