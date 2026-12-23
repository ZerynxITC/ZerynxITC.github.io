import test from "node:test";
import assert from "node:assert/strict";
import { probeKV } from "../src/kv-health.ts";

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
