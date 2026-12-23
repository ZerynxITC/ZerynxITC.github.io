import test from "node:test";
import assert from "node:assert/strict";
import worker from "../recovery/worker.ts";

const token = "recovery-test-token-with-more-than-32-chars";
const auth = { authorization: "Bearer " + token };

async function invoke(role, path, payload, extra = {}) {
  const request = new Request("https://recovery.example" + path, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify(payload ?? {})
  });
  return worker.fetch(request, {
    RECOVERY_ROLE: role,
    RECOVERY_TOKEN: token,
    ...extra
  });
}

test("each recovery Worker exposes a role-aware liveness endpoint without secrets", async () => {
  for (const role of ["watchdog", "diagnostician", "repair", "deployment", "validator"]) {
    const response = await worker.fetch(
      new Request("https://recovery.example/health"),
      { RECOVERY_ROLE: role, WORKER_NAME: "zerynx-recovery-" + role }
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.role, role);
    assert.equal(body.ok, true);
    assert.equal(JSON.stringify(body).includes(token), false);
  }
});

test("watchdog refuses scans without authentication and without an allowlisted target", async () => {
  const unauth = await worker.fetch(
    new Request("https://recovery.example/internal/scan", { method: "POST" }),
    { RECOVERY_ROLE: "watchdog", RECOVERY_TOKEN: token }
  );
  assert.equal(unauth.status, 401);
  const empty = await invoke("watchdog", "/internal/scan", {}, { TARGET_WORKERS_JSON: "[]" });
  assert.equal(empty.status, 503);
});

test("repair worker is fail-closed unless auto-repair is explicitly enabled", async () => {
  const response = await invoke("repair", "/internal/repair", {
    incident: { worker: "zerynx-core-01" },
    evidence: { failure: "runtime_1101" }
  }, { AUTO_REPAIR_ENABLED: "false" });
  assert.equal(response.status, 423);
  const body = await response.json();
  assert.equal(body.error, "AUTO_REPAIR_DISABLED");
});

test("deployment worker rejects unapproved workers and missing GitHub credentials", async () => {
  const response = await invoke("deployment", "/internal/dispatch", {
    worker: "zerynx-engine-prod-v2",
    version_id: "12345678-1234-4234-9234-123456789012",
    incident_id: "incident-123456"
  });
  assert.equal(response.status, 400);
});

test("validator rejects targets that are not explicitly allowlisted", async () => {
  const response = await invoke("validator", "/internal/verify", {
    worker: "zerynx-core-01"
  }, { TARGET_WORKERS_JSON: "[]" });
  assert.equal(response.status, 400);
});

test("target allowlist accepts only known Worker names and HTTPS workers.dev origins", async () => {
  const { parseTargets } = await import("../recovery/worker.ts");
  assert.deepEqual(parseTargets(JSON.stringify([
    {name:"zerynx-core-01",url:"https://zerynx-core-01.example.workers.dev"},
    {name:"zerynx-core-99",url:"https://zerynx-core-99.example.workers.dev"},
    {name:"zerynx-core-02",url:"http://zerynx-core-02.example.workers.dev"},
    {name:"zerynx-core-03",url:"https://example.com"}
  ])), [{name:"zerynx-core-01",url:"https://zerynx-core-01.example.workers.dev"}]);
});

test("deployment worker fails closed when Cloudflare credentials are absent", async () => {
  const response = await invoke("deployment", "/internal/dispatch", {
    worker: "zerynx-core-01",
    version_id: "12345678-1234-4234-9234-123456789012",
    incident_id: "incident-123456"
  });
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.error, "CLOUDFLARE_DEPLOYMENT_CREDENTIALS_NOT_CONFIGURED");
});

test("repair records an atomic D1 budget attempt before dispatching the pinned version", async () => {
  let deleteRan = false, inserted = false, storedIncident = false, dispatched = false;
  const DB = {
    prepare(sql) {
      return {
        bind(...values) {
          if (sql.startsWith("DELETE")) return { run: async () => { deleteRan = true; return {}; } };
          return { first: async () => { inserted = true; assert.match(sql, /RETURNING id/); assert.equal(values[1], "zerynx-core-01"); return { id: values[0] }; } };
        }
      };
    }
  };
  const RECOVERY_STATE = { get: async () => null, put: async (key) => { if (key.includes(":incident:")) storedIncident = true; } };
  const DEPLOYMENT = { fetch: async (request) => {
    dispatched = true;
    const body = await request.json();
    assert.equal(body.worker, "zerynx-core-01");
    assert.equal(body.version_id, "12345678-1234-4234-9234-123456789012");
    return Response.json({ ok: true, dispatched: true }, { status: 200 });
  }};
  const response = await invoke("repair", "/internal/repair", {
    incident: { id: "incident-123456", worker: "zerynx-core-01" },
    evidence: { failure: "runtime_1101" }
  }, {
    AUTO_REPAIR_ENABLED: "true",
    DB,
    RECOVERY_STATE,
    DEPLOYMENT,
    KNOWN_GOOD_VERSIONS_JSON: JSON.stringify({ "zerynx-core-01": "12345678-1234-4234-9234-123456789012" })
  });
  assert.equal(response.status, 200);
  assert.equal(deleteRan, true);
  assert.equal(inserted, true);
  assert.equal(storedIncident, true);
  assert.equal(dispatched, true);
});

test("deployment applies only the pinned 100-percent version and validates after the Cloudflare API succeeds", async () => {
  const originalFetch = globalThis.fetch;
  let capturedUrl = "";
  let capturedBody = null;
  let validated = false;
  globalThis.fetch = async (input, init) => {
    if (init?.method === "GET") return Response.json({ success: true, result: { bindings: ["DB","RADAR_DB","TELEMETRY_DB","RATE_LIMIT","BOT_STATE","TESTER_01","TESTER_02","TESTER_03"].map(name => ({ name })) } });
    capturedUrl = String(input);
    capturedBody = JSON.parse(String(init?.body || "{}"));
    return Response.json({ success: true, result: { id: "12345678-1234-4234-9234-123456789012" } });
  };
  try {
    const VALIDATOR = { fetch: async (request) => {
      validated = true;
      const body = await request.json();
      assert.equal(body.worker, "zerynx-core-01");
      return Response.json({ ok: true, worker: body.worker });
    }};
    const account = "a".repeat(32);
    const response = await invoke("deployment", "/internal/dispatch", {
      worker: "zerynx-core-01",
      version_id: "12345678-1234-4234-9234-123456789012",
      incident_id: "incident-123456"
    }, {
      CLOUDFLARE_API_TOKEN: "cloudflare-api-token-with-more-than-32-chars",
      CLOUDFLARE_ACCOUNT_ID: account,
      VALIDATOR
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.stage, "rollback_verified");
    assert.equal(capturedUrl, "https://api.cloudflare.com/client/v4/accounts/" + account + "/workers/scripts/zerynx-core-01/deployments");
    assert.deepEqual(capturedBody.versions, [{ version_id: "12345678-1234-4234-9234-123456789012", percentage: 100 }]);
    assert.equal("force" in capturedBody, false);
    assert.equal(validated, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("deployment stops safely when Cloudflare rejects an incompatible known-good version", async () => {
  const originalFetch = globalThis.fetch;
  let validated = false;
  globalThis.fetch = async (_input, init) => init?.method === "GET"
    ? Response.json({ success: true, result: { bindings: ["DB","RADAR_DB","TELEMETRY_DB","RATE_LIMIT","BOT_STATE","TESTER_01","TESTER_02","TESTER_03"].map(name => ({ name })) } })
    : Response.json({ success: false, errors: [{ code: 1000, message: "Version incompatible" }] }, { status: 400 });
  try {
    const VALIDATOR = { fetch: async () => { validated = true; return Response.json({ ok: true }); } };
    const response = await invoke("deployment", "/internal/dispatch", {
      worker: "zerynx-core-01",
      version_id: "12345678-1234-4234-9234-123456789012",
      incident_id: "incident-123456"
    }, {
      CLOUDFLARE_API_TOKEN: "cloudflare-api-token-with-more-than-32-chars",
      CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
      VALIDATOR
    });
    assert.equal(response.status, 502);
    const body = await response.json();
    assert.equal(body.error, "CLOUDFLARE_ROLLBACK_REJECTED");
    assert.equal(validated, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("recovery requires the full binding set before a known-good rollback",async()=>{
 const {getRequiredBindingNames,findMissingBindings}=await import("../recovery/worker.ts");
 const core=getRequiredBindingNames("zerynx-core-01");
 assert.ok(core.includes("DB")&&core.includes("RADAR_DB")&&core.includes("TELEMETRY_DB"));
 assert.ok(core.includes("TESTER_01")&&core.includes("BOT_STATE"));
 const missing=findMissingBindings(core,[{name:"DB"},{name:"RADAR_DB"},{name:"TELEMETRY_DB"},{name:"RATE_LIMIT"},{name:"BOT_STATE"}]);
 assert.deepEqual(missing,["TESTER_01","TESTER_02","TESTER_03"]);
 assert.deepEqual(getRequiredBindingNames("zerynx-recovery-repair"),["DB","RECOVERY_STATE","DEPLOYMENT"]);
});


test("watchdog health probing accepts dedicated Workers whose root route is 404", async () => {
  const { probeTarget } = await import("../recovery/worker.ts");
  const originalFetch = globalThis.fetch;
  const replies = [
    new Response("Not Found", { status: 404 }),
    new Response("Not Found", { status: 404 }),
    Response.json({ ok: true, role: "radar" })
  ];
  globalThis.fetch = async () => replies.shift();
  try {
    const result = await probeTarget({ name: "zerynx-radar-pool-01", url: "https://zerynx-radar-pool-01.example.workers.dev" });
    assert.equal(result.failure, "healthy");
    assert.equal(result.status, 200);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("watchdog still detects a Cloudflare 1101 response at the root route", async () => {
  const { probeTarget } = await import("../recovery/worker.ts");
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("Error 1101: Worker threw exception", { status: 500 });
  try {
    const result = await probeTarget({ name: "zerynx-radar-pool-01", url: "https://zerynx-radar-pool-01.example.workers.dev" });
    assert.equal(result.failure, "runtime_1101");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("target allowlist rejects a valid workers.dev URL belonging to a different Worker", async () => {
  const { parseTargets } = await import("../recovery/worker.ts");
  assert.deepEqual(parseTargets(JSON.stringify([
    { name: "zerynx-core-01", url: "https://zerynx-core-02.example.workers.dev" },
    { name: "zerynx-core-02", url: "https://zerynx-core-02.example.workers.dev" }
  ])), [
    { name: "zerynx-core-02", url: "https://zerynx-core-02.example.workers.dev" }
  ]);
});

test("Core probes bypass shell-only root and require real app ping plus D1 health", async () => {
  const { probeTarget } = await import("../recovery/worker.ts");
  const originalFetch = globalThis.fetch;
  const paths = [];
  globalThis.fetch = async (input) => {
    const path = new URL(String(input)).pathname;
    paths.push(path);
    if (path === "/api/v1/ping") return Response.json({ ok: true, probe: "edge-rtt" });
    if (path === "/api/v1/health") return Response.json({ ok: true, status: "ready" });
    throw new Error("UNEXPECTED_PROBE_PATH:" + path);
  };
  try {
    const result = await probeTarget({
      name: "zerynx-core-01",
      url: "https://zerynx-core-01.example.workers.dev"
    });
    assert.equal(result.failure, "healthy");
    assert.deepEqual(paths, ["/api/v1/ping", "/api/v1/health"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Core probe catches 1101 on the application ping even when shell liveness is separate", async () => {
  const { probeTarget } = await import("../recovery/worker.ts");
  const originalFetch = globalThis.fetch;
  const paths = [];
  globalThis.fetch = async (input) => {
    paths.push(new URL(String(input)).pathname);
    return new Response("Error code: 1101 - Worker threw exception", { status: 500 });
  };
  try {
    const result = await probeTarget({
      name: "zerynx-core-01",
      url: "https://zerynx-core-01.example.workers.dev"
    });
    assert.equal(result.failure, "runtime_1101");
    assert.deepEqual(paths, ["/api/v1/ping"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("one failed incident store or diagnostician service does not abort the watchdog batch", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.hostname.startsWith("zerynx-core-01.")) {
      return new Response("Error code: 1101 - Worker threw exception", { status: 500 });
    }
    if (url.pathname === "/api/v1/ping") return Response.json({ ok: true, probe: "edge-rtt" });
    if (url.pathname === "/api/v1/health") return Response.json({ ok: true, status: "ready" });
    throw new Error("UNEXPECTED_FETCH:" + url.href);
  };
  try {
    const response = await invoke("watchdog", "/internal/scan", { offset: 0 }, {
      TARGET_WORKERS_JSON: JSON.stringify([
        { name: "zerynx-core-01", url: "https://zerynx-core-01.example.workers.dev" },
        { name: "zerynx-core-02", url: "https://zerynx-core-02.example.workers.dev" }
      ]),
      RECOVERY_STATE: { put: async () => { throw new Error("KV_TEMPORARILY_UNAVAILABLE"); } },
      DIAGNOSTIC: { fetch: async () => { throw new Error("DIAGNOSTIC_SERVICE_UNAVAILABLE"); } }
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.checked, 2);
    assert.equal(body.incidents.length, 1);
    assert.equal(body.incidents[0].worker, "zerynx-core-01");
    assert.match(body.incidents[0].state_store_error, /KV_TEMPORARILY_UNAVAILABLE/);
    assert.equal(body.incidents[0].diagnosis_status, 502);
    assert.equal("diagnosis_error" in body.incidents[0], false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("diagnostician reports storage failure without crashing and does not mislabel bindings as checked", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const path = new URL(String(input)).pathname;
    if (path === "/api/v1/ping") return Response.json({ ok: true, probe: "edge-rtt" });
    if (path === "/api/v1/health") return Response.json({ ok: true, status: "ready" });
    throw new Error("UNEXPECTED_PROBE_PATH:" + path);
  };
  try {
    const response = await invoke("diagnostician", "/internal/diagnose", {
      worker: "zerynx-core-01", id: "incident-123456"
    }, {
      TARGET_WORKERS_JSON: JSON.stringify([
        { name: "zerynx-core-01", url: "https://zerynx-core-01.example.workers.dev" }
      ]),
      RECOVERY_STATE: { put: async () => { throw new Error("KV_READ_ONLY"); } }
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.failure, "healthy");
    assert.equal(body.checks.runtime_probe, "passed");
    assert.equal(body.checks.binding_configuration, "not_inspected");
    assert.equal(body.checks.database_queries, "not_independently_probed");
    assert.match(body.state_store_error, /KV_READ_ONLY/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("repair fails closed when incident state cannot be persisted", async () => {
  let dispatched = false;
  const DB = {
    prepare(sql) {
      return {
        bind(...values) {
          if (sql.startsWith("DELETE")) return { run: async () => ({}) };
          return { first: async () => ({ id: values[0] }) };
        }
      };
    }
  };
  const response = await invoke("repair", "/internal/repair", {
    incident: { id: "incident-123456", worker: "zerynx-core-01" },
    evidence: { failure: "runtime_1101" }
  }, {
    AUTO_REPAIR_ENABLED: "true",
    DB,
    RECOVERY_STATE: { put: async () => { throw new Error("KV_WRITE_DENIED"); } },
    DEPLOYMENT: { fetch: async () => { dispatched = true; return Response.json({ ok: true }); } },
    KNOWN_GOOD_VERSIONS_JSON: JSON.stringify({
      "zerynx-core-01": "12345678-1234-4234-9234-123456789012"
    })
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "RECOVERY_STATE_WRITE_FAILED");
  assert.equal(dispatched, false);
});


test("recovery endpoints reject a broken request stream without throwing a Worker exception", async () => {
  const stream = new ReadableStream({
    start(controller) {
      controller.error(new Error("SIMULATED_CLIENT_STREAM_ABORT"));
    }
  });
  const request = new Request("https://recovery.example/internal/scan", {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: stream,
    duplex: "half"
  });
  const response = await worker.fetch(request, {
    RECOVERY_ROLE: "watchdog",
    RECOVERY_TOKEN: token,
    TARGET_WORKERS_JSON: "[]"
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "INVALID_OR_OVERSIZED_JSON");
});
