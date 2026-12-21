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
