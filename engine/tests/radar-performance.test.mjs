import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../src/app.ts", import.meta.url), "utf8");

test("Capacity returns immediately while radar refresh runs in the background", async () => {
  assert.match(source, /const RADAR_CACHE_MS = 30_000/);
  const template = await readFile(new URL("../wrangler.template.toml", import.meta.url), "utf8");
  // Keep the production Worker free of scheduled triggers while isolating
  // the 1101 startup failure. Radar refresh is request-driven via waitUntil.
  assert.doesNotMatch(template, /^\[triggers\]/m);
  assert.doesNotMatch(template, /^crons\s*=/m);
  assert.match(source, /async function ensureRadarFresh\(env: Env\)/);
  const capacityStart = source.indexOf("async function capacity(env: Env, ctx?: ExecutionContext)");
  const capacityEnd = source.indexOf("async function adminOverview", capacityStart);
  const capacitySource = source.slice(capacityStart, capacityEnd);
  assert.match(capacitySource, /ctx\.waitUntil\(ensureRadarFresh\(env\)/);
  assert.doesNotMatch(capacitySource, /await ensureRadarFresh\(env\)/);
  assert.doesNotMatch(capacitySource, /probeNodes\(env\)/);
});

test("Radar groups duplicate endpoints and never exposes internal node details", () => {
  assert.match(source, /const groups = new Map<string, \{ target: URL; nodes: Record<string, unknown>\[\]; local: boolean \}\>\(\)/);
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
  assert.ok(source.includes("const edgeHosts = getConfiguredEdgeHosts(env);"));
  assert.ok(source.includes('const mappedHost = routeIndex === undefined ? "" : edgeHosts[routeIndex] || "";'));
  assert.ok(source.includes('if (mappedHost) endpoint = "https://" + mappedHost;'));
  assert.ok(!source.includes("existingOrigin !== canonicalOrigin"));
});

test("subscription feed returns a latency-ranked multi-gateway pool with a route-specific first choice", () => {
  assert.ok(source.includes('async function getEdgeWorkerHosts(request: Request, env: Env, preferredRoute = ""): Promise<string[]>'));
  assert.ok(source.includes('row.status !== "online"'));
  assert.ok(source.includes("Date.now() - checkedAt <= 120_000"));
  assert.ok(source.includes("await getEdgeWorkerHosts(request, env, serverCode)"));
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

test("root readiness is a simple status check; D1 health is checked separately", async () => {
  const workflow = await readFile(new URL("../../.github/workflows/deploy-engine.yml", import.meta.url), "utf8");
  const watchdog = await readFile(new URL("../../.github/workflows/worker-1101-watchdog.yml", import.meta.url), "utf8");
  assert.match(source, /path === "\/" && request\.method === "GET"/);
  assert.match(source, /return json\(\{ ok: true, status: "ready" \}\)/);
  assert.doesNotMatch(source, /__boot/);
  assert.doesNotMatch(workflow, /__boot/);
  assert.doesNotMatch(watchdog, /__boot/);
});

test("production Worker uses the original app entrypoint and verifies it after deployment", async () => {
  const template = await readFile(new URL("../wrangler.template.toml", import.meta.url), "utf8");
  const workflow = await readFile(new URL("../../.github/workflows/deploy-engine.yml", import.meta.url), "utf8");
  const app = await readFile(new URL("../src/app.ts", import.meta.url), "utf8");
  assert.ok(template.split(/\r?\n/).includes('main = "src/app.ts"'));
  assert.match(workflow, /Deploy Config Engine Worker in place[\s\S]*?Verify core Worker after atomic code and secret deployment/);
  assert.match(workflow, /Verify core Worker health after atomic deployment[\s\S]*?api\/v1\/health/);
  assert.match(app, /export default \{/);
  assert.doesNotMatch(workflow, /app-import-probe\.ts|wrangler\.app-probe\.toml/);
  assert.ok(!template.includes('main = "src/diagnostic-entry.ts"'));
});

test("production deployment is gated and does not roll back a failed release", async () => {
  const workflow = await readFile(new URL("../../.github/workflows/deploy-engine.yml", import.meta.url), "utf8");
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /^\s+push:/m);
  assert.match(workflow, /CF_ALLOW_RESOURCE_CREATE:.*github\.event_name == 'workflow_dispatch'.*bootstrap_resources == 'true'/);
  assert.doesNotMatch(workflow, /Automatic rollback if release verification fails/);
  assert.doesNotMatch(workflow, /wrangler rollback/);
  assert.match(workflow, /inputs\.bootstrap_resources/);
  assert.match(workflow, /workers_subdomain:/);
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

test("deployment bootstraps four gateway hosts only when explicitly selected", async () => {
  const workflow = await readFile(new URL("../../.github/workflows/deploy-engine.yml", import.meta.url), "utf8");
  const provision = await readFile(new URL("../scripts/provision-cloudflare.mjs", import.meta.url), "utf8");
  const template = await readFile(new URL("../wrangler.template.toml", import.meta.url), "utf8");
  for (const worker of ["zerynx-config-edge-2", "zerynx-config-edge-3", "zerynx-config-edge-4"]) {
    assert.ok(workflow.includes(worker), `deployment workflow must explicitly account for ${worker}`);
    assert.ok(provision.includes(worker), `provisioner must explicitly account for ${worker}`);
  }
  // The generated host list is injected by the provisioner; the TOML template
  // intentionally contains a placeholder rather than hard-coded account hosts.
  assert.ok(template.includes('EDGE_WORKER_HOSTS = "__EDGE_WORKER_HOSTS__"'));
  assert.match(workflow, /bootstrap_resources:/);
  assert.match(workflow, /EDGE_WORKER_BASE_URLS=.*zerynx-config-edge-4/);
  assert.ok(provision.includes('"zerynx-config-engine"'), "radar host list must target the canonical core");
  assert.ok(!provision.includes('"zerynx-config-engine-v6"'), "radar host list must not retain the legacy v6 core");
  const deployMainIndex = workflow.indexOf("Deploy Config Engine Worker in place");
  const deployEdgesIndex = workflow.indexOf("Deploy three additional Cloudflare route gateways");
  const cleanupLegacyIndex = workflow.indexOf("Remove failed v8/v9/v10/v11 and legacy v6/v7 after all production data-path checks pass");
  assert.ok(deployMainIndex >= 0 && deployEdgesIndex > deployMainIndex && cleanupLegacyIndex > deployEdgesIndex,
    "legacy core must only be deleted after canonical core and all gateway bindings and data-path checks are deployed");
  const appSource = await readFile(new URL("../src/app.ts", import.meta.url), "utf8");
  assert.doesNotMatch(appSource, /async scheduled\s*\(/, "core Worker must not export the crashing scheduled handler");
  assert.match(workflow, /--secrets-file/);
  assert.match(workflow, /WORKER_INTERNAL_TOKENS_JSON/);
  assert.match(workflow, /zerynx-worker-internal-v1:/, "internal credentials are derived only inside the deploy step");
  assert.doesNotMatch(workflow, /WORKER_INTERNAL_TOKENS_JSON=\$\{\{[^}]+\}\}.*GITHUB_ENV/);
  const deployJob = workflow.match(/deploy-engine:\\n([\\s\\S]*?)\\n    steps:/)?.[1] || "";
  assert.doesNotMatch(deployJob, /^\\s+CF_API_TOKEN:/m, "Cloudflare API token must not be job-wide");
  assert.match(workflow, /createHmac\("sha256", master\)/);
  assert.match(workflow, /zerynx-worker-internal-v1:/);
  assert.match(workflow, /backup gateway rollout is paused/);
});

test("1101 watchdog scans every Worker and uses a bounded, opt-in repair budget", async () => {
  const watchdog = await readFile(new URL("../../.github/workflows/worker-1101-watchdog.yml", import.meta.url), "utf8");
  for (const worker of ["zerynx-engine-prod", "zerynx-config-edge-2", "zerynx-config-edge-3", "zerynx-config-edge-4"]) assert.ok(watchdog.includes(worker));
  assert.match(watchdog, /cron: "\*\/5 \* \* \* \*"/);
  assert.match(watchdog, /WORKER_1101_AUTOREPAIR_ENABLED/);
  assert.match(watchdog, /recent_count/);
  assert.match(watchdog, /7200/);
  assert.match(watchdog, /-ge 8/);
});


test("data plane avoids a quota-cache lookup for every frame while keeping periodic access checks", async () => {
  const proxy = await readFile(new URL("../src/vless.ts", import.meta.url), "utf8");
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
  const start = workflow.indexOf("Deploy Config Engine Worker in place");
  const end = workflow.indexOf("Verify core Worker after atomic code and secret deployment", start);
  const deploy = workflow.slice(start, end);
  assert.match(deploy, /wrangler deploy --config wrangler\.toml --secrets-file/);
  assert.doesNotMatch(deploy, /wrangler secret put INTERNAL_TOKENS_JSON/);
});

test("Cloudflare workflows refuse ambiguous multi-account token selection", async () => {
  for (const path of [
    "../../.github/workflows/deploy-engine.yml",
    "../../.github/workflows/worker-1101-isolation.yml"
  ]) {
    const workflow = await readFile(new URL(path, import.meta.url), "utf8");
    assert.match(workflow, /ACCOUNT_IDS=.*\.result\[\]\.id/);
    assert.match(workflow, /ACCOUNT_COUNT=/);
    assert.match(workflow, /Token can access multiple Cloudflare accounts/);
    assert.doesNotMatch(workflow, /\.result\[0\]\.id/, "never silently select the first account");
  }
});
