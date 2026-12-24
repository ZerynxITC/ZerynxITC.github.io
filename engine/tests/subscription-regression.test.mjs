import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const worker = readFileSync(new URL("../src/app.ts", import.meta.url), "utf8");
const dashboard = readFileSync(new URL("../../subscription.html", import.meta.url), "utf8");
const configPage = readFileSync(new URL("../../config.html", import.meta.url), "utf8");

test("subscription status header is permitted by Worker CORS preflight", () => {
  assert.match(worker, /Access-Control-Allow-Headers[^\n]*X-Zerynx-Subscription-Mode/);
  assert.match(dashboard, /X-Zerynx-Subscription-Mode/);
  assert.ok(dashboard.includes("zerynx-coordinator-01.47-agent.workers.dev"));
  for (let i=1;i<=4;i++) assert.ok(dashboard.includes(`zerynx-gateway-0${i}.47-agent.workers.dev`));
  assert.doesNotMatch(dashboard, /zerynx-config-engine-v6\.victor-www\.workers\.dev/);
});

test("subscription dashboard publishes its active failover Gateway URL", () => {
  assert.match(dashboard, /const subscriptionBase=activeAPI\|\|API/);
  assert.ok(dashboard.includes('subscriptionBase+"/api/v1/subscriptions/"+encodeURIComponent(token)'));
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
  assert.ok(worker.includes("function getSubscriptionHost(env: Env, subscriptionId: string, requestUrl: string)"));
  assert.ok(worker.includes("const subscriptionBase=getSubscriptionHost(env,id,request.url)"));
  assert.ok(worker.includes('new URL("/api/v1/subscriptions/"+token,subscriptionBase).toString()'));
  assert.ok(worker.includes("SUBSCRIPTION_HOSTS_JSON"));
  assert.match(worker, /subscription_url:subscriptionUrl[\s\S]*subscription_feed_url:subscriptionUrl/);
  assert.ok(dashboard.includes('subscriptionBase+"/api/v1/subscriptions/"+encodeURIComponent(token)'));
});

test("new subscriptions issue sixteen standard VLESS and Trojan profiles across Worker and DNS pools", () => {
  assert.ok(worker.includes('protocols:["VLESS","Trojan"]'));
  assert.match(worker, /buildTransportConfigs/);
  assert.match(worker, /buildTrojanConfigs/);
  const start=worker.indexOf("async function createSubscription"),end=worker.indexOf("export function extractClientUuidFromStoredProfiles",start);
  assert.doesNotMatch(worker.slice(start,end),/shadowsocksPassword|buildShadowsocksConfigs/);
  assert.ok(worker.includes("selectProfileEndpoint"));
  assert.ok(worker.includes('generateEdgeTransportProfiles(clientUuid, hosts, serverCode.toLowerCase(), env.RADAR_DB, 0)'));
  assert.ok(worker.includes("const routeTargets = String"));
});

test("public config pages and Cloudflare provisioner use the clean live Worker identity", () => {
  const configPage = readFileSync(new URL("../../config.html", import.meta.url), "utf8");
  const provisioner = readFileSync(new URL("../scripts/provision-cloudflare.mjs", import.meta.url), "utf8");
  assert.ok(configPage.includes("zerynx-coordinator-01.47-agent.workers.dev"));
  for (let i=1;i<=4;i++) assert.ok(configPage.includes(`zerynx-gateway-0${i}.47-agent.workers.dev`));
  assert.ok(dashboard.includes("zerynx-coordinator-01.47-agent.workers.dev"));
  for (let i=1;i<=4;i++) assert.ok(dashboard.includes(`zerynx-gateway-0${i}.47-agent.workers.dev`));
  assert.match(provisioner, /__NODE_HOST_ALLOWLIST__.*zerynx-coordinator-01/, "the Coordinator stays in the internal node allowlist");
  const edgeHostList = provisioner.match(/\.replaceAll\("__EDGE_WORKER_HOSTS__", \[([^\]]+)\]/)?.[1] || "";
  assert.deepEqual([...edgeHostList.matchAll(/"(zerynx-[a-z0-9-]+)"/g)].map((match) => match[1]), [
    "zerynx-gateway-01",
    "zerynx-gateway-02",
    "zerynx-gateway-03",
    "zerynx-gateway-04"
  ], "the Edge route list must contain exactly the four replacement gateways and exclude the Core");
});


test("public issuance lock is acquired only after transport profiles are generated", () => {
  const createStart = worker.indexOf("async function createSubscription");
  const createEnd = worker.indexOf("export function extractClientUuidFromStoredProfiles", createStart);
  const create = worker.slice(createStart, createEnd);
  const generation = create.indexOf("baseConfigs = await generateEdgeTransportProfiles");
  const lock = create.indexOf("if(publicRequest){");
  assert.ok(generation >= 0 && lock > generation, "failed config generation must not leave a seven-day issuance lock");
  assert.match(create, /ZERYNX_CONFIG_GENERATION_FAILURE/);
  assert.match(create, /CONFIG_GENERATION_FAILED/);
  assert.match(create, /ZERYNX_ISSUANCE_LOCK_CLEANUP_FAILURE/);
});


test("config and subscription pages retry only idempotent reads across the gateway pool", () => {
  assert.match(configPage, /async function chooseWriteAPI\(\)/);
  assert.match(configPage, /const base=await chooseWriteAPI\(\);[\s\S]*?return fetch\(base\+path,options\)/);
  for (const page of [configPage, dashboard]) {
    assert.match(page, /safeToRetry=method==="GET"\|\|method==="HEAD"\|\|method==="OPTIONS"/);
    assert.match(page, /if\(safeToRetry&&\[502,503,504\]\.includes\(response\.status\)/);
    assert.match(page, /if\(!safeToRetry\)throw error/);
  }
});
