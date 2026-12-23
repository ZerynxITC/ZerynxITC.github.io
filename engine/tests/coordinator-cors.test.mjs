import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../cluster/coordinator-worker.ts";

test("coordinator health endpoint allows the official site origin", async () => {
  const response = await worker.fetch(new Request("https://coordinator.example/api/v1/health", {
    headers: { Origin: "https://zerynxitc.github.io" }
  }), {});
  assert.equal(response.headers.get("access-control-allow-origin"), "https://zerynxitc.github.io");
  assert.equal(response.headers.get("vary"), "Origin");
});

test("coordinator health endpoint does not allow an untrusted origin", async () => {
  const response = await worker.fetch(new Request("https://coordinator.example/api/v1/health", {
    headers: { Origin: "https://example.invalid" }
  }), {});
  assert.equal(response.headers.get("access-control-allow-origin"), null);
});

test("coordinator handles the official site's CORS preflight", async () => {
  const response = await worker.fetch(new Request("https://coordinator.example/api/v1/configs/create", {
    method: "OPTIONS",
    headers: {
      Origin: "https://zerynxitc.github.io",
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "content-type"
    }
  }), {});
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("access-control-allow-origin"), "https://zerynxitc.github.io");
});
