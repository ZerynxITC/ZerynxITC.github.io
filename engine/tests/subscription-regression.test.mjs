import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const worker = readFileSync(new URL("../src/app.ts", import.meta.url), "utf8");
const dashboard = readFileSync(new URL("../../subscription.html", import.meta.url), "utf8");

test("subscription status header is permitted by Worker CORS preflight", () => {
  assert.match(worker, /Access-Control-Allow-Headers[^\n]*X-Zerynx-Subscription-Mode/);
  assert.match(dashboard, /X-Zerynx-Subscription-Mode/);
});

test("subscription dashboard always publishes the canonical single subscription URL", () => {
  assert.match(dashboard, /\$\("feed"\)\.textContent\s*=\s*API\s*\+\s*"\/api\/v1\/subscriptions\/"\s*\+\s*encodeURIComponent\(token\)\s*;/);
  assert.doesNotMatch(dashboard, /unified\?"":"\/feed"/);
});

test("edge host selection waits for fresh health and chooses one lowest-latency route", () => {
  assert.match(worker, /async function getEdgeWorkerHosts[\s\S]*?await ensureRadarFresh\(env\)/);
  assert.match(worker, /const EDGE_NODE_INDEX[^\n]*TR: 3/);
  assert.match(worker, /const checkedAt = Date\.parse\(String\(row\?\.last_check_at/);
  assert.match(worker, /Date\.now\(\) - checkedAt <= 120_000/);
  assert.match(worker, /candidates\.sort\(\(a, b\) => a\.latency - b\.latency/);
  assert.match(worker, /return \[candidates\[0\]\.host\]/);
  assert.match(worker, /if \(!radarReady \|\| !env\.DB\) return hosts\.includes\(requestHost\)/);
  assert.doesNotMatch(worker, /selectProfileEndpoint\(hostTargets/);
});
