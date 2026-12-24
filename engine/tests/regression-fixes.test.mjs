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

test("shared Gateway nodes require the Gateway health contract, not a proxied Core ping", async () => {
  const app = await read("src/app.ts");
  assert.match(app, /const healthPath = String\(node\.region \|\| ""\) === "shared-cloudflare-edge"\s*\?\s*"\/health"/);
  assert.match(app, /payload\?\.role === "gateway"/);
  assert.match(app, /payload\?\.healthy_cores/);
  assert.match(app, /GATEWAY_DEGRADED_/);
});

test("config cards normalize logical route codes and display neutral route markers", async () => {
  const page = await read("../config.html");
  assert.match(page, /String\(p\.server_code\|\|""\)\.trim\(\)\.toUpperCase\(\)/);
  for (const marker of ['flag:"DE"', 'flag:"UK"', 'flag:"US"', 'flag:"TR"']) assert.ok(page.includes(marker));
  for (const countryFlag of ["🇩🇪", "🇬🇧", "🇺🇸", "🇹🇷"]) assert.ok(!page.includes(countryFlag));
});

test("subscription page keeps the hero description full-width and refreshes live session count", async () => {
  const page = await read("../subscription.html");
  assert.match(page, /\.hero>p\{grid-column:1\/-1;width:100%/);
  assert.match(page, /setInterval\(\(\)=>\{if\(!document\.hidden&&token\)load\(\);\},15000\)/);
});

test("active-session accounting is connected to protocol handshakes and heartbeat cleanup", async () => {
  const tunnel = await read("src/vless-handler.ts");
  const app = await read("src/app.ts");
  assert.match(tunnel, /INSERT INTO active_sessions/);
  assert.match(tunnel, /UPDATE active_sessions SET last_seen_at/);
  assert.match(tunnel, /DELETE FROM active_sessions WHERE id = \?/);
  assert.match(app, /COUNT\(\*\) AS active_connections FROM active_sessions/);
});

test("unauthenticated IP-wide deletion is disabled while VIP validation is rate-limited", async () => {
  const page = await read("../config.html");
  const app = await read("src/app.ts");
  assert.match(page, /\/api\/v1\/vip\/validate/);
  assert.doesNotMatch(page, /deleteAllBtn|\/api\/v1\/vip\/delete-all/);
  assert.doesNotMatch(app, /deleteAllForIp|\/api\/v1\/vip\/delete-all/);
  assert.match(app, /vip-validate", 5, 600/);
});

test("bootstrap workflow targets the selected account and never deletes production workers before deploy", async () => {
  const workflow = await read("../.github/workflows/deploy-engine.yml");
  assert.match(workflow, /vars\.CF_ACCOUNT_ID/);
  assert.match(workflow, /vars\.WORKERS_SUBDOMAIN/);
  assert.doesNotMatch(workflow, /CF_ACCOUNT_ID_INPUT: "07488aeef4bcd5b5eba2cbaf754dbde6"/);
  assert.doesNotMatch(workflow, /Delete stale v8 Worker before clean recreation/);
  assert.match(workflow, /wrangler deploy --config wrangler\.toml/);
});
