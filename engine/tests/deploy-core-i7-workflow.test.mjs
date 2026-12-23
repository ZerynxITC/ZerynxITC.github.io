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

test("CORE i7 deployment verifies and dry-runs all 27 Workers before applying migrations", () => {
  const dryRun = workflow.indexOf("Dry-run bundle all 27 Workers");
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
  assert.match(workflow, /automatic repair remains disabled/i);
  assert.match(workflow, /CLOUDFLARE_API_TOKEN/);
});

test("existing D1/KV resources are reused and only missing resources are created", () => {
  assert.match(workflow, /CF_ALLOW_RESOURCE_CREATE: "true"/);
  assert.match(workflow, /Reuse existing or create missing D1\/KV resources/);
  assert.match(provision, /const found = \(existing \|\| \[\]\)\.find\(\(item\) => item\.name === name\);[\s\S]*?if \(found\) return found\.uuid;[\s\S]*?if \(!allowResourceCreate\)/);
  assert.match(provision, /const found = \(existing \|\| \[\]\)\.find\(\(item\) => item\.title === title\);[\s\S]*?if \(found\) return found\.id;[\s\S]*?if \(!allowResourceCreate\)/);
  assert.match(provision, /POST/);
});

test("deployment intentionally skips runtime Worker probes and destructive 1101 replacement", () => {
  assert.match(workflow, /Finish deployment without runtime Worker probes/);
  assert.doesNotMatch(workflow, /Verify health once and keep coordinator connected to the site/);
  assert.doesNotMatch(workflow, /replace-worker-on-1101\.mjs/);
  assert.doesNotMatch(workflow, /Delete and recreate only Core Workers confirmed with Cloudflare 1101/);
  assert.match(workflow, /Deploy coordinator, gateways and subscription delivery/);
  assert.match(workflow, /Deploy guarded recovery plane/);
});
