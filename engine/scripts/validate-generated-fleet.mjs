import { readFile, readdir, access } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MAIN_WORKERS, RECOVERY_WORKERS, WORKER_LAYOUT, validateWorkerLayout } from "../src/core-i7.ts";

const engine = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const clusterDir = resolve(engine, "cluster", "generated");
const recoveryDir = resolve(engine, "recovery", "generated");
const fail = (message) => { throw new Error("FLEET_PREFLIGHT_FAILED: " + message); };
validateWorkerLayout();

// Cloudflare D1 IDs are UUIDs; KV namespace IDs are 32-character hex strings.
const validD1Id = value => /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value) || /^[a-f0-9]{32}$/i.test(value);
const validKvId = value => /^[a-f0-9]{32}$/i.test(value);

async function readConfigs(directory, prefix) {
  const files = (await readdir(directory)).filter(name => name.endsWith(".toml")).sort();
  const expected = prefix === "cluster" ? MAIN_WORKERS : RECOVERY_WORKERS;
  if (files.length !== expected.length) fail(prefix + " config count " + files.length + " != " + expected.length);
  const output = [];
  for (const file of files) {
    const path = resolve(directory, file);
    const source = await readFile(path, "utf8");
    const name = /^name\s*=\s*"([^"]+)"\s*$/m.exec(source)?.[1];
    const main = /^main\s*=\s*"([^"]+)"\s*$/m.exec(source)?.[1];
    if (!name || !main) fail(file + " is missing name/main");
    if (source.includes("__BOT_STATE_KV_ID__") || source.includes("__D1_DATABASE_ID__") ||
        source.includes("__TELEMETRY_D1_DATABASE_ID__") || source.includes("__CF_ACCOUNT_ID__")) {
      fail(file + " contains an unresolved provisioning placeholder");
    }
    for (const match of source.matchAll(/^database_id\s*=\s*"([^"]+)"\s*$/gm)) {
      if (!validD1Id(match[1])) fail(file + " contains an invalid D1 id");
    }
    for (const match of source.matchAll(/^id\s*=\s*"([^"]+)"\s*$/gm)) {
      if (!validKvId(match[1])) fail(file + " contains an invalid KV id");
    }
    try { await access(resolve(dirname(path), main)); }
    catch { fail(file + " references missing entrypoint " + main); }
    output.push({ name, source, file });
  }
  return output;
}

const [cluster, recovery] = await Promise.all([
  readConfigs(clusterDir, "cluster"),
  readConfigs(recoveryDir, "recovery")
]);
const all = [...cluster, ...recovery];
const names = all.map(item => item.name);
const expectedNames = WORKER_LAYOUT.map(item => item.name).sort();
if (new Set(names).size !== names.length) fail("duplicate Worker names");
if (JSON.stringify(names.slice().sort()) !== JSON.stringify(expectedNames)) fail("generated Worker names do not match the topology manifest");
const known = new Set(expectedNames);
for (const item of all) {
  for (const match of item.source.matchAll(/^service\s*=\s*"([^"]+)"\s*$/gm)) {
    if (!known.has(match[1])) fail(item.file + " binds unknown service " + match[1]);
  }
}
if (cluster.length !== 20 || recovery.length !== 5 || all.length !== 25) fail("expected 20 main + 5 recovery Workers");
console.log(JSON.stringify({
  ok: true,
  main_workers: cluster.length,
  recovery_workers: recovery.length,
  total_workers: all.length,
  service_bindings_validated: true,
  entrypoints_validated: true,
  unresolved_placeholders: 0,
  deployment_performed: false
}, null, 2));
