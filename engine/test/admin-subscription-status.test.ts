import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/app.ts";

test("admin subscription status mutation requires an admin token", async () => {
  const response = await worker.fetch(
    new Request("https://engine.example.test/api/v1/admin/subscriptions/abcdefghijklmnop/status", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "suspended" })
    }),
    {},
    {} as ExecutionContext
  );
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { ok: false, error: "UNAUTHORIZED" });
});

test("admin subscription status mutation rejects unknown status values", async () => {
  const response = await worker.fetch(
    new Request("https://engine.example.test/api/v1/admin/subscriptions/abcdefghijklmnop/status", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + "x".repeat(40) },
      body: JSON.stringify({ status: "deleted" })
    }),
    { INTERNAL_TOKENS_JSON: JSON.stringify({ admin: "x".repeat(40) }) } as never,
    {} as ExecutionContext
  );
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { ok: false, error: "INVALID_SUBSCRIPTION_STATUS" });
});
