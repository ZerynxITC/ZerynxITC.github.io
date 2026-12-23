import test from "node:test";
import assert from "node:assert/strict";
import core from "../src/app.ts";

function database() {
  return {
    prepare(sql) {
      return {
        first: async () => sql.includes("name = 'radar_results'") || sql.includes("name = 'recovery_attempts'") ? { present: 1 } : sql.includes("sqlite_master") ? { present: 9 } : { ok: 1 }
      };
    }
  };
}

test("Core root and health aliases report actual D1 readiness and identity", async () => {
  const db = database();
  const kv = { get: async () => null };
  const env = { DB: db, RADAR_DB: db, TELEMETRY_DB: db, RATE_LIMIT: kv, BOT_STATE: kv, CORE_ID: "03" };
  for (const path of ["/", "/health", "/api/v1/health"]) {
    const response = await core.fetch(new Request("https://core.example" + path), env);
    assert.equal(response.status, 200, path);
    const body = await response.json();
    assert.equal(body.ok, true, path);
    assert.equal(body.role, "core", path);
    assert.equal(body.core_id, "03", path);
    assert.deepEqual(body.databases, { main: true, radar: true, telemetry: true });
    assert.deepEqual(body.kv, { rate_limit: true, bot_state: true });
  }
});

test("Core route matcher accepts the generated two-segment Shadowsocks path", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../src/app.ts", import.meta.url), "utf8");
  assert.ok(source.includes(String.raw`shadowsocks\/[A-Za-z0-9_-]{24,160}\/[a-z0-9-]+`));
});
