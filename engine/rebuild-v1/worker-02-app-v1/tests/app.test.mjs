import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.ts";

const ctx = { waitUntil() {}, passThroughOnException() {} };

test("app root does not claim readiness when storage bindings are missing", async () => {
  const response = await worker.fetch(new Request("https://example.test/"), {}, ctx);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    ok: false,
    status: "temporarily_unavailable",
    databases: { main: false, radar: false, telemetry: false },
    kv: { rate_limit: false, bot_state: false },
    role: "core",
    core_id: null
  });
});

test("app bootstrap returns a controlled 503 when D1 is absent", async () => {
  const response = await worker.fetch(new Request("https://example.test/api/v1/health"), {}, ctx);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    ok: false,
    status: "temporarily_unavailable",
    databases: { main: false, radar: false, telemetry: false },
    kv: { rate_limit: false, bot_state: false },
    role: "core",
    core_id: null
  });
});

test("app bootstrap rejects an unapproved CORS origin", async () => {
  const response = await worker.fetch(new Request("https://example.test/private", {
    method: "OPTIONS",
    headers: { Origin: "https://attacker.invalid" }
  }), {}, ctx);
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { ok: false, error: "ORIGIN_NOT_ALLOWED" });
});

test("app bootstrap returns controlled 404 for unknown routes", async () => {
  const response = await worker.fetch(new Request("https://example.test/not-a-route"), {}, ctx);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { ok: false, error: "NOT_FOUND" });
});
