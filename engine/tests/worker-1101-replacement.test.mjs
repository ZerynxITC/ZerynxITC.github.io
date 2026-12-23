import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const helper = await readFile(new URL("../scripts/replace-worker-on-1101.mjs", import.meta.url), "utf8");

test("1101 replacement is gated by a precise runtime signature", () => {
  assert.match(helper, /error code:\\s\*1101/);
  assert.match(helper, /if \(!incident\)/);
  assert.match(helper, /no DELETE performed/);
});

test("replacement snapshots settings and dry-runs before the destructive API call", () => {
  const snapshot = helper.indexOf("const before = await settings(worker)");
  const dryRun = helper.indexOf("if (!wrangler(configPath, secretFile, true, worker))");
  const deletionMarker = 'const deleted = await apiCall(api + "/workers/scripts/" + encodeURIComponent(worker), { method: "DELETE" });';
  const deletion = helper.lastIndexOf(deletionMarker);
  assert.ok(snapshot >= 0 && dryRun > snapshot && deletion > dryRun);
  assert.match(helper, /Refusing deletion: current settings\/bindings cannot be captured/);
});

test("replacement verifies deletion, recreates the same Wrangler name, and restores workers.dev", () => {
  assert.match(helper, /await waitSettings\(worker, false\)/);
  assert.match(helper, /RECREATE .*attempt/);
  assert.match(helper, /await waitSettings\(worker, true\)/);
  assert.match(helper, /binding signature mismatch/i);
  assert.match(helper, /method: "POST", body: JSON\.stringify\(\{ enabled: true \}\)/);
});

test("replacement never calls D1 or KV delete endpoints", () => {
  assert.doesNotMatch(helper, /\/d1\/database[^\n]*DELETE/i);
  assert.doesNotMatch(helper, /\/storage\/kv\/namespaces[^\n]*DELETE/i);
});

test("replacement defers the single health check until coordinator reconnection", () => {
  assert.match(helper, /single fleet-wide health check only after/);
  assert.doesNotMatch(helper, /POSTCHECK/);
});

test("replacement fingerprints all binding configuration rather than only binding names and types", async () => {
  const { bindingSignature } = await import("../scripts/worker-binding-signature.mjs");
  const original = bindingSignature([{ name: "DB", type: "d1", id: "database-a" }]);
  const sameDifferentKeyOrder = bindingSignature([{ type: "d1", id: "database-a", name: "DB" }]);
  const differentResource = bindingSignature([{ name: "DB", type: "d1", id: "database-b" }]);
  assert.deepEqual(original, sameDifferentKeyOrder);
  assert.notDeepEqual(original, differentResource);
});

test("confirmed 1101 Worker is directly recreated after binding snapshot and dry-run", () => {
  const snapshot = helper.indexOf("const expected = bindingSignature(before.payload.result.bindings)");
  const dryRun = helper.indexOf("if (!wrangler(configPath, secretFile, true, worker))");
  const deletionMarker = 'const deleted = await apiCall(api + "/workers/scripts/" + encodeURIComponent(worker), { method: "DELETE" });';
  const deletion = helper.indexOf(deletionMarker, dryRun);
  assert.ok(snapshot >= 0 && dryRun > snapshot && deletion > dryRun);
  assert.doesNotMatch(helper, /validateReplacementCandidate/);
  assert.match(helper, /Do not spend time on disposable candidate Workers/);
});

test("replacement readiness requires the exact app ping and fully healthy D1 health signatures", async () => {
  const { isHealthyProbeResponse } = await import("../scripts/worker-readiness.mjs");
  assert.equal(isHealthyProbeResponse("/api/v1/ping", 200, { ok: true, probe: "edge-rtt" }), true);
  assert.equal(isHealthyProbeResponse("/api/v1/ping", 200, { ok: true }), false);
  assert.equal(isHealthyProbeResponse("/api/v1/health", 200, { ok: true, status: "ready" }), true);
  assert.equal(isHealthyProbeResponse("/api/v1/health", 200, { ok: false, status: "ready" }), false);
  assert.equal(isHealthyProbeResponse("/api/v1/health", 200, { ok: true, status: "temporarily_unavailable" }), false);
  assert.equal(isHealthyProbeResponse("/api/v1/health", 503, { ok: true, status: "ready" }), false);
});
