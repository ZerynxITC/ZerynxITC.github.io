import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../src/app.ts", import.meta.url), "utf8");

test("Capacity waits for a fresh radar result before deciding route availability", async () => {
  assert.match(source, /const RADAR_CACHE_MS = 30_000/);
  const template = await readFile(new URL("../wrangler.template.toml", import.meta.url), "utf8");
  assert.doesNotMatch(template, /^\[triggers\]/m);
  assert.doesNotMatch(template, /^crons\s*=/m);
  assert.match(source, /async function ensureRadarFresh\(env: Env\)/);
  const capacityStart = source.indexOf("async function capacity(env: Env, ctx?: ExecutionContext)");
  const capacityEnd = source.indexOf("async function adminOverview", capacityStart);
  const capacitySource = source.slice(capacityStart, capacityEnd);
  assert.match(capacitySource, /await ensureRadarFresh\(env\)/);
  assert.doesNotMatch(capacitySource, /ctx\.waitUntil\(ensureRadarFresh\(env\)/);
  assert.doesNotMatch(capacitySource, /probeNodes\(env\)/);
});

test("Radar groups duplicate endpoints and never exposes internal node details", () => {
  assert.match(source, /const groups = new Map<string, \{ target: URL; nodes: Record<string, unknown>\[\]; local: boolean; binding\?: InternalWorkerBinding \}\>\(\)/);
  assert.match(source, /const key = target\.toString\(\)/);
  const start = source.indexOf("async function radar(");
  const end = source.indexOf("async function capacity(", start);
  const radarSource = source.slice(start, end);
  assert.match(radarSource, /ctx\.waitUntil\(ensureRadarFresh\(env\)/);
  assert.match(radarSource, /ready: Number\(result\?\.ready/);
  assert.doesNotMatch(radarSource, /last_error|endpoint|region|probe_mode|nodes: result/);
});

test("shared edge routes are probed through distinct configured worker gateways", () => {
  assert.ok(source.includes("const EDGE_NODE_INDEX: Record<string, number> = { DE: 0, GB: 1, US: 2, TR: 3 }"));
  assert.ok(source.includes("function gatewayBindingFor(env: Env, index: number)"));
  assert.ok(source.includes("await group.binding.fetch(probeRequest)"));
  assert.ok(source.includes("const edgeHosts = getConfiguredEdgeHosts(env);"));
  assert.ok(source.includes('const mappedHost = routeIndex === undefined || edgeHosts.length === 0 ? "" : edgeHosts[routeIndex % edgeHosts.length] || "";'));
  assert.ok(source.includes('if (mappedHost) endpoint = "https://" + mappedHost;'));
  assert.ok(!source.includes("existingOrigin !== canonicalOrigin"));
});

test("subscription feed returns a latency-ranked multi-gateway pool with a route-specific first choice", () => {
  assert.ok(source.includes('async function getEdgeWorkerHosts(request: Request, env: Env, preferredRoute = ""): Promise<string[]>'));
  assert.ok(source.includes('row.status !== "online"'));
  assert.ok(source.includes("Date.now() - checkedAt <= 120_000"));
  assert.match(source, /await getEdgeWorkerHosts\(request,\s*env,\s*serverCode\)/);
  assert.match(source, /candidates.sort\(\(a, b\) => a.latency - b.latency/);
  assert.match(source, /const pool = \[\.\.\.new Set\(ordered\.map\(\(candidate\) => candidate\.host\)\)\]\.slice\(0, 4\)/);
  assert.match(source, /return pool/);
  assert.match(source, /const routeTargets = String\(route \|\| ""\)\.toLowerCase\(\) === "de" \? hosts\.slice\(0, 1\) : hosts\.slice\(0, 4\)/);
  assert.match(source, /resolveWorkerIPv4s\(host\)/);
  assert.match(source, /buildTrojanConfigs/);
  assert.match(source, /preferred_route: preferredRoute \|\| null/);
});

test("local shared-edge checks never publish synthetic zero-millisecond latency", () => {
  assert.match(source, /latency = group\.local \? null : Date\.now\(\) - started/);
});


test("manual diagnostic Workers use workers.dev; production deploys directly to its stable route", async () => {
  const workflow = await readFile(new URL("../../.github/workflows/deploy-engine.yml", import.meta.url), "utf8");
  const isolation = await readFile(new URL("../../.github/workflows/worker-1101-isolation.yml", import.meta.url), "utf8");
  assert.doesNotMatch(workflow, /app-probe|wrangler\.app-probe\.toml/);
  assert.match(workflow, /npx wrangler deploy --config wrangler\.toml/);
  assert.doesNotMatch(isolation, /workers_dev = false/);
  assert.doesNotMatch(isolation, /scripts\/\$name\/subdomain/);
});


test("Core isolates reuse the shared D1 Gateway health observations before probing again", () => {
  assert.match(source, /SELECT COUNT\(\*\) AS total, SUM\(CASE WHEN last_check_at >= \? THEN 1 ELSE 0 END\) AS fresh/);
  assert.match(source, /Number\(freshness\?\.total \|\| 0\) === 4/);
  assert.match(source, /Number\(freshness\?\.fresh \|\| 0\) === 4/);
  assert.match(source, /ZERYNX_RADAR_SHARED_FRESHNESS_LOOKUP_FAILED/);
});

test("root readiness uses the same real D1 health contract as the Core health route", async () => {
  const workflow = await readFile(new URL("../../.github/workflows/deploy-engine.yml", import.meta.url), "utf8");
  const watchdog = await readFile(new URL("../../.github/workflows/worker-1101-watchdog.yml", import.meta.url), "utf8");
  assert.ok(source.includes('if (path === "/" && request.method === "GET") return coreHealth(env);'));
  assert.ok(source.includes('if ((path === "/health" || path === "/api/v1/health") && request.method === "GET") return coreHealth(env);'));
  assert.ok(workflow.includes("Core app root readiness probe"));
  assert.ok(workflow.includes('"$BASE/"'));
  assert.ok(workflow.includes("grep -q '\"status\":\"ready\"'"));
  assert.ok(!workflow.includes("/__boot"));
  assert.ok(!watchdog.includes("/__boot"));
});

test("production Worker uses the static app entrypoint and verifies its root after deployment", async () => {
  const template = await readFile(new URL("../wrangler.template.toml", import.meta.url), "utf8");
  const workflow = await readFile(new URL("../../.github/workflows/deploy-engine.yml", import.meta.url), "utf8");
  const app = await readFile(new URL("../src/app.ts", import.meta.url), "utf8");
  assert.ok(template.includes('main = "src/app.ts"'));
  assert.ok(workflow.includes("Verify core Worker app root readiness"));
  assert.ok(workflow.includes("grep -q '\"status\":\"ready\"'"));
  assert.ok(app.includes("export default {"));
  assert.ok(!workflow.includes("app-import-probe.ts"));
  assert.ok(!template.includes('main = "src/diagnostic-entry.ts"'));
});

test("production deployment is gated and safe release never runs D1 migrations or rollback", async () => {
  const workflow = await readFile(new URL("../../.github/workflows/deploy-engine-safe.yml", import.meta.url), "utf8");
  const legacy = await readFile(new URL("../../.github/workflows/deploy-engine.yml", import.meta.url), "utf8");
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /^\s+push:/m);
  assert.match(workflow, /CF_ALLOW_RESOURCE_CREATE: "false"/);
  assert.match(workflow, /wrangler deploy --config wrangler\.toml/);
  assert.doesNotMatch(workflow, /wrangler d1 migrations apply/);
  assert.doesNotMatch(workflow, /wrangler delete/);
  assert.doesNotMatch(workflow, /wrangler rollback/);
  assert.doesNotMatch(legacy, /^\s+push:/m);
});

test("admin connectivity diagnostics are fixed-target, authenticated and included in release smoke", async () => {
  const workflow = await readFile(new URL("../../.github/workflows/deploy-engine.yml", import.meta.url), "utf8");
  const source = await readFile(new URL("../src/app.ts", import.meta.url), "utf8");
  const smoke = await readFile(new URL("../scripts/smoke-sites.mjs", import.meta.url), "utf8");
  assert.match(source, /\/api\/v1\/admin\/connectivity/);
  assert.match(source, /authorized\(request, internalToken\(env, "admin"\)\)/);
  assert.match(source, /admin-connectivity-probe/);
  assert.match(smoke, /www\.youtube\.com/);
  assert.match(smoke, /www\.instagram\.com/);
  assert.match(smoke, /api\.telegram\.org/);
  assert.match(workflow, /Report YouTube, Instagram and Telegram TCP reachability/);
});

test("safe deployment configures the four replacement edge hosts without deleting legacy workers", async () => {
  const workflow = await readFile(new URL("../../.github/workflows/deploy-engine-safe.yml", import.meta.url), "utf8");
  const provision = await readFile(new URL("../scripts/provision-cloudflare.mjs", import.meta.url), "utf8");
  const template = await readFile(new URL("../wrangler.template.toml", import.meta.url), "utf8");
  for (const worker of ["zerynx-gateway-01", "zerynx-gateway-02", "zerynx-gateway-03", "zerynx-gateway-04"]) {
    assert.ok(workflow.includes(worker), `safe health verification must include ${worker}`);
    assert.ok(provision.includes(worker), `provisioner must include ${worker}`);
  }
  assert.ok(template.includes('EDGE_WORKER_HOSTS = "__EDGE_WORKER_HOSTS__"'));
  assert.ok(provision.includes('.replaceAll("__EDGE_WORKER_HOSTS__"'));
  assert.ok(provision.includes('.replaceAll("__NODE_HOST_ALLOWLIST__"'));
  const edgeHostList = provision.match(/\.replaceAll\("__EDGE_WORKER_HOSTS__", \[([^\]]+)\]/)?.[1] || "";
  assert.deepEqual([...edgeHostList.matchAll(/"(zerynx-[a-z0-9-]+)"/g)].map((match) => match[1]), [
    "zerynx-gateway-01",
    "zerynx-gateway-02",
    "zerynx-gateway-03",
    "zerynx-gateway-04"
  ], "logical route indexes must map only to the four Edge Workers, never the Core");
  assert.match(provision, /__NODE_HOST_ALLOWLIST__.*zerynx-coordinator-01/s, "the Core remains allowlisted separately");
  assert.doesNotMatch(provision, /zerynx-config-edge-[234]/, "broken legacy Edge hosts must not be reintroduced");
  assert.match(workflow, /CF_ALLOW_RESOURCE_CREATE: "false"/);
  assert.doesNotMatch(workflow, /wrangler d1 migrations apply/);
  assert.doesNotMatch(workflow, /wrangler delete/);
  const appSource = await readFile(new URL("../src/app.ts", import.meta.url), "utf8");
  assert.doesNotMatch(appSource, /async scheduled\s*\(/, "core Worker must not export the crashing scheduled handler");
});

test("1101 watchdog is manual-only and never runs scheduled scans", async () => {
  const watchdog = await readFile(new URL("../../.github/workflows/worker-1101-watchdog.yml", import.meta.url), "utf8");
  assert.match(watchdog, /workflow_dispatch:/);
  assert.doesNotMatch(watchdog, /^\s*schedule:/m);
  assert.doesNotMatch(watchdog, /cron:/);
  assert.match(watchdog, /if: github\.event_name == 'workflow_dispatch'/);
});


test("data plane avoids a quota-cache lookup for every frame while keeping periodic access checks", async () => {
  const proxy = await readFile(new URL("../src/vless-handler.ts", import.meta.url), "utf8");
  const reserveStart = proxy.indexOf("const reserveQuota = async");
  const reserveEnd = proxy.indexOf("const releaseUnusedReservation", reserveStart);
  const reserve = proxy.slice(reserveStart, reserveEnd);
  assert.ok(reserve.indexOf("if (reservedRemaining < requested)") < reserve.indexOf("subscriptionIsActive"));
  assert.match(proxy, /accessTimer = setInterval/);
  assert.match(proxy, /ACCESS_RECHECK_MS/);
});


test("backup gateways deploy the full engine with shared D1/KV and their own worker hostname", async () => {
  const workflow = await readFile(new URL("../../.github/workflows/deploy-engine.yml", import.meta.url), "utf8");
  const start = workflow.indexOf("Deploy three additional Cloudflare route gateways");
  const end = workflow.indexOf("Set production gateway URLs", start);
  const deploy = workflow.slice(start, end);
  assert.match(deploy, /main = "src\/app\.ts"/);
  assert.match(deploy, /binding = "DB"/);
  assert.match(deploy, /binding = "RATE_LIMIT"/);
  assert.match(deploy, /binding = "BOT_STATE"/);
  assert.match(deploy, /--secrets-file/);
  assert.doesNotMatch(deploy, /wrangler secret put INTERNAL_TOKENS_JSON/);
  assert.doesNotMatch(deploy, /src\/edge-gateway\.ts|binding = "CORE"/);
  assert.match(workflow, /Verify all four independent engine replicas/);
});

test("core Worker binds its internal secret atomically with the Worker code", async () => {
  const workflow = await readFile(new URL("../../.github/workflows/deploy-engine.yml", import.meta.url), "utf8");
  const start = workflow.indexOf("Deploy Config Engine with guarded 1101 delete/recreate");
  const end = workflow.indexOf("Verify core Worker app root readiness after atomic code and secret deployment", start);
  const deploy = workflow.slice(start, end);
  assert.match(deploy, /wrangler deploy --config wrangler\.toml --secrets-file/);
  assert.doesNotMatch(deploy, /wrangler secret put INTERNAL_TOKENS_JSON/);
});


test("safe release deploys the rotated internal token and verifies real Edge routes", async () => {
  const workflow = await readFile(new URL("../../.github/workflows/deploy-engine-safe.yml", import.meta.url), "utf8");
  const rotate = workflow.indexOf("name: Rotate and mask internal tokens");
  const deploy = workflow.indexOf("name: Deploy Core only");
  const verify = workflow.indexOf("name: Verify Core and all four Edge routes");
  assert.ok(rotate >= 0 && deploy > rotate && verify > deploy, "token rotation must precede deployment and route checks");
  const deployBlock = workflow.slice(deploy, verify);
  assert.match(deployBlock, /INTERNAL_TOKENS_JSON/);
  assert.match(deployBlock, /--secrets-file/);
  assert.match(workflow, /api\/v1\/capacity/);
  assert.match(workflow, /api\/v1\/connect\/de-balanced/);
  assert.match(workflow, /api\/v1\/trojan\/de-balanced/);
  assert.match(workflow, /test "\$protocol_status" = "426"/);
});

test("CORE i7 fleet deployment verifies Coordinator dependencies and four Core upstreams on every Gateway", async () => {
  const workflow = await readFile(new URL("../../.github/workflows/deploy-core-i7.yml", import.meta.url), "utf8");
  const gateway = await readFile(new URL("../src/edge-gateway.ts", import.meta.url), "utf8");
  const coordinator = await readFile(new URL("../cluster/coordinator-worker.ts", import.meta.url), "utf8");
  assert.match(workflow, /coordinator="https:\/\/zerynx-coordinator-01\.\$CF_WORKERS_SUBDOMAIN\.workers\.dev\/api\/v1\/health"/);
  assert.match(workflow, /\(\.cores \| length\) == 4/);
  assert.match(workflow, /\(\.cores \| length\) == 4/);
  assert.match(workflow, /\(\.radars \| length\) == 4/);
  assert.match(workflow, /\(\.testers \| length\) == 3/);
  assert.ok(gateway.includes("const routable = healthy.length > 0"));
  assert.match(coordinator, /new Request\("https:\/\/internal\/health"\)/);
  assert.match(coordinator, /body\?\.role\s*===\s*"core"/);
  assert.match(coordinator, /const dependenciesOk=/);
});

test("CORE i7 deployment workflow does not invoke 1101 recovery probes", async () => {
  const workflow = await readFile(new URL("../../.github/workflows/deploy-core-i7.yml", import.meta.url), "utf8");
  assert.doesNotMatch(workflow, /replace-worker-on-1101\.mjs/);
  assert.doesNotMatch(workflow, /--check-only/);
});
