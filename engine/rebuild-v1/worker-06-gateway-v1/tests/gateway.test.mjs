import test from "node:test";
import assert from "node:assert/strict";
import gateway from "../src/index.ts";

test("gateway without a service binding returns controlled 503", async () => {
  const response = await gateway.fetch(new Request("https://example.test/"), {});
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {ok:false,role:"gateway",configured_cores:0,healthy_cores:0,total_cores:4,degraded:false,status:"upstream_unavailable"});
});

test("gateway forwards requests through its service binding", async () => {
  let received;
  const env = { CORE_01: { fetch: async request => {
    if (new URL(request.url).pathname === "/health") return Response.json({ ok: true, role: "core", core_id: "01" });
    received = request;
    return new Response("core-ok", { status: 200 });
  } } };
  const request = new Request("https://example.test/api/v1/health");
  const response = await gateway.fetch(request, env);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "core-ok");
  assert.equal(received.url, request.url);
});

test("gateway catches service binding exceptions and returns 502", async () => {
  const env = { CORE_01: { fetch: async request => {
    if(new URL(request.url).pathname==="/health")return Response.json({ok:true,role:"core",core_id:"01"});
    throw new Error("simulated binding failure");
  } } };
  const response = await gateway.fetch(new Request("https://example.test/api/v1/configs/create",{method:"POST"}), env);
  assert.equal(response.status, 502);
});
