import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const workflow = await readFile(new URL("../../.github/workflows/deploy-core-i7.yml", import.meta.url), "utf8");
const provision = await readFile(new URL("../scripts/provision-cloudflare.mjs", import.meta.url), "utf8");
const replacementScript = await readFile(new URL("../scripts/replace-worker-on-1101.mjs", import.meta.url), "utf8");
const coreEntry = await readFile(new URL("../src/core-entry.ts", import.meta.url), "utf8");
const coreRuntime = await readFile(new URL("../src/core-runtime.ts", import.meta.url), "utf8");
const generator = await readFile(new URL("../cluster/generate-configs.mjs", import.meta.url), "utf8");
const coordinator = await readFile(new URL("../cluster/coordinator-worker.ts", import.meta.url), "utf8");
const configPage = await readFile(new URL("../../config.html", import.meta.url), "utf8");

test("CORE i7 production deployment requires explicit dispatch confirmation or the dedicated main-branch release marker", () => {
  assert.match(workflow, /workflow_dispatch:/);
  assert.ok(workflow.includes('push:\n    branches: [main]\n    paths:\n      - "engine/diagnostics/trigger-production-deploy.txt"'));
  assert.ok(workflow.includes("confirm_deploy:") && workflow.includes("default: false") && workflow.includes("type: boolean"));
  assert.ok(workflow.includes("if: ${{ github.event_name == 'push' || inputs.confirm_deploy == true }}"));
  assert.match(workflow, /environment: cloudflare-production/);
  assert.ok(workflow.includes("CLOUDFLARE_ACCOUNT_ID=$account_id"));
});
test("production deploy verifies Tester, Radar, Optimizer and all Recovery roles independently", () => {
  assert.ok(workflow.includes("Verify Tester, Radar and Optimizer workers independently"));
  assert.ok(workflow.includes("((.pool|tonumber) == ($pool|tonumber))"));
  assert.ok(workflow.includes("Verify all five Recovery Plane workers independently"));
  assert.ok(workflow.includes("auto_repair_enabled == false"));
  assert.ok(workflow.includes('build_id == "recovery-readiness-v2"'));
  assert.ok(workflow.includes("deployment_probe=$GITHUB_RUN_ID-$attempt"));
  assert.ok(workflow.includes('"Core $index runtime entrypoint" 24 5'));
  assert.ok(workflow.includes("six consecutive Cloudflare 1101 responses"));
  assert.ok(workflow.includes("Worker threw exception"));
  assert.ok(workflow.includes("grep -Eiq '1101|Worker threw exception'"));
  assert.ok(workflow.includes('if [[ "$attempt" -lt 6 ]]; then'));
  assert.ok(workflow.includes("six consecutive Cloudflare 1101 responses"));
  assert.ok(workflow.includes("Recovery plane is configured; automatic repair remains disabled."));
});

test("production deploy runs public issuance and real VLESS/Trojan tunnel smoke tests", () => {
  assert.ok(workflow.includes("End-to-end public issuance and VLESS/Trojan tunnel smoke tests"));
  assert.ok(workflow.includes("node scripts/smoke-api.mjs"));
  assert.ok(workflow.includes("node scripts/smoke-vless.mjs"));
  assert.ok(workflow.includes("node scripts/smoke-trojan.mjs"));
  assert.ok(workflow.includes('CF_API_TOKEN="$CLOUDFLARE_API_TOKEN"'));
  assert.ok(workflow.includes('WORKER_ADMIN_API_TOKEN="$(printf \'%s\' "$INTERNAL_TOKENS_JSON" | jq -r .admin)"'));
  assert.ok(workflow.includes('WORKER_BASE_URL="https://zerynx-gateway-01.$CF_WORKERS_SUBDOMAIN.workers.dev"'));
});

test("Cloudflare deployment hostname must match the static Config Center API pool", () => {
  assert.match(configPage, /zerynx-coordinator-01\.j-j2031\.workers\.dev/);
  assert.match(configPage, /zerynx-gateway-04\.j-j2031\.workers\.dev/);
  assert.ok(workflow.includes('[[ "$subdomain" == "j-j2031" ]] || {'));
  assert.ok(workflow.includes('[[ "$subdomain" == "j-j2031" ]] || {'));
});


test("CORE i7 deployment verifies and dry-runs all 24 Workers before applying migrations", () => {
  const dryRun = workflow.indexOf("Dry-run bundle all 24 Workers");
  const migrations = workflow.indexOf("Apply D1 migrations to the three shared databases");
  const deployment = workflow.indexOf("Deploy tester, radar and optimizer dependencies");
  assert.ok(dryRun >= 0 && migrations > dryRun && deployment > migrations);
  assert.match(workflow, /node --experimental-strip-types cluster\/generate-configs\.mjs/);
  assert.match(workflow, /npm run validate:fleet/);
});

test("CORE i7 deploy uses dependency order and deploys the guarded recovery plane", () => {
  const tester = workflow.indexOf("Deploy tester, radar and optimizer dependencies");
  const cores = workflow.indexOf("Deploy four server-bound Core Workers");
  const coordinator = workflow.indexOf("Deploy coordinator, gateways and subscription delivery");
  const recovery = workflow.indexOf("Deploy guarded recovery plane");
  assert.ok(tester >= 0 && cores > tester && coordinator > cores && recovery > coordinator);
  assert.match(workflow, /Deploy guarded recovery plane \(automatic repair remains disabled\)/);
  assert.match(workflow, /wrangler\.zerynx-recovery-repair\.toml/);
  assert.doesNotMatch(workflow, /AUTO_REPAIR_ENABLED: "true"/);
  assert.match(workflow, /CLOUDFLARE_API_TOKEN/);
  assert.ok(workflow.includes("CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}"));
  assert.ok(!workflow.includes("CF_API_TOKEN:"));
  assert.ok(provision.includes("process.env.CLOUDFLARE_API_TOKEN"));
  assert.ok(!provision.includes("process.env.CF_API_TOKEN"));
});

test("existing D1/KV resources are reused and missing resources are not auto-created", () => {
  assert.match(workflow, /CF_ALLOW_RESOURCE_CREATE: "false"/);
  assert.match(workflow, /Verify and reuse existing D1\/KV resources \(creation disabled; exactly three D1 and two KV\)/);
  assert.match(provision, /const found = \(existing \|\| \[\]\)\.find\(\(item\) => item\.name === name\);[\s\S]*?if \(found\) return found\.uuid;[\s\S]*?if \(!allowResourceCreate\)/);
  assert.match(provision, /const found = \(existing \|\| \[\]\)\.find\(\(item\) => item\.title === title\);[\s\S]*?if \(found\) return found\.id;[\s\S]*?if \(!allowResourceCreate\)/);
  assert.match(provision, /POST/);
});

test("CORE i7 deployment verifies coordinator, all route gateways and subscription delivery without destructive 1101 repair", () => {
  assert.doesNotMatch(workflow, /replace-worker-on-1101\.mjs/);
  assert.doesNotMatch(workflow, /Delete and recreate only Core Workers confirmed with Cloudflare 1101/);
  assert.doesNotMatch(workflow, /Capture Cloudflare runtime exceptions if 1101 replacement fails/);
  assert.match(workflow, /Diagnose all four Core runtimes, configs and D1\/KV bindings/);
  assert.match(workflow, /wrangler\.zerynx-core-\*-v2\.toml/);
  assert.match(workflow, /Expected exactly four isolated Core v2 configs/);
  assert.match(workflow, /Refusing to deploy or modify any v1 Core config/);
  assert.match(workflow, /Deploy each Core under a fresh, run-unique name/);
  assert.ok(workflow.includes('ZERYNX_CORE_SUFFIX: "-diag-${{ github.run_id }}"'));
  assert.match(workflow, /Verify Coordinator runtime independently/);
  assert.match(workflow, /Verify Coordinator-to-Core connections and remaining dependencies/);
  assert.match(workflow, /\.kv\.rate_limit == true and \.kv\.bot_state == true/);
  assert.match(workflow, /\/api\/v1\/health/);
  assert.match(workflow, /Verify all four route gateways and both subscription delivery workers/);
  assert.match(workflow, /configured_cores == 4 and \.healthy_cores >= 1/);
  assert.match(workflow, /\.plans \| length\) == 4/);
  assert.match(workflow, /role == "subscription-delivery" and \.status == "ready"/);
  assert.match(workflow, /Only one-time post-deploy health\/API checks ran/);
  assert.match(workflow, /coordinator="https:\/\/zerynx-coordinator-01\.\$CF_WORKERS_SUBDOMAIN\.workers\.dev\/api\/v1\/health"/);
  assert.match(workflow, /curl -sS --max-time 20/);
  assert.doesNotMatch(workflow, /health_path|zerynx-health-runtime-retry/);
  assert.ok((workflow.match(/curl -sS --max-time/g) || []).length >= 4);
});


test("generated Core CORS and Radar scan targets match the live site and gateway topology", () => {
  assert.match(generator, /ALLOWED_ORIGINS = "https:\/\/zerynxitc\.github\.io"/);
  assert.doesNotMatch(generator, /ALLOWED_ORIGINS = "https:\/\/zerynxit\.github\.io"/);
  assert.match(generator, /RADAR_HOSTS_JSON = \$\{toml\(JSON\.stringify\(gatewayHosts\)\)\}/);
  assert.match(generator, /RADAR_HOST_ALLOWLIST = \$\{toml\(JSON\.stringify\(gatewayHosts\)\)\}/);
  assert.match(generator, /const gatewayHosts = Array\.from\(\{ length: 4 \}/);
  assert.match(generator, /const coreHosts = coreWorkers\.map/);
  assert.match(coordinator, /const hosts = parseCoreHostSlots\(env\.CORE_HOSTS_JSON\)/);
  assert.match(coordinator, /hosts=parseRadarHosts\(env\.RADAR_HOSTS_JSON\)/);
});

test("Core runtime dispatcher is import-free and isolates runtime readiness from dependency probes", () => {
  assert.doesNotMatch(coreRuntime, /^import\s/m);
  assert.match(coreRuntime, /if \(isGet && pathname === "\/__runtime"\) return runtimeHealth\(env\)/);
  assert.match(coreRuntime, /pathname\.startsWith\("\/__probe\/"\)/);
  assert.match(workflow, /Core \$index runtime entrypoint/);
  assert.match(workflow, /Core \$index configuration/);
  assert.match(workflow, /Core \$index isolated probe \$probe/);
  assert.match(workflow, /npx wrangler tail/);
  assert.match(workflow, /\/__config/);
  assert.match(coreRuntime, /runHealthProbe\("main_d1", \(\) => checkMainD1\(env\.DB\), coreId\)/);
  assert.match(coreRuntime, /runHealthProbe\("radar_d1", \(\) => checkD1Table\(env\.RADAR_DB, "radar_results"\), coreId\)/);
  assert.match(coreRuntime, /runHealthProbe\("telemetry_d1", \(\) => checkD1Table\(env\.TELEMETRY_DB, "recovery_attempts"\), coreId\)/);
  assert.match(coreRuntime, /runHealthProbe\("rate_limit_kv", \(\) => checkKV\(env\.RATE_LIMIT\), coreId\)/);
  assert.match(coreRuntime, /runHealthProbe\("bot_state_kv", \(\) => checkKV\(env\.BOT_STATE\), coreId\)/);
  assert.match(coreRuntime, /diagnostics:/);
  assert.match(workflow, /Diagnose all four Core runtimes, configs and D1\/KV bindings/);
  assert.match(workflow, /\/__runtime/);
});

test("Coordinator standalone health is independent from Core and dependency bindings", () => {
  assert.match(coordinator, /url\.pathname==="\/health"/);
  assert.match(coordinator, /readiness_scope:"coordinator_runtime"/);
  assert.match(coordinator, /url\.pathname==="\/api\/v1\/health"/);
});

test("Core v2 keeps health and binding routes independent from heavy runtime imports", () => {
  assert.match(generator, /\.\.\/\.\.\/src\/core-entry\.ts/);
  assert.match(coreEntry, /^import type \{ CoreEnv \} from "\.\/core-runtime";/m);
  assert.doesNotMatch(coreEntry, /^import \{[^}]*dispatchCoreRequest/m);
  const healthGate = coreEntry.indexOf('if(isGet&&pathname==="/__runtime")');
  const dynamicImport = coreEntry.indexOf('await import("./app")');
  assert.ok(healthGate >= 0 && dynamicImport > healthGate);
  assert.match(coreEntry, /CORE_APP_LOAD_FAILED/);
  assert.match(coreRuntime, /const app = appModule;/);
  assert.match(coreRuntime, /ZERYNX_CORE_RUNTIME_CAUGHT/);
  assert.match(coreRuntime, /CORE_RUNTIME_UNAVAILABLE/);
  assert.match(coreRuntime, /return json\(/);
});


test("emergency fallback accepts protected JSON or multiline URI secrets", () => {
  assert.ok(coordinator.includes("JSON.parse(rawFallback)"));
  assert.ok(coordinator.includes("rawFallback.split(") && coordinator.includes("filter(Boolean)"));
  assert.ok(coordinator.includes("کانفیگ رایگان و غیر قابل فروش"));
  assert.ok(coordinator.includes("EMERGENCY_FALLBACK_CONFIGS"));
});


test("deployment reports emergency secret readiness without printing its value", () => {
  assert.ok(workflow.includes("EMERGENCY_FALLBACK_SECRET_PRESENT=true"));
  assert.ok(workflow.includes("ZERYNX_EMERGENCY_FALLBACK_CONFIGS"));
});

test("one failed Core deployment does not stop deployment of remaining Core slots", () => {
  assert.ok(workflow.includes("deploy_core_with_retry()"));
  assert.ok(workflow.includes('if ! deploy_core_with_retry "$config"; then'));
  assert.ok(workflow.includes("continuing to deploy the remaining Core slots."));
  assert.ok(workflow.includes("independent health checks will determine the live failover pool."));
});

test("Core deploy loop preserves the isolated v1 rollback fleet", () => {
  assert.match(workflow, /Deploy each Core under a fresh, run-unique name/);
  assert.match(workflow, /ZERYNX_CORE_SUFFIX: "-diag-\$\{\{ github\.run_id \}\}"/);
  assert.match(workflow, /zerynx-core-\$index\$\{ZERYNX_CORE_SUFFIX\}/);
  assert.match(generator, /config = common\(coreNameFor\(worker\), "\.\.\/\.\.\/src\/core-entry\.ts"/);
});
