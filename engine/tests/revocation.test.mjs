import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const worker = readFileSync(new URL("../src/app.ts", import.meta.url), "utf8");
const relay = readFileSync(new URL("../src/vless-handler.ts", import.meta.url), "utf8");
const capacityMigration = readFileSync(new URL("../migrations/0009_germany_capacity_full.sql", import.meta.url), "utf8");

test("public IP-wide deletion is disabled without proof of subscription ownership", () => {
  assert.doesNotMatch(worker, /async function deleteAllForIp\(/);
  assert.doesNotMatch(worker, /\/api\/v1\/vip\/delete-all/);
  assert.doesNotMatch(worker, /code\.toUpperCase\(\)==="DELETE ALL"/);
});

test("revoked subscriptions are denied by feed and existing VLESS sessions revalidate access", () => {
  assert.match(worker, /if\(!active\)return new Response\("subscription inactive",\{status:410/);
  assert.match(relay, /async function subscriptionIsActive\(/);
  assert.match(relay, /subscriptionIsActive\(env\.DB!, usage\.subscriptionId, accessCheckMs\)/);
  assert.match(relay, /subscription expired or revoked/);
});

test("Germany migration removes the synthetic reserved slot and restores all five real slots", () => {
  assert.match(capacityMigration, /WHEN 'DE' THEN 5/);
  assert.doesNotMatch(capacityMigration, /reserved_accounts/);
  const start = worker.indexOf("async function capacity(");
  const end = worker.indexOf("async function adminOverview(", start);
  const source = worker.slice(start, end);
  assert.match(source, /display_accounts:active_accounts/);
  assert.doesNotMatch(source, /reserved_accounts/);
});
