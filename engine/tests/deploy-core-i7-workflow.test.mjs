import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const workflow = await readFile(new URL("../../.github/workflows/deploy-core-i7.yml", import.meta.url), "utf8");

test("CORE i7 production deployment is manual-only and requires explicit confirmation", () => {
  assert.match(workflow, /workflow_dispatch:/);
  assert.doesNotMatch(workflow, /^\s*(push|pull_request):/m);
  assert.match(workflow, /confirm_deploy:[\s\S]*?type: boolean/);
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

test("missing D1/KV resources are bootstrapped by default and existing resources are reused", () => {
  const bootstrap = workflow.slice(workflow.indexOf("bootstrap_resources:"), workflow.indexOf("permissions:"));
  assert.match(bootstrap, /default: true/);
  assert.match(workflow, /CF_ALLOW_RESOURCE_CREATE:/);
  assert.match(workflow, /Verify or bootstrap exactly three D1 and two KV resources/);
});
