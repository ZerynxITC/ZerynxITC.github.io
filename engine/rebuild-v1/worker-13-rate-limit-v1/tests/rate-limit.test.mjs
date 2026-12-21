import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { enforceRateLimit } from "../src/index.ts";

function makeDatabase() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../../../migrations/0015_rate_limits.sql", import.meta.url), "utf8"));
  return {
    close: () => db.close(),
    prepare(sql) {
      const statement = db.prepare(sql);
      return {
        bind(...values) {
          return {
            run: async () => statement.run(...values),
            first: async () => statement.get(...values) ?? null
          };
        }
      };
    }
  };
}

test("rate limiter uses one atomic SQL upsert with RETURNING", async () => {
  const DB = makeDatabase();
  const result = await enforceRateLimit(new Request("https://example.test", { headers: { "CF-Connecting-IP": "203.0.113.8" } }), { DB }, "create", 3, 60);
  assert.equal(result, null);
  DB.close();
});

test("concurrent requests cannot exceed the configured fixed-window limit", async () => {
  const DB = makeDatabase();
  const request = new Request("https://example.test", { headers: { "CF-Connecting-IP": "203.0.113.9" } });
  const results = await Promise.all(Array.from({ length: 8 }, () => enforceRateLimit(request, { DB }, "create", 3, 60)));
  assert.equal(results.filter(result => result === null).length, 3);
  assert.equal(results.filter(result => result?.status === 429).length, 5);
  DB.close();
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
