import test from "node:test";
import assert from "node:assert/strict";
import { enforceRateLimit } from "../src/index.ts";

function mockDatabase() {
  let count = 0;
  const statements = [];
  return {
    statements,
    prepare(sql) {
      return {
        bind(...values) {
          statements.push({ sql, values });
          return {
            run: async () => ({ success: true }),
            first: async () => ({ request_count: ++count })
          };
        }
      };
    }
  };
}

test("rate limiter uses one atomic SQL upsert with RETURNING", async () => {
  const DB = mockDatabase();
  const result = await enforceRateLimit(new Request("https://example.test", { headers: { "CF-Connecting-IP": "203.0.113.8" } }), { DB }, "create", 3, 60);
  assert.equal(result, null);
  assert.match(DB.statements[1].sql, /ON CONFLICT\(bucket_key\) DO UPDATE/);
  assert.match(DB.statements[1].sql, /RETURNING request_count/);
});

test("rate limiter allows the configured count and then rejects", async () => {
  const DB = mockDatabase();
  const request = new Request("https://example.test", { headers: { "CF-Connecting-IP": "203.0.113.9" } });
  assert.equal(await enforceRateLimit(request, { DB }, "create", 2, 60), null);
  assert.equal(await enforceRateLimit(request, { DB }, "create", 2, 60), null);
  const blocked = await enforceRateLimit(request, { DB }, "create", 2, 60);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get("retry-after") !== null, true);
});

test("malformed D1 counters fail closed", async () => {
  const DB = { prepare() { return { bind() { return { run: async () => ({}), first: async () => ({ request_count: "NaN" }) }; } }; } };
  const response = await enforceRateLimit(new Request("https://example.test"), { DB }, "create", 2, 60);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "RATE_LIMIT_COUNTER_INVALID");
});

test("rate limiter fails closed without D1", async () => {
  const response = await enforceRateLimit(new Request("https://example.test"), {}, "create", 2, 60);
  assert.equal(response.status, 503);
});
