import test from "node:test";
import assert from "node:assert/strict";
import { dispatchCoreRequest } from "../src/core-entry.ts";

const healthRequest = new Request("https://core.example/api/v1/health");
const runtimeRequest = new Request("https://core.example/__runtime");
const appRequest = new Request("https://core.example/api/v1/configs/create", { method: "POST" });
const healthyDb = (present = 9) => ({
  prepare: () => ({ first: async () => ({ present }) })
});
const healthyEnv = {
  CORE_ID: "01",
  DB: healthyDb(9),
  RADAR_DB: healthyDb(1),
  TELEMETRY_DB: healthyDb(1),
  RATE_LIMIT: { get: async () => null },
  BOT_STATE: { get: async () => null }
};
const ctx = {};

test("Core 01 runtime-only route succeeds without touching D1, KV or app imports", async () => {
  const response = await dispatchCoreRequest(runtimeRequest, { CORE_ID: "01" }, ctx, async () => {
    throw new Error("runtime route must not load app");
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    role: "core",
    core_id: "01",
    status: "ready",
    readiness_scope: "core_entrypoint_runtime"
  });
});

test("Core 01 health succeeds when all three D1 and both KV bindings are healthy", async () => {
  const response = await dispatchCoreRequest(healthRequest, healthyEnv, ctx, async () => {
    throw new Error("health must not load app module");
  });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.role, "core");
  assert.equal(payload.core_id, "01");
  assert.deepEqual(payload.databases, { main: true, radar: true, telemetry: true });
  assert.deepEqual(payload.kv, { rate_limit: true, bot_state: true });
  assert.deepEqual(Object.keys(payload.diagnostics), [
    "main_d1", "radar_d1", "telemetry_d1", "rate_limit_kv", "bot_state_kv"
  ]);
});

test("Core 01 reports a missing main D1 binding without skipping the other four probes", async () => {
  const response = await dispatchCoreRequest(healthRequest, { ...healthyEnv, DB: undefined }, ctx);
  assert.equal(response.status, 503);
  const payload = await response.json();
  assert.equal(payload.ok, false);
  assert.equal(payload.databases.main, false);
  assert.equal(payload.diagnostics.main_d1.reason, "binding_missing");
  assert.equal(payload.databases.radar, true);
  assert.equal(payload.databases.telemetry, true);
  assert.deepEqual(payload.kv, { rate_limit: true, bot_state: true });
});

test("Core 01 contains a thrown D1 query error and reports its exact probe", async () => {
  const failingDb = { prepare() { throw new TypeError("simulated D1 prepare failure"); } };
  const originalError = console.error;
  console.error = () => {};
  try {
    const response = await dispatchCoreRequest(healthRequest, { ...healthyEnv, DB: failingDb }, ctx);
    assert.equal(response.status, 503);
    const payload = await response.json();
    assert.equal(payload.diagnostics.main_d1.ok, false);
    assert.equal(payload.diagnostics.main_d1.reason, "probe_exception");
    assert.equal(payload.diagnostics.main_d1.error_name, "TypeError");
    assert.equal(payload.databases.radar, true);
    assert.equal(payload.databases.telemetry, true);
  } finally {
    console.error = originalError;
  }
});

test("Core 01 isolates a failing KV namespace from the other D1 and KV checks", async () => {
  const originalError = console.error;
  console.error = () => {};
  try {
    const response = await dispatchCoreRequest(healthRequest, {
      ...healthyEnv,
      RATE_LIMIT: { get: async () => { throw new Error("simulated KV read failure"); } }
    }, ctx);
    assert.equal(response.status, 503);
    const payload = await response.json();
    assert.equal(payload.kv.rate_limit, false);
    assert.equal(payload.diagnostics.rate_limit_kv.reason, "probe_exception");
    assert.equal(payload.diagnostics.rate_limit_kv.error_name, "Error");
    assert.equal(payload.kv.bot_state, true);
    assert.equal(payload.databases.main, true);
  } finally {
    console.error = originalError;
  }
});

test("Core entry converts application module initialization failures into controlled 503 responses", async () => {
  const originalError = console.error;
  console.error = () => {};
  try {
    const response = await dispatchCoreRequest(appRequest, { CORE_ID: "01" }, ctx, async () => {
      throw new Error("simulated module initialization failure");
    });
    assert.equal(response.status, 503);
    const payload = await response.json();
    assert.equal(payload.error, "CORE_RUNTIME_UNAVAILABLE");
    assert.equal(payload.core_id, "01");
  } finally {
    console.error = originalError;
  }
});

test("Core entry converts application handler failures into controlled 503 responses", async () => {
  const originalError = console.error;
  console.error = () => {};
  try {
    const response = await dispatchCoreRequest(appRequest, { CORE_ID: "01" }, ctx, async () => ({
      default: { fetch: async () => { throw new Error("simulated handler failure"); } }
    }));
    assert.equal(response.status, 503);
    const payload = await response.json();
    assert.equal(payload.error, "CORE_RUNTIME_UNAVAILABLE");
    assert.equal(payload.core_id, "01");
  } finally {
    console.error = originalError;
  }
});

test("Core entry forwards successful application responses without modifying them", async () => {
  const response = await dispatchCoreRequest(appRequest, { CORE_ID: "01" }, ctx, async () => ({
    default: { fetch: async () => Response.json({ ok: true, role: "core", core_id: "01" }) }
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, role: "core", core_id: "01" });
});

test("Core health accepts root and health aliases with trailing slashes", async () => {
  for (const path of ["/", "/health/", "/api/v1/health/"]) {
    const response = await dispatchCoreRequest(new Request("https://core.example" + path), healthyEnv, ctx);
    assert.equal(response.status, 200, path);
    assert.equal((await response.json()).core_id, "01");
  }
});
