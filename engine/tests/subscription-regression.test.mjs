import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const worker = readFileSync(new URL("../src/app.ts", import.meta.url), "utf8");
const dashboard = readFileSync(new URL("../../subscription.html", import.meta.url), "utf8");

test("subscription status header is permitted by Worker CORS preflight", () => {
  assert.match(worker, /Access-Control-Allow-Headers[^\n]*X-Zerynx-Subscription-Mode/);
  assert.match(dashboard, /X-Zerynx-Subscription-Mode/);
  assert.match(dashboard, /zerynx-config-engine-v8\\.hithit-hess\\.workers\\.dev/);
  assert.doesNotMatch(dashboard, /zerynx-config-engine-v6\\.hithit-hess\\.workers\\.dev/);
});

test("subscription dashboard always publishes the canonical single subscription URL", () => {
  assert.match(dashboard, /\$\("feed"\)\.textContent\s*=\s*API\s*\+\s*"\/api\/v1\/subscriptions\/"\s*\+\s*encodeURIComponent\(token\)\s*;/);
  assert.doesNotMatch(dashboard, /unified\?"":"\/feed"/);
});

test("edge host selection waits for fresh health and prefers the selected country gateway", () => {
  assert.match(worker, /async function getEdgeWorkerHosts[\s\S]*?await ensureRadarFresh\(env\)/);
  assert.match(worker, /const EDGE_NODE_INDEX[^\n]*TR: 3/);
  assert.match(worker, /const checkedAt = Date\.parse\(String\(row\?\.last_check_at/);
  assert.match(worker, /Date\.now\(\) - checkedAt <= 120_000/);
  assert.match(worker, /candidates\.sort\(\(a, b\) => a\.latency - b\.latency/);
  assert.match(worker, /const preferredHost = preferredIndex === undefined \? "" : configured\[preferredIndex\] \|\| ""/);
  assert.match(worker, /return \[selected\.host\]/);
  assert.match(worker, /if \(!radarReady \|\| !env\.DB\) return hosts\.includes\(requestHost\)/);
  assert.doesNotMatch(worker, /selectProfileEndpoint\(hostTargets/);
});


test("new subscriptions expose one canonical URL for dashboard navigation and client feed", () => {
  assert.match(worker, /const subscriptionUrl\s*=\s*new URL\("\/api\/v1\/subscriptions\/"\s*\+\s*token,\s*request\.url\)\.toString\(\)/);
  assert.match(worker, /subscription_url:subscriptionUrl[\s\S]*subscription_feed_url:subscriptionUrl/);
  assert.match(dashboard, /API\+"\/api\/v1\/subscriptions\/"\+encodeURIComponent\(token\)/);
});

test("new subscriptions generate all eight tuning profiles", () => {
  assert.match(worker, /const \{ TRANSPORT_PROFILES \} = await import\("\.\/transport-profiles"\)/);
  assert.match(worker, /buildTransportConfigs\(clientUuid, hosts\[0\], TRANSPORT_PROFILES, 443, route\)/);
});
