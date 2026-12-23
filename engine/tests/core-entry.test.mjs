import test from "node:test";
import assert from "node:assert/strict";
import { dispatchCoreRequest } from "../src/core-entry.ts";

const request = new Request("https://core.example/api/v1/health");
const appRequest = new Request("https://core.example/api/v1/configs/create", { method: "POST" });
const healthyDb = (tableCount = 9) => ({ prepare: () => ({ first: async () => ({ present: tableCount }) }) });
const healthyEnv = {
  CORE_ID: "07", DB: healthyDb(9), RADAR_DB: healthyDb(1), TELEMETRY_DB: healthyDb(1),
  RATE_LIMIT: { get: async () => null }, BOT_STATE: { get: async () => null }
};
const env = { CORE_ID: "07" };
const ctx = {};

test("Core entry converts module initialization failures into controlled 503 responses", async () => {
  const originalError = console.error;
  console.error = () => {};
  try {
    const response = await dispatchCoreRequest(appRequest, env, ctx, async () => {
      throw new Error("simulated module initialization failure");
    });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      ok: false,
      role: "core",
      core_id: "07",
      error: "CORE_RUNTIME_UNAVAILABLE"
    });
  } finally {
    console.error = originalError;
  }
});

test("Core entry converts uncaught application handler failures into controlled 503 responses", async () => {
  const originalError = console.error;
  console.error = () => {};
  try {
    const response = await dispatchCoreRequest(appRequest, env, ctx, async () => ({
      default: {
        fetch: async () => { throw new Error("simulated handler failure"); }
      }
    }));
    assert.equal(response.status, 503);
    const payload = await response.json();
    assert.equal(payload.error, "CORE_RUNTIME_UNAVAILABLE");
    assert.equal(payload.core_id, "07");
  } finally {
    console.error = originalError;
  }
});

test("Core entry forwards successful application responses without modifying them", async () => {
  const response = await dispatchCoreRequest(appRequest, env, ctx, async () => ({
    default: {
      fetch: async () => Response.json({ ok: true, role: "core", core_id: "07" })
    }
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, role: "core", core_id: "07" });
});

test("Core health is served directly without loading the application bundle", async () => {
  const response = await dispatchCoreRequest(request, healthyEnv, ctx, async () => {
    throw new Error("health must not load app module");
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true, role: "core", core_id: "07", status: "ready",
    databases: { main: true, radar: true, telemetry: true },
    kv: { rate_limit: true, bot_state: true }
  });
});

test("Core health reports missing D1 readiness as 503", async () => {
  const response = await dispatchCoreRequest(request, { ...healthyEnv, DB: undefined }, ctx);
  assert.equal(response.status, 503);
  const payload = await response.json();
  assert.equal(payload.ok, false);
  assert.equal(payload.databases.main, false);
});
