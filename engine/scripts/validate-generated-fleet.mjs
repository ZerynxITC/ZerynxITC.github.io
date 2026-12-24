import { readFile, readdir, access } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MAIN_WORKERS, RECOVERY_WORKERS, WORKER_LAYOUT, validateWorkerLayout } from "../src/core-i7.ts";

const engine = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const clusterDir = resolve(engine, "cluster", "generated");
const recoveryDir = resolve(engine, "recovery", "generated");
const fail = (message) => { throw new Error("FLEET_PREFLIGHT_FAILED: " + message); };
const validD1 = value =>
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value) ||
  /^[a-f0-9]{32}$/i.test(value);
const validKv = value => /^[a-f0-9]{32}$/i.test(value);
validateWorkerLayout();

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
    if (/__[A-Z0-9_]+__/.test(source)) fail(file + " contains an unresolved provisioning placeholder");
    const d1Ids = [...source.matchAll(/^database_id\s*=\s*"([^"]+)"\s*$/gm)].map(match => match[1]);
    const kvIds = [...source.matchAll(/^id\s*=\s*"([^"]+)"\s*$/gm)].map(match => match[1]);
    if (d1Ids.some(id => !validD1(id))) fail(file + " contains an invalid D1 ID");
    if (kvIds.some(id => !validKv(id))) fail(file + " contains an invalid KV ID");

    const expectedD1 = prefix === "cluster"
      ? (name.startsWith("zerynx-core-") ? 3 : name.startsWith("zerynx-radar-pool-") ? 1 : 0)
      : (name === "zerynx-recovery-repair" ? 1 : 0);
    const expectedKv = prefix === "cluster"
      ? (name.startsWith("zerynx-core-") ? 2 : 0)
      : 1;
    if (d1Ids.length !== expectedD1) fail(file + " has " + d1Ids.length + " D1 bindings; expected " + expectedD1);
    if (kvIds.length !== expectedKv) fail(file + " has " + kvIds.length + " KV bindings; expected " + expectedKv);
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
const coreConfigs = cluster.filter(item => /^zerynx-core-0[1-7]-v2$/.test(item.name));
if (coreConfigs.length !== 7) fail("expected exactly seven Core v2 configs");
let normalizedCoreConfig = null;
for (const item of coreConfigs) {
  const match = /^zerynx-core-(0[1-7])-v2$/.exec(item.name);
  const expectedId = match ? match[1] : "";
  const configuredId = /^CORE_ID\s*=\s*"([0-9]{2})"\s*$/m.exec(item.source)?.[1] || "";
  if (configuredId !== expectedId) fail(item.file + " CORE_ID " + configuredId + " does not match Worker name " + item.name);
  if (!/^main\s*=\s*"\.\.\/\.\.\/src\/core-entry\.ts"\s*$/m.test(item.source)) {
    fail(item.file + " does not use the expected Core entrypoint");
  }
  for (const binding of ["DB","RADAR_DB","TELEMETRY_DB","RATE_LIMIT","BOT_STATE","TESTER_01","TESTER_02","TESTER_03"]) {
    const expectedLine = 'binding = "' + binding + '"';
    if (!item.source.split("\n").some(line => line.trim() === expectedLine)) {
      fail(item.file + " is missing binding " + binding);
    }
  }
  if (!/^upload_source_maps\s*=\s*true\s*$/m.test(item.source)) {
    fail(item.file + " has source maps disabled");
  }
  const normalized = item.source
    .replace(/^name\s*=\s*"[^"]+"\s*$/m, 'name = "__CORE_NAME__"')
    .replace(/^CORE_ID\s*=\s*"[^"]+"\s*$/m, 'CORE_ID = "__CORE_ID__"');
  if (normalizedCoreConfig === null) normalizedCoreConfig = normalized;
  else if (normalized !== normalizedCoreConfig) fail(item.file + " differs from the shared Core runtime configuration");
}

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
if (cluster.length !== 22 || recovery.length !== 5 || all.length !== 27) fail("expected 22 main + 5 recovery Workers");
console.log(JSON.stringify({
  ok: true,
  main_workers: cluster.length,
  recovery_workers: recovery.length,
  total_workers: all.length,
  d1_bindings_validated: all.reduce((n, item) => n + [...item.source.matchAll(/^database_id\s*=/gm)].length, 0),
  kv_bindings_validated: all.reduce((n, item) => n + [...item.source.matchAll(/^id\s*=/gm)].length, 0),
  service_bindings_validated: true,
  entrypoints_validated: true,
  unresolved_placeholders: 0,
  deployment_performed: false
}, null, 2));
, "m").test(item.source)) {
      fail(item.file + " is missing binding " + binding);
    }
  }
  if (!/^upload_source_maps\s*=\s*true\s*$/m.test(item.source)) {
    fail(item.file + " has source maps disabled");
  }
  const normalized = item.source
    .replace(/^name\s*=\s*"[^"]+"\s*$/m, 'name = "__CORE_NAME__"')
    .replace(/^CORE_ID\s*=\s*"[^"]+"\s*$/m, 'CORE_ID = "__CORE_ID__"');
  if (normalizedCoreConfig === null) normalizedCoreConfig = normalized;
  else if (normalized !== normalizedCoreConfig) fail(item.file + " differs from the shared Core runtime configuration");
}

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
if (cluster.length !== 22 || recovery.length !== 5 || all.length !== 27) fail("expected 22 main + 5 recovery Workers");
console.log(JSON.stringify({
  ok: true,
  main_workers: cluster.length,
  recovery_workers: recovery.length,
  total_workers: all.length,
  d1_bindings_validated: all.reduce((n, item) => n + [...item.source.matchAll(/^database_id\s*=/gm)].length, 0),
  kv_bindings_validated: all.reduce((n, item) => n + [...item.source.matchAll(/^id\s*=/gm)].length, 0),
  service_bindings_validated: true,
  entrypoints_validated: true,
  unresolved_placeholders: 0,
  deployment_performed: false
}, null, 2));
