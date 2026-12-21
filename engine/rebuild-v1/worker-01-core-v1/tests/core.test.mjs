import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.mjs";

const env = {};
const ctx = { waitUntil() {}, passThroughOnException() {} };

test("GET / reports the isolated core Worker ready", async () => {
  const response = await worker.fetch(new Request("https://example.test/"), env, ctx);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-zerynx-worker"), "zerynx-core-v1");
  assert.deepEqual(await response.json(), {
    ok: true,
    worker: "zerynx-core-v1",
    stage: "core",
    status: "ready"
  });
});

test("GET /health reports runtime and routing checks", async () => {
  const response = await worker.fetch(new Request("https://example.test/health"), env, ctx);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.checks.runtime, "ok");
  assert.equal(body.checks.routing, "ok");
  assert.equal(body.checks.external_bindings, "not_attached");
});

test("unknown paths return a controlled JSON 404", async () => {
  const response = await worker.fetch(new Request("https://example.test/missing"), env, ctx);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), {
    ok: false,
    worker: "zerynx-core-v1",
    error: "NOT_FOUND",
    path: "/missing"
  });
});

test("non-GET root requests are not treated as readiness", async () => {
  const response = await worker.fetch(new Request("https://example.test/", { method: "POST" }), env, ctx);
  assert.equal(response.status, 404);
});
