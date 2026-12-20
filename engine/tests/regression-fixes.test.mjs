import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const read = (path) => readFile(new URL(path, root), "utf8");

test("capacity advertises each route only when that route's own node is healthy", async () => {
  const app = await read("src/app.ts");
  assert.match(app, /const node = nodes\.get\(p\.server_code\)/);
  assert.match(app, /node\?\.status === "online"/);
  assert.doesNotMatch(app, /const sharedEngineOnline/);
});

test("config cards normalize route codes before selecting country flags", async () => {
  const page = await read("../config.html");
  assert.match(page, /String\(p\.server_code\|\|""\)\.trim\(\)\.toUpperCase\(\)/);
  for (const flag of ["🇩🇪", "🇬🇧", "🇺🇸", "🇹🇷"]) assert.ok(page.includes(flag));
});

test("subscription page keeps the hero description full-width and refreshes live session count", async () => {
  const page = await read("../subscription.html");
  assert.match(page, /\.hero>p\{grid-column:1\/-1;width:100%/);
  assert.match(page, /setInterval\(\(\)=>\{if\(!document\.hidden&&token\)load\(\);\},15000\)/);
});

test("active-session accounting is connected to protocol handshakes and heartbeat cleanup", async () => {
  const tunnel = await read("src/vless.ts");
  const app = await read("src/app.ts");
  assert.match(tunnel, /INSERT INTO active_sessions/);
  assert.match(tunnel, /UPDATE active_sessions SET last_seen_at/);
  assert.match(tunnel, /DELETE FROM active_sessions WHERE id = \?/);
  assert.match(app, /COUNT\(\*\) AS active_connections FROM active_sessions/);
});

test("DELETE ALL front-end and API routes stay connected", async () => {
  const page = await read("../config.html");
  const app = await read("src/app.ts");
  assert.match(page, /\/api\/v1\/vip\/validate/);
  assert.match(page, /\/api\/v1\/vip\/delete-all/);
  assert.match(app, /path === "\/api\/v1\/vip\/delete-all"/);
  assert.match(app, /code\.toUpperCase\(\)!=="DELETE ALL"/);
});

test("bootstrap workflow targets the selected account and never deletes production workers before deploy", async () => {
  const workflow = await read("../.github/workflows/deploy-engine.yml");
  assert.match(workflow, /vars\.CF_ACCOUNT_ID/);
  assert.match(workflow, /vars\.WORKERS_SUBDOMAIN/);
  assert.doesNotMatch(workflow, /CF_ACCOUNT_ID_INPUT: "07488aeef4bcd5b5eba2cbaf754dbde6"/);
  assert.doesNotMatch(workflow, /Delete stale v8 Worker before clean recreation/);
  assert.match(workflow, /wrangler deploy --config wrangler\.toml/);
});


test("JSON request parsing enforces the byte limit while streaming chunked bodies", async () => {
  const { readJson } = await import("../src/app.ts");
  const valid = new Request("https://zerynx.test/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ok: true }),
  });
  assert.deepEqual(await readJson(valid, { MAX_REQUEST_BODY_BYTES: "2048" }), { ok: true });

  const oversized = new Request("https://zerynx.test/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ payload: "x".repeat(4096) }),
  });
  assert.equal(await readJson(oversized, { MAX_REQUEST_BODY_BYTES: "2048" }), null);
});

test("admin dashboard has a mounted same-origin route in the production handler", async () => {
  const app = await read("src/app.ts");
  assert.match(app, /path === "\/admin" && request\.method === "GET"/);
  assert.match(app, /await import\("\.\/admin-dashboard"\)/);
});


test("DELETE ALL clears the exact public-issuance rate-limit window", async () => {
  const app = await read("src/app.ts");
  assert.match(app, /const PUBLIC_CONFIG_RATE_WINDOW_SECONDS = 600/);
  assert.match(app, /"public-config-create", 5, PUBLIC_CONFIG_RATE_WINDOW_SECONDS/);
  assert.match(app, /Date\.now\(\)\/\(PUBLIC_CONFIG_RATE_WINDOW_SECONDS\*1000\)/);
  assert.doesNotMatch(app, /Date\.now\(\)\/\(604800\*1000\)/);
});


test("production deployments are not cancelled by a newer push mid-release", async () => {
  const workflow = await read("../../.github/workflows/deploy-engine.yml");
  assert.match(workflow, /concurrency:[\s\S]*?cancel-in-progress: false/);
});
