import test from "node:test";
import assert from "node:assert/strict";
import { dispatchCoreRequest } from "../src/core-entry.ts";

const request = new Request("https://core.example/api/v1/health");
const env = { CORE_ID: "07" };
const ctx = {};

test("Core entry converts module initialization failures into controlled 503 responses", async () => {
  const originalError = console.error;
  console.error = () => {};
  try {
    const response = await dispatchCoreRequest(request, env, ctx, async () => {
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
    const response = await dispatchCoreRequest(request, env, ctx, async () => ({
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
  const response = await dispatchCoreRequest(request, env, ctx, async () => ({
    default: {
      fetch: async () => Response.json({ ok: true, role: "core", core_id: "07" })
    }
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, role: "core", core_id: "07" });
});

test("Core health requests time out with a controlled 503 instead of hanging into a runtime exception", async () => {
  const request = new Request("https://core.example/api/v1/health");
  const response = await dispatchCoreRequest(request, env, ctx, async () => ({
    default: {
      fetch: async () => new Promise(() => {})
    }
  }), 10);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    ok: false,
    role: "core",
    core_id: "07",
    error: "CORE_HEALTH_TIMEOUT",
    timeout_ms: 10
  });
});

test("Core health requests time out while the application module is still loading", async () => {
  const request = new Request("https://core.example/health");
  const response = await dispatchCoreRequest(request, env, ctx, async () => new Promise(() => {}), 10);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    ok: false,
    role: "core",
    core_id: "07",
    error: "CORE_HEALTH_TIMEOUT",
    timeout_ms: 10
  });
});
