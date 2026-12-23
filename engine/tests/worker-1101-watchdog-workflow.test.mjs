import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const workflow = readFileSync(new URL("../../.github/workflows/worker-1101-watchdog.yml", import.meta.url), "utf8");

test("1101 watchdog is monitoring-only by default for scheduled and manual runs", () => {
  assert.match(workflow, /enable_auto_repair:\s*\n\s*description:[^\n]+\n\s*type: boolean\n\s*required: true\n\s*default: false/);
  assert.match(workflow, /AUTO_REPAIR:\s*\$\{\{ inputs\.enable_auto_repair == true \}\}/);
  assert.doesNotMatch(workflow, /WORKER_1101_AUTOREPAIR_ENABLED[^\n]*\|\|\s*'true'/);
});

test("legacy deployment dispatch requires explicit opt-in and a checked-out repository", () => {
  const checkout = workflow.indexOf("name: Checkout repository for explicit repair dispatch");
  const dispatch = workflow.indexOf("name: Dispatch bounded legacy-engine repair only after explicit approval");
  assert.ok(checkout >= 0);
  assert.ok(dispatch > checkout);
  assert.match(workflow.slice(checkout, dispatch), /if: steps\.probe\.outputs\.incident == '1' && env\.AUTO_REPAIR == 'true'/);
  assert.match(workflow.slice(dispatch), /if: steps\.probe\.outputs\.incident == '1' && env\.AUTO_REPAIR == 'true'/);
  assert.match(workflow, /monitoring-only state/);
});
