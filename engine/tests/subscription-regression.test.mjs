import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const worker = readFileSync(new URL("../src/app.ts", import.meta.url), "utf8");
const dashboard = readFileSync(new URL("../../subscription.html", import.meta.url), "utf8");

test("subscription status header is permitted by Worker CORS preflight", () => {
  assert.match(worker, /Access-Control-Allow-Headers[^\n]*X-Zerynx-Subscription-Mode/);
  assert.match(dashboard, /X-Zerynx-Subscription-Mode/);
  assert.match(dashboard, /zerynx-engine-prod\.victor-www\.workers\.dev/);
  assert.doesNotMatch(dashboard, /zerynx-config-engine-v6\.victor-www\.workers\.dev/);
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
  assert.match(worker, /return pool/);
  assert.match(worker, /if \(!radarReady \|\| !env\.DB\) return fallbackPool\(\)/);
  assert.doesNotMatch(worker, /selectProfileEndpoint\(hostTargets/);
});


test("new subscriptions expose one canonical URL for dashboard navigation and client feed", () => {
  assert.match(worker, /const subscriptionUrl\s*=\s*new URL\("\/api\/v1\/subscriptions\/"\s*\+\s*token,\s*request\.url\)\.toString\(\)/);
  assert.match(worker, /subscription_url:subscriptionUrl[\s\S]*subscription_feed_url:subscriptionUrl/);
  assert.match(dashboard, /API\+"\/api\/v1\/subscriptions\/"\+encodeURIComponent\(token\)/);
});

test("new subscriptions generate 16 multi-protocol profiles across Worker and DNS pools", () => {
  assert.match(worker, /import \{ TRANSPORT_PROFILES \} from "\.\/transport-profiles"|const \{ TRANSPORT_PROFILES \} = await import\("\.\/transport-profiles"\)/);
  assert.match(worker, /import \{ resolveWorkerIPv4s \} from "\.\/dns-resolver"|const \{ resolveWorkerIPv4s \} = await import\("\.\/dns-resolver"\)/);
  assert.match(worker, /protocols:\["VLESS","Trojan"\]/);
  assert.match(worker, /buildTransportConfigs\(clientUuid, endpoint\.host, \[profile\], 443, route, index, endpoint\.address\)/);
  assert.match(worker, /buildTrojanConfigs\(clientUuid, endpoint\.host, \[profile\], 443, route, index \+ 4, endpoint\.address\)/);
  assert.match(worker, /selectProfileEndpoint\(targets, index \+ TRANSPORT_PROFILES\.length, 1\)/);
  assert.match(worker, /const routeTargets = String\(route \|\| ""\)\.toLowerCase\(\) === "de" \? hosts\.slice\(0, 1\) : hosts\.slice\(0, 4\)/);
});

test("public config pages and Cloudflare provisioner use the clean live Worker identity", () => {
  const configPage = readFileSync(new URL("../../config.html", import.meta.url), "utf8");
  const provisioner = readFileSync(new URL("../scripts/provision-cloudflare.mjs", import.meta.url), "utf8");
  assert.match(configPage, /zerynx-engine-prod\.victor-www\.workers\.dev/);
  assert.match(dashboard, /zerynx-engine-prod\.victor-www\.workers\.dev/);
  assert.match(provisioner, /__NODE_HOST_ALLOWLIST__.*zerynx-engine-prod/);
  assert.match(provisioner, /__EDGE_WORKER_HOSTS__.*zerynx-engine-prod/);
});
