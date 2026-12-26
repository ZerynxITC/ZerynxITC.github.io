import test from "node:test";
import assert from "node:assert/strict";
import { dispatchCoreRequest } from "../src/core-runtime.ts";
import coreEntry from "../src/core-entry.ts";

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
  const response = await dispatchCoreRequest(runtimeRequest, { CORE_ID: "01" }, ctx);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    role: "core",
    core_id: "01",
    status: "ready",
    readiness_scope: "core_entrypoint_runtime"
  });
});

test("Core 01 exposes five independent read-only dependency probes", async () => {
  const names = ["main_d1", "radar_d1", "telemetry_d1", "rate_limit_kv", "bot_state_kv"];
  for (const name of names) {
    const response = await dispatchCoreRequest(
      new Request("https://core.example/__probe/" + name),
      healthyEnv,
      ctx
    );
    assert.equal(response.status, 200, name);
    const payload = await response.json();
    assert.equal(payload.ok, true, name);
    assert.equal(payload.probe, name);
    assert.equal(payload.diagnostic.ok, true);
  }
});

test("Core 01 isolated probe touches only the selected binding", async () => {
  let mainReads = 0;
  let radarReads = 0;
  let telemetryReads = 0;
  let rateReads = 0;
  let stateReads = 0;
  const env = {
    CORE_ID: "01",
    DB: { prepare() { mainReads++; return { first: async () => ({ present: 9 }) }; } },
    RADAR_DB: { prepare() { radarReads++; return { first: async () => ({ present: 1 }) }; } },
    TELEMETRY_DB: { prepare() { telemetryReads++; return { first: async () => ({ present: 1 }) }; } },
    RATE_LIMIT: { get: async () => { rateReads++; return null; } },
    BOT_STATE: { get: async () => { stateReads++; return null; } }
  };
  const response = await dispatchCoreRequest(
    new Request("https://core.example/__probe/bot_state_kv"),
    env,
    ctx
  );
  assert.equal(response.status, 200);
  assert.equal(mainReads, 0);
  assert.equal(radarReads, 0);
  assert.equal(telemetryReads, 0);
  assert.equal(rateReads, 0);
  assert.equal(stateReads, 1);
});

test("Core 01 isolated probe names are validated and unknown names return 404", async () => {
  const response = await dispatchCoreRequest(
    new Request("https://core.example/__probe/unknown"),
    healthyEnv,
    ctx
  );
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error, "UNKNOWN_CORE_HEALTH_PROBE");
});

test("Core 01 isolated probes report the exact missing or broken condition for every binding", async () => {
  const cases = [
    { name: "main_d1", patch: { DB: undefined }, reason: "binding_missing" },
    { name: "radar_d1", patch: { RADAR_DB: healthyDb(0) }, reason: "required_table_missing" },
    { name: "telemetry_d1", patch: { TELEMETRY_DB: undefined }, reason: "binding_missing" },
    { name: "rate_limit_kv", patch: { RATE_LIMIT: undefined }, reason: "binding_missing" },
    { name: "bot_state_kv", patch: { BOT_STATE: { get: async () => { throw new Error("simulated KV failure"); } } }, reason: "probe_exception" }
  ];
  const originalError = console.error;
  console.error = () => {};
  try {
    for (const item of cases) {
      const response = await dispatchCoreRequest(
        new Request("https://core.example/__probe/" + item.name),
        { ...healthyEnv, ...item.patch },
        ctx
      );
      assert.equal(response.status, 503, item.name);
      const payload = await response.json();
      assert.equal(payload.probe, item.name);
      assert.equal(payload.diagnostic.ok, false);
      assert.equal(payload.diagnostic.reason, item.reason, item.name);
    }
  } finally {
    console.error = originalError;
  }
});

test("Core 01 configuration diagnostics validate every runtime variable and binding without exposing secrets", async () => {
  const response = await dispatchCoreRequest(
    new Request("https://core.example/__config"),
    {
      ...healthyEnv,
      APP_ENV: "production",
      ALLOWED_ORIGINS: "https://zerynxitc.github.io",
      NODE_HOST_ALLOWLIST: "zerynx-coordinator-01.47-agent.workers.dev,zerynx-gateway-01.47-agent.workers.dev,zerynx-gateway-02.47-agent.workers.dev,zerynx-gateway-03.47-agent.workers.dev,zerynx-gateway-04.47-agent.workers.dev",
      WORKER_BASE_URL: "https://zerynx-coordinator-01.47-agent.workers.dev",
      EDGE_WORKER_HOSTS: "zerynx-gateway-01.47-agent.workers.dev,zerynx-gateway-02.47-agent.workers.dev,zerynx-gateway-03.47-agent.workers.dev,zerynx-gateway-04.47-agent.workers.dev",
      MAX_REQUEST_BODY_BYTES: "16384",
      RADAR_MAX_NODES: "4",
      RADAR_TIMEOUT_MS: "1200",
      CONFIG_TESTING_REQUIRED: "true",
      TESTER_TOKEN: "x".repeat(64),
      INTERNAL_TOKENS_JSON: JSON.stringify({ admin: "a".repeat(64), usage: "u".repeat(64) }),
      TESTER_01: { fetch: async () => Response.json({ ok: true }) },
      TESTER_02: { fetch: async () => Response.json({ ok: true }) },
      TESTER_03: { fetch: async () => Response.json({ ok: true }) }
    },
    ctx
  );
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.core_id, "01");
  assert.equal(Object.values(payload.vars).every(Boolean), true);
  assert.equal(Object.values(payload.secrets).every(Boolean), true);
  assert.equal(Object.values(payload.bindings).every(Boolean), true);
  assert.equal(JSON.stringify(payload).includes("x".repeat(64)), false);
});

test("Core 01 configuration diagnostics identify incorrect shared allowlist and missing service bindings", async () => {
  const response = await dispatchCoreRequest(
    new Request("https://core.example/__config"),
    {
      ...healthyEnv,
      APP_ENV: "production",
      ALLOWED_ORIGINS: "https://zerynxitc.github.io",
      NODE_HOST_ALLOWLIST: "zerynx-gateway-01.47-agent.workers.dev",
      WORKER_BASE_URL: "https://zerynx-coordinator-01.47-agent.workers.dev",
      EDGE_WORKER_HOSTS: "zerynx-gateway-01.47-agent.workers.dev,zerynx-gateway-02.47-agent.workers.dev,zerynx-gateway-03.47-agent.workers.dev,zerynx-gateway-04.47-agent.workers.dev",
      MAX_REQUEST_BODY_BYTES: "16384",
      RADAR_MAX_NODES: "4",
      RADAR_TIMEOUT_MS: "1200",
      CONFIG_TESTING_REQUIRED: "true",
      TESTER_TOKEN: "x".repeat(64),
      INTERNAL_TOKENS_JSON: JSON.stringify({ admin: "a".repeat(64), usage: "u".repeat(64) }),
      TESTER_01: { fetch: async () => Response.json({ ok: true }) },
      TESTER_02: undefined,
      TESTER_03: { fetch: async () => Response.json({ ok: true }) }
    },
    ctx
  );
  assert.equal(response.status, 503);
  const payload = await response.json();
  assert.equal(payload.vars.node_host_allowlist, false);
  assert.equal(payload.bindings.TESTER_02, false);
});

test("Core 01 health succeeds when all three D1 and both KV bindings are healthy", async () => {
  const response = await dispatchCoreRequest(healthRequest, healthyEnv, ctx);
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

test("Core dispatcher accepts a statically linked app module object without a loader closure", async () => {
  const request = new Request("https://core.example/app");
  const response = await dispatchCoreRequest(request, { CORE_ID: "01" }, ctx, {
    default: { fetch: async () => Response.json({ ok: true, source: "static-module" }) }
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, source: "static-module" });
});

test("Core entry reports a missing statically linked app module as a controlled 503", async () => {
  const originalError = console.error;
  console.error = () => {};
  try {
    const response = await dispatchCoreRequest(appRequest, { CORE_ID: "01" }, ctx);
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
    const response = await dispatchCoreRequest(appRequest, { CORE_ID: "01" }, ctx, {
      default: { fetch: async () => { throw new Error("simulated handler failure"); } }
    });
    assert.equal(response.status, 503);
    const payload = await response.json();
    assert.equal(payload.error, "CORE_RUNTIME_UNAVAILABLE");
    assert.equal(payload.core_id, "01");
  } finally {
    console.error = originalError;
  }
});

test("Core entry forwards successful application responses without modifying them", async () => {
  const response = await dispatchCoreRequest(appRequest, { CORE_ID: "01" }, ctx, {
    default: { fetch: async () => Response.json({ ok: true, role: "core", core_id: "01" }) }
  });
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

test("deployed Core entrypoint runtime route is minimal and responds without importing the app", async () => {
  const response = await coreEntry.fetch(runtimeRequest, { CORE_ID: "01" }, ctx);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    role: "core",
    core_id: "01",
    status: "ready",
    readiness_scope: "core_entrypoint_runtime"
  });
});

test("unexpected Core entrypoint errors are contained as 503 instead of uncaught 1101", async () => {
  const response = await coreEntry.fetch({ url: "not-a-valid-url", method: "GET" }, { CORE_ID: "01" }, ctx);
  assert.equal(response.status, 503);
  const payload = await response.json();
  assert.equal(payload.error, "CORE_ENTRYPOINT_FAILURE");
  assert.equal(payload.core_id, "01");
});
