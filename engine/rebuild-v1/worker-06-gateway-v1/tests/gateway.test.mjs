import test from "node:test";
import assert from "node:assert/strict";
import gateway from "../src/index.ts";

test("gateway without a service binding returns controlled 503", async () => {
  const response = await gateway.fetch(new Request("https://example.test/"), {});
  assert.equal(response.status, 503);
  assert.equal(await response.text(), "Gateway temporarily unavailable");
});

test("gateway forwards requests through its service binding", async () => {
  let received;
  const env = { CORE: { fetch: async request => { received = request; return new Response("core-ok", { status: 200 }); } } };
  const request = new Request("https://example.test/api/v1/health");
  const response = await gateway.fetch(request, env);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "core-ok");
  assert.equal(received, request);
});

test("gateway catches service binding exceptions and returns 502", async () => {
  const env = { CORE: { fetch: async () => { throw new Error("simulated binding failure"); } } };
  const response = await gateway.fetch(new Request("https://example.test/"), env);
  assert.equal(response.status, 502);
});
