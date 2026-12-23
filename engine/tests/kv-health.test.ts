import test from "node:test";
import assert from "node:assert/strict";
import { probeKV, probeKVBindings } from "../src/kv-health.ts";

test("KV health probe reports a missing binding as unavailable", async () => {
  assert.equal(await probeKV(undefined), false);
});

test("KV health probe treats a missing sentinel key as a healthy read", async () => {
  let requested = "";
  const binding = {
    async get(key: string) {
      requested = key;
      return null;
    }
  };
  assert.equal(await probeKV(binding), true);
  assert.equal(requested, "__zerynx_health_probe__");
});

test("KV health probe contains namespace read failures", async () => {
  const binding = { async get() { throw new Error("KV_UNAVAILABLE"); } };
  assert.equal(await probeKV(binding), false);
});

test("paired KV health checks cache successful reads for a short window", async () => {
  let rateReads = 0;
  let stateReads = 0;
  const rateLimit = { async get() { rateReads++; return null; } };
  const botState = { async get() { stateReads++; return null; } };
  const first = await probeKVBindings(rateLimit, botState);
  const second = await probeKVBindings(rateLimit, botState);
  assert.deepEqual(first, { rate_limit: true, bot_state: true });
  assert.deepEqual(second, first);
  assert.equal(rateReads, 1);
  assert.equal(stateReads, 1);
});

test("paired KV health checks expose a missing namespace", async () => {
  const rateLimit = { async get() { return null; } };
  const result = await probeKVBindings(rateLimit, undefined);
  assert.deepEqual(result, { rate_limit: true, bot_state: false });
});
