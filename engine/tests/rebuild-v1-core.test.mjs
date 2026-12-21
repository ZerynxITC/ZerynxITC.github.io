import test from "node:test";
import assert from "node:assert/strict";
import worker from "../rebuild-v1/worker-01-core-v1/src/index.mjs";

test("core v1 root returns a ready response", async () => {
  const response = await worker.fetch(new Request("https://core-v1.example/"));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-zerynx-worker"), "zerynx-core-v1");
  assert.deepEqual(await response.json(), {
    ok: true,
    worker: "zerynx-core-v1",
    stage: "core",
    status: "ready"
  });
});

test("core v1 health reports runtime and routing only", async () => {
  const response = await worker.fetch(new Request("https://core-v1.example/health"));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.checks.runtime, "ok");
  assert.equal(body.checks.routing, "ok");
  assert.equal(body.checks.external_bindings, "not_attached");
});

test("unknown routes return a controlled 404", async () => {
  const response = await worker.fetch(new Request("https://core-v1.example/unknown"));
  const body = await response.json();
  assert.equal(response.status, 404);
  assert.equal(body.error, "NOT_FOUND");
});
