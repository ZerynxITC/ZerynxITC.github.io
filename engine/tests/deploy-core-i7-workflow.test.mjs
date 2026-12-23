import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const workflow = await readFile(new URL("../../.github/workflows/deploy-core-i7.yml", import.meta.url), "utf8");
const provision = await readFile(new URL("../scripts/provision-cloudflare.mjs", import.meta.url), "utf8");
const replacementScript = await readFile(new URL("../scripts/replace-worker-on-1101.mjs", import.meta.url), "utf8");

test("CORE i7 production deployment is manual-only and requires explicit confirmation", () => {
  assert.match(workflow, /workflow_dispatch:/);
  assert.doesNotMatch(workflow, /^\s*(push|pull_request):/m);
  assert.match(workflow, /confirm_deploy:[\s\S]*?default: false[\s\S]*?type: boolean/);
  assert.match(workflow, /if: \$\{\{ inputs\.confirm_deploy == true \}\}/);
  assert.match(workflow, /environment: cloudflare-production/);
});

test("CORE i7 deployment verifies and dry-runs all 25 Workers before applying migrations", () => {
  const dryRun = workflow.indexOf("Dry-run bundle all 25 Workers");
  const migrations = workflow.indexOf("Apply D1 migrations to the three shared databases");
  const deployment = workflow.indexOf("Deploy tester, radar and optimizer dependencies");
  assert.ok(dryRun >= 0 && migrations > dryRun && deployment > migrations);
  assert.match(workflow, /node --experimental-strip-types cluster\/generate-configs\.mjs/);
  assert.match(workflow, /npm run validate:fleet/);
});

test("CORE i7 deploy uses dependency order and leaves recovery repair disabled", () => {
  const tester = workflow.indexOf("Deploy tester, radar and optimizer dependencies");
  const cores = workflow.indexOf("Deploy seven core Workers");
  const coordinator = workflow.indexOf("Deploy coordinator, gateways and subscription delivery");
  const recovery = workflow.indexOf("Deploy guarded recovery plane");
  assert.ok(tester >= 0 && cores > tester && coordinator > cores && recovery > coordinator);
  assert.match(workflow, /Recovery auto-repair remains disabled/);
  assert.match(workflow, /CLOUDFLARE_API_TOKEN/);
});

test("existing D1/KV resources are reused and only missing resources are created", () => {
  assert.match(workflow, /CF_ALLOW_RESOURCE_CREATE: "true"/);
  assert.match(workflow, /Reuse existing or create missing D1\/KV resources/);
  assert.match(provision, /const found = \(existing \|\| \[\]\)\.find\(\(item\) => item\.name === name\);[\s\S]*?if \(found\) return found\.uuid;[\s\S]*?if \(!allowResourceCreate\)/);
  assert.match(provision, /const found = \(existing \|\| \[\]\)\.find\(\(item\) => item\.title === title\);[\s\S]*?if \(found\) return found\.id;[\s\S]*?if \(!allowResourceCreate\)/);
  assert.match(provision, /POST/);
});

test("only Core Workers confirmed with 1101 are deleted and recreated with the same name", () => {
  const replacement = workflow.indexOf("Delete and recreate only Core Workers confirmed with Cloudflare 1101");
  const health = workflow.indexOf("Verify health once and keep coordinator connected to the site");
  assert.ok(replacement >= 0 && health > replacement);
  const section = workflow.slice(replacement, health);
  assert.ok(section.includes("cluster/generated/wrangler.zerynx-core-*.toml"));
  assert.ok(section.includes("replace-worker-on-1101.mjs"));
  assert.ok(section.includes("--probe-path /api/v1/health"));
  assert.equal(section.includes("--probe-path /api/v1/ping"), false);
  assert.match(replacementScript, /method: "DELETE"/);
  assert.match(replacementScript, /DELETE_VERIFIED/);
  assert.match(replacementScript, /Refusing deletion: Wrangler dry-run failed/);
  assert.match(replacementScript, /bindingSignature/);
  assert.ok(replacementScript.includes('method: "POST", body: JSON.stringify({ enabled: true })'));
  assert.match(replacementScript, /same-name recreation failed/);
  assert.match(replacementScript, /single fleet-wide health check only after/);
  assert.match(workflow, /All 25 Workers passed one health check each; coordinator service bindings are restored and connected/);
  assert.match(workflow, /trap restore_coordinator EXIT/);
  assert.equal(replacementScript.includes("/d1/database"), false);
  assert.equal(replacementScript.includes("/storage/kv/namespaces"), false);
  assert.doesNotMatch(section, /zerynx-subscription-/);
  assert.ok(section.includes('maintenance_config="cluster/generated/wrangler.zerynx-coordinator-01.maintenance.toml"'));
  assert.match(section, /Expected to detach exactly 7 coordinator Core service bindings/);
  assert.match(section, /npx wrangler deploy --config "\$maintenance_config"/);
  assert.match(section, /trap restore_coordinator EXIT/);
  assert.match(section, /Restoring coordinator Core service bindings/);
});
