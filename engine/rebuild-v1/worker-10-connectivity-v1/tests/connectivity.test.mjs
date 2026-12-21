import test from "node:test";
import assert from "node:assert/strict";
import { probeCriticalServices } from "../src/index.ts";

test("connectivity probe reports all configured services when TCP opens", async () => {
  let calls = 0, closed = 0;
  const result = await probeCriticalServices(() => {
    calls++;
    return { opened: Promise.resolve(), close() { closed++; } };
  }, 1000);
  assert.equal(result.total, 6);
  assert.equal(result.reachable, 6);
  assert.equal(calls, 6);
  assert.equal(closed, 6);
});

test("connectivity probe reports failures without throwing the whole batch", async () => {
  const result = await probeCriticalServices(() => {
    throw new Error("simulated network failure");
  }, 1000);
  assert.equal(result.total, 6);
  assert.equal(result.reachable, 0);
  assert.equal(result.results.every(x => x.error === "TCP_CONNECT_FAILED"), true);
});
