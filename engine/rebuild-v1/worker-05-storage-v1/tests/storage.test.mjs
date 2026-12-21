import test from "node:test";
import assert from "node:assert/strict";
import worker, { probeD1 } from "../src/index.ts";

test("storage Worker boots without attaching a database", async () => {
  const response = await worker.fetch(new Request("https://example.test/"), {});
  assert.equal(response.status, 200);
  assert.equal((await response.json()).worker, "zerynx-storage-v1");
});

test("missing D1 binding returns a controlled 503", async () => {
  const response = await probeD1(undefined);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).status, "temporarily_unavailable");
});

test("healthy D1 binding passes only when the required runtime schema exists", async () => {
  const db = { prepare(sql) {
    assert.match(sql, /sqlite_master/);
    return { first: async () => ({ present: 9 }) };
  } };
  const response = await probeD1(db);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.status, "ready");
  assert.equal(Number.isFinite(Date.parse(body.timestamp)), true);
});

test("broken D1 binding is converted to a controlled 503", async () => {
  const db = { prepare() { return { first: async () => { throw new Error("simulated D1 failure"); } }; } };
  const response = await probeD1(db);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).status, "temporarily_unavailable");
});
