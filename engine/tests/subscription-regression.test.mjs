import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const worker = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
const dashboard = readFileSync(new URL("../../subscription.html", import.meta.url), "utf8");

test("subscription status header is permitted by Worker CORS preflight", () => {
  assert.match(worker, /Access-Control-Allow-Headers[^\n]*X-Zerynx-Subscription-Mode/);
  assert.match(dashboard, /X-Zerynx-Subscription-Mode/);
});

test("subscription dashboard always publishes the canonical single subscription URL", () => {
  assert.match(dashboard, /\$\("feed"\)\.textContent\s*=\s*API\s*\+\s*"\/api\/v1\/subscriptions\/"\s*\+\s*encodeURIComponent\(token\)\s*;/);
  assert.doesNotMatch(dashboard, /unified\?"":"\/feed"/);
});

test("edge host selection waits for a fresh radar health result", () => {
  assert.match(worker, /async function getEdgeWorkerHosts[\s\S]*?await ensureRadarFresh\(env\)/);
  assert.match(worker, /const EDGE_NODE_INDEX[^\n]*TR: 3/);
  assert.match(worker, /await ensureRadarFresh\(env\);[\s\S]*?const routeFresh=/);
  assert.doesNotMatch(worker, /edgeHosts\[routeIndex\] \|\| edgeHosts\[0\]/);
  assert.match(worker, /probeNodes\(env\)[\s\S]*?\.then\(\(\) => \{ radarFreshUntil = Date\.now\(\) \+ RADAR_CACHE_MS; \}\)/);
  assert.match(worker, /if \(!radarReady\) return hosts\.includes\(requestHost\) \? \[requestHost\] : \[\];/);
});
