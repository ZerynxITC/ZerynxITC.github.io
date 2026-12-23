import test from "node:test";
import assert from "node:assert/strict";
import core from "../src/app.ts";

function database() {
  return {
    prepare(sql) {
      return {
        first: async () => sql.includes("sqlite_master") ? { present: 9 } : { ok: 1 }
      };
    }
  };
}

test("Core root and health aliases report actual D1 readiness and identity", async () => {
  const db = database();
  const env = { DB: db, RADAR_DB: db, TELEMETRY_DB: db, CORE_ID: "03" };
  for (const path of ["/", "/health", "/api/v1/health"]) {
    const response = await core.fetch(new Request("https://core.example" + path), env);
    assert.equal(response.status, 200, path);
    const body = await response.json();
    assert.equal(body.ok, true, path);
    assert.equal(body.role, "core", path);
    assert.equal(body.core_id, "03", path);
    assert.deepEqual(body.databases, { main: true, radar: true, telemetry: true });
  }
});

test("Core reaches the Shadowsocks handler for its generated two-segment route", async () => {
  const token = "0123456789abcdef0123456789abcdef";
  const response = await core.fetch(
    new Request("https://core.example/api/v1/shadowsocks/" + token + "/de-balanced"),
    {}
  );
  assert.equal(response.status, 503);
  assert.notEqual(await response.text(), JSON.stringify({ ok: false, error: "NOT_FOUND" }));
});
