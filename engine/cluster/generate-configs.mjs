import { readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { MAIN_WORKERS, RECOVERY_WORKERS, WORKER_LAYOUT } from "../src/core-i7.ts";

const here = dirname(fileURLToPath(import.meta.url));
const engine = resolve(here, "..");
const ci = process.argv.includes("--ci");
const coreSuffix = process.env.ZERYNX_CORE_SUFFIX || "";
const dependencySuffix = process.env.ZERYNX_DEPENDENCY_SUFFIX || "";
const optimizerSuffix = process.env.ZERYNX_OPTIMIZER_SUFFIX ?? dependencySuffix;
const optimizerServiceName = name => name + optimizerSuffix;
const coordinatorDependencySuffix = process.env.ZERYNX_COORDINATOR_DEPENDENCY_SUFFIX ?? dependencySuffix;
const coordinatorDependencyServiceName = name => name + coordinatorDependencySuffix;
const coreServiceName = name => coreSuffix ? name.replace(/-v2$/, "") + coreSuffix : name;
const dependencyServiceName = name => name + dependencySuffix;
const templatePath = resolve(engine, "wrangler.template.toml");
const provisionedPath = resolve(engine, "wrangler.toml");
const sourcePath = !ci && existsSync(provisionedPath) ? provisionedPath : templatePath;
const source = await readFile(sourcePath, "utf8");

function bindingValue(binding, field) {
  const pattern = field === "database_id"
    ? new RegExp('binding\\s*=\\s*"' + binding + '"[\\s\\S]*?database_id\\s*=\\s*"([^"]+)"')
    : new RegExp('binding\\s*=\\s*"' + binding + '"[\\s\\S]*?id\\s*=\\s*"([^"]+)"');
  return pattern.exec(source)?.[1] || "";
}
const d1Id = bindingValue("DB", "database_id");
const radarD1Id = bindingValue("RADAR_DB", "database_id");
const telemetryD1Id = bindingValue("TELEMETRY_DB", "database_id");
const rateId = bindingValue("RATE_LIMIT", "id");
const stateId = bindingValue("BOT_STATE", "id");
const baseLine = source.split(String.fromCharCode(10)).find(line => line.trim().startsWith("WORKER_BASE_URL")) || "";
const baseValue = baseLine ? baseLine.slice(baseLine.indexOf("=") + 1).trim().replace(/^"|"$/g, "") : "";
let baseSubdomain = "";
try { baseSubdomain = new URL(baseValue).hostname.split(".")[1] || ""; } catch {}
const validBaseSubdomain = /^[a-z0-9-]{3,63}$/.test(baseSubdomain) ? baseSubdomain : "";
const subdomain = process.env.CF_WORKERS_SUBDOMAIN || validBaseSubdomain || (ci ? "zerynx-ci" : "");
const accountId = process.env.CF_ACCOUNT_ID || (ci ? "00000000000000000000000000000000" : "");
const resolveId = (value, label) => {
  if (value && !value.startsWith("__")) return value;
  if (ci) return "00000000000000000000000000000000";
  throw new Error("Missing provisioned " + label + "; run the Cloudflare resource preflight first.");
};
const realD1 = resolveId(d1Id, "main D1 ID");
const realRadarD1 = resolveId(radarD1Id, "radar D1 ID");
const realTelemetryD1 = resolveId(telemetryD1Id, "telemetry D1 ID");
const realRate = resolveId(rateId, "RATE_LIMIT KV ID");
const realState = resolveId(stateId, "BOT_STATE KV ID");
if (!/^[a-z0-9-]{3,63}$/.test(subdomain)) throw new Error("Invalid workers.dev subdomain");
if (!/^[a-f0-9]{32}$/i.test(accountId)) throw new Error("Missing/invalid CF_ACCOUNT_ID");

const gatewayHosts = Array.from({ length: 4 }, (_, index) => "zerynx-gateway-" + String(index + 1).padStart(2, "0") + "." + subdomain + ".workers.dev");
const coordinatorHost = "zerynx-coordinator-01." + subdomain + ".workers.dev";
const coreWorkers = MAIN_WORKERS
  .filter(worker => worker.role === "core")
  .slice()
  .sort((a, b) => Number(a.core) - Number(b.core));
if (coreWorkers.length !== 4 || coreWorkers.some((worker, index) => worker.core !== index + 1)) {
  throw new Error("CORE_WORKER_ORDER_INVALID");
}
let suppliedCorePool = null;
if (process.env.ZERYNX_CORE_POOL_JSON) {
  try {
    suppliedCorePool = JSON.parse(process.env.ZERYNX_CORE_POOL_JSON);
    if (!suppliedCorePool || typeof suppliedCorePool !== "object" || Array.isArray(suppliedCorePool)) {
      throw new Error("CORE_POOL_JSON_MUST_BE_OBJECT");
    }
  } catch (error) {
    throw new Error("INVALID_ZERYNX_CORE_POOL_JSON: " + (error instanceof Error ? error.message : "parse failure"));
  }
}
const coreNameFor = worker => {
  const id = String(worker.core).padStart(2, "0");
  if (!suppliedCorePool) return coreServiceName(worker.name);
  const value = suppliedCorePool[id];
  if (value === null || value === "" || value === undefined) return "";
  if (typeof value !== "string" || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])$/i.test(value)) {
    throw new Error("INVALID_CORE_POOL_WORKER_NAME_" + id);
  }
  return value;
};
const targetList = WORKER_LAYOUT.map(worker => {
  const name = worker.role === "core" ? coreNameFor(worker) : worker.name;
  return { name, url: "https://" + name + "." + subdomain + ".workers.dev" };
});
const coreHosts = coreWorkers.map(worker => {
  const name = coreNameFor(worker);
  return name ? "https://" + name + "." + subdomain + ".workers.dev" : "";
});
const toml = value => JSON.stringify(String(value));
const service = (binding, name) => `[[services]]\nbinding = ${toml(binding)}\nservice = ${toml(name)}\n`;
const coreServiceBindings = coreWorkers.map(worker => {
  const id = String(worker.core).padStart(2, "0");
  const name = coreNameFor(worker);
  return name ? service("CORE_" + id, name) : "";
}).join("");
const gatewayServiceBindings = gatewayHosts.map((_, index) => service("GATEWAY_0" + (index + 1), "zerynx-gateway-0" + (index + 1))).join("");
const kv = (binding, id) => `[[kv_namespaces]]\nbinding = ${toml(binding)}\nid = ${toml(id)}\n`;
const d1 = `[[d1_databases]]\nbinding = "DB"\ndatabase_name = "zerynx-config-engine"\ndatabase_id = ${toml(realD1)}\nmigrations_dir = "../../migrations"\n`;
const radarD1 = `[[d1_databases]]\nbinding = "RADAR_DB"\ndatabase_name = "zerynx-config-radar"\ndatabase_id = ${toml(realRadarD1)}\nmigrations_dir = "../../radar/migrations"\n`;
const telemetryD1 = `[[d1_databases]]\nbinding = "TELEMETRY_DB"\ndatabase_name = "zerynx-config-telemetry"\ndatabase_id = ${toml(realTelemetryD1)}\nmigrations_dir = "../../recovery/migrations"\n`;
const common = (name, main, vars, extra = "", publicWorker = true) =>
  `name = ${toml(name)}\nmain = ${toml(main)}\ncompatibility_date = "2026-12-01"\nupload_source_maps = true\nworkers_dev = ${publicWorker}\n\n[observability]\nenabled = true\nhead_sampling_rate = 1.0\n\n[vars]\n${vars}\n\n${extra}`;

const generatedCluster = resolve(here, "generated");
const generatedRecovery = resolve(engine, "recovery", "generated");
await rm(generatedCluster, { recursive: true, force: true });
await rm(generatedRecovery, { recursive: true, force: true });
await mkdir(generatedCluster, { recursive: true });
await mkdir(generatedRecovery, { recursive: true });

const clusterFiles = [];
for (const worker of MAIN_WORKERS) {
  let config = "";
  if (worker.role === "core") {
    const coreId = String(worker.core).padStart(2, "0");
    const vars = [
      'APP_ENV = "production"',
      'ALLOWED_ORIGINS = "https://zerynxitc.github.io"',
      `NODE_HOST_ALLOWLIST = ${toml([coordinatorHost, ...gatewayHosts].join(","))}`,
      `WORKER_BASE_URL = ${toml("https://" + coordinatorHost)}`,
      `EDGE_WORKER_HOSTS = ${toml(gatewayHosts.join(","))}`,
      'MAX_REQUEST_BODY_BYTES = "16384"',
      'RADAR_MAX_NODES = "4"',
      'RADAR_TIMEOUT_MS = "1200"',
      `CORE_ID = ${toml(coreId)}`,
      'CONFIG_TESTING_REQUIRED = "true"'
    ].join("\n");
    const extras = d1 + radarD1 + telemetryD1 + kv("RATE_LIMIT", realRate) + kv("BOT_STATE", realState) +
      gatewayServiceBindings + [1,2,3].map(i => service("TESTER_0" + i, dependencyServiceName("zerynx-config-tester-0" + i))).join("");
    config = common(coreNameFor(worker), "../../src/core-entry.ts", vars, extras, true);
  } else if (worker.role === "radar") {
    const pool = Number(worker.name.slice(-2));
    const vars = [`RADAR_POOL_ID = ${toml(pool)}`, `RADAR_HOST_ALLOWLIST = ${toml(JSON.stringify(gatewayHosts))}`].join("\n");
    config = common(dependencyServiceName(worker.name), "../radar-worker.ts", vars, radarD1, true);
  } else if (worker.role === "tester") {
    const vars = [`ENGINE_BASE_URL = ${toml("https://" + coordinatorHost)}`, `EDGE_HOST_ALLOWLIST = ${toml(JSON.stringify(gatewayHosts))}`].join("\n");
    config = common(dependencyServiceName(worker.name), "../../src/config-probe.ts", vars, "", true);
  } else if (worker.role === "gateway") {
    config = common(worker.name, "../../src/edge-gateway.ts", "", coreServiceBindings, true);
  } else if (worker.role === "subscription") {
    config = common(worker.name, "../subscription-worker.ts", "", service("CORE", "zerynx-coordinator-01"), true);
  } else if (worker.role === "optimizer") {
    config = common(optimizerServiceName(worker.name), "../optimizer-worker.ts", "", "", true);
  } else if (worker.role === "coordinator") {
    const vars = [
      `RADAR_HOSTS_JSON = ${toml(JSON.stringify(gatewayHosts))}`,
      `CORE_HOSTS_JSON = ${toml(JSON.stringify(coreHosts))}`
    ].join("\n");
    const bindings = [
      coreServiceBindings,
      ...Array.from({length:4},(_,i)=>service("RADAR_0"+(i+1),coordinatorDependencyServiceName("zerynx-radar-pool-0"+(i+1)))),
      ...Array.from({length:3},(_,i)=>service("TESTER_0"+(i+1),coordinatorDependencyServiceName("zerynx-config-tester-0"+(i+1)))),
      service("OPTIMIZER",coordinatorDependencyServiceName("zerynx-optimizer-01"))
    ].join("");
    config = common(worker.name, "../coordinator-worker.ts", vars, bindings + '[triggers]\ncrons = ["* * * * *"]\n', true);
  }
  const path = resolve(generatedCluster, "wrangler." + worker.name + ".toml");
  await writeFile(path, config);
  clusterFiles.push(path);
}

const targetsToml = toml(JSON.stringify(targetList));
for (const worker of RECOVERY_WORKERS) {
  const role = worker.role;
  const template = await readFile(resolve(engine, "recovery", "wrangler." + role + ".toml"), "utf8");
  let config = template
    .replace('main = "worker.ts"', 'main = "../worker.ts"')
    .replaceAll("__BOT_STATE_KV_ID__", realState)
    .replaceAll("__D1_DATABASE_ID__", realD1)
    .replaceAll("__TELEMETRY_D1_DATABASE_ID__", realTelemetryD1)
    .replaceAll("__CF_ACCOUNT_ID__", accountId);
  if (["watchdog","diagnostician","validator"].includes(role)) {
    config = config.replace('WORKER_NAME = "' + worker.name + '"', 'WORKER_NAME = "' + worker.name + '"\nTARGET_WORKERS_JSON = ' + targetsToml);
  }
  const path = resolve(generatedRecovery, "wrangler." + worker.name + ".toml");
  await writeFile(path, config);
}
console.log(JSON.stringify({
  main_workers: clusterFiles.length,
  recovery_workers: RECOVERY_WORKERS.length,
  total_workers: clusterFiles.length + RECOVERY_WORKERS.length,
  targets: targetList.length,
  subdomain,
  output: ["engine/cluster/generated", "engine/recovery/generated"]
}, null, 2));
