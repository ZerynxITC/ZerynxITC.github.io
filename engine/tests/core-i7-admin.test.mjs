import test from "node:test";
import assert from "node:assert/strict";
import app from "../src/app.ts";

const token="test-admin-token-with-at-least-32-characters";

test("CORE i7 admin manifest is protected by the existing admin token", async () => {
  const response=await app.fetch(new Request("https://engine.example/api/v1/admin/core-i7"),{});
  assert.equal(response.status,401);
});

test("CORE i7 admin manifest reports all 27 logical Workers and seven cores", async () => {
  const env={INTERNAL_TOKENS_JSON:JSON.stringify({admin:token})};
  const response=await app.fetch(new Request("https://engine.example/api/v1/admin/core-i7",{
    headers:{Authorization:"Bearer "+token}
  }),env);
  assert.equal(response.status,200);
  const body=await response.json();
  assert.equal(body.ok,true);
  assert.equal(body.worker_count,27);
  assert.equal(body.main_worker_count,22);
  assert.equal(body.recovery_worker_count,5);
  assert.equal(body.logical_core_count,7);
  assert.equal(body.cores.length,7);
  assert.equal(body.cores[0].ipRadars.length,5);
  assert.equal(body.cores[0].dnsRadars.length,5);
  assert.equal(body.production_mutation,false);
});
