import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { extractClientUuidFromStoredProfiles, getServerPlanLimits, getServerPlanQuotas, resolveVipTypeFromDigest } from "../src/plan-helpers.ts";

test("server account capacities match the published plans", () => {
  assert.deepEqual(getServerPlanLimits(), [
    { server_code: "DE", capacity: Number.MAX_SAFE_INTEGER },
    { server_code: "GB", capacity: Number.MAX_SAFE_INTEGER },
    { server_code: "US", capacity: Number.MAX_SAFE_INTEGER },
    { server_code: "TR", capacity: Number.MAX_SAFE_INTEGER }
  ]);
});

test("VIP digest mapping distinguishes unlimited and expiry-only codes", () => {
  assert.equal(resolveVipTypeFromDigest("a1a90343c964f4c58555d5ea78cf5e863d27e989646af0ce5b797904a2c2e8f9"), "unlimited");
  assert.equal(resolveVipTypeFromDigest("1f6a138f8629fe94feff829a4f3037c850b0260b2dbc13262816bf37926caf9e"), "expiry_only");
  assert.equal(resolveVipTypeFromDigest("invalid"), null);
});


test("write API selection checks one capacity endpoint at a time and stops on first healthy route", async () => {
  const html = await readFile(new URL("../../config.html", import.meta.url), "utf8");
  const start = html.indexOf("async function chooseWriteAPI()");
  const end = html.indexOf("async function apiFetch", start);
  const selector = html.slice(start, end);
  assert.match(selector, /for\s*\(const base of API_POOL\)/);
  assert.doesNotMatch(selector, /Promise\.all/);
  assert.match(selector, /return base/);
});

test("fast edge ping is independent of D1 health and has explicit CORS", async () => {
  const source = await readFile(new URL("../src/app.ts", import.meta.url), "utf8");
  assert.match(source, /normalizedPath === "\/api\/v1\/ping"/);
  assert.match(source, /probe: "edge-rtt"/);
  assert.match(source, /RADAR_CACHE_MS = 30_000/);
  assert.match(source, /local-edge-fast-path/);
});

test("config page displays live cards and per-server account progress", async () => {
  const html = await readFile(new URL("../../config.html", import.meta.url), "utf8");
  for (const text of ["مسیر آلمان", "مسیر انگلیس", "مسیر آمریکا", "مسیر ترکیه", "flag:\x22🇩🇪\x22", "flag:\x22🇬🇧\x22", "flag:\x22🇺🇸\x22", "flag:\x22🇹🇷\x22", "موقعیت جغرافیایی ثابت IP خروجی را تضمین نمی‌کند", "LIVE", "account-track", "radarStatus", "/api/v1/ping"]) {
    assert.ok(html.includes(text), "missing Config Center UI feature: " + text);
  }
  assert.match(html, /capacity\.toLocaleString/);
  assert.match(html, /gateway_degraded/);
  assert.match(html, /LIVE · DEGRADED/);
  assert.match(html, /measureEdgePing/);
});


test("Config Center radar reports median edge RTT and jitter from three independent samples", async () => {
  const html = await readFile(new URL("../../config.html", import.meta.url), "utf8");
  assert.match(html, /Promise\.all\(\[0,1,2\]\.map/);
  assert.match(html, /median:samples\[1\]/);
  assert.match(html, /jitter:samples\[2\]-samples\[0\]/);
  assert.match(html, /میانه ۳ تست/);
  assert.match(html, /نوسان/);
  assert.match(html, /پینگ مستقل خروجی هر مسیر/);
  assert.match(html, /scheduleRadarRefresh\(20000\)/);
});


test("route quotas match the requested 100 / 50 / 10 / 20 GB plans", () => {
  assert.deepEqual(getServerPlanQuotas(), [
    { server_code: "DE", quota_gb: 100 },
    { server_code: "GB", quota_gb: 50 },
    { server_code: "US", quota_gb: 10 },
    { server_code: "TR", quota_gb: 20 }
  ]);
});

test("legacy subscription credentials are recovered from either VLESS or Trojan rows", () => {
  const uuid = "123e4567-e89b-42d3-a456-426614174000";
  assert.equal(extractClientUuidFromStoredProfiles([{ protocol: "vless-ws-tls", config_uri: "vless://" + uuid + "@old.example.workers.dev:443?security=tls" }]), uuid);
  assert.equal(extractClientUuidFromStoredProfiles([{ protocol: "trojan-ws-tls", config_uri: "trojan://" + uuid + "@old.example.workers.dev:443?security=tls" }]), uuid);
  assert.equal(extractClientUuidFromStoredProfiles([{ protocol: "vless-ws-tls", config_uri: "not-a-uri" }]), "");
  assert.equal(extractClientUuidFromStoredProfiles([{ protocol: "vless-ws-tls", config_uri: "not-a-uri" }, { protocol: "trojan-ws-tls", config_uri: "trojan://" + uuid + "@old.example.workers.dev:443?security=tls" }]), uuid);
});


test("Config Center keeps the 100 GB Route 01 plan and does not advertise 500 GB", async () => {
  const html = await readFile(new URL("../../config.html", import.meta.url), "utf8");
  const source = await readFile(new URL("../src/app.ts", import.meta.url), "utf8");
  assert.match(html, /quota_gb:100/);
  assert.doesNotMatch(html, /value="500"|quota_gb:500/);
  assert.match(source, /DE:\{name:"Route 01",quota:100\*1024\*\*3,quotaGb:100\}/);
  assert.doesNotMatch(source, /quota_gb: 500|500\\*1024\\*\\*3|quota:5\\*1024\\*\\*3|quota:30\\*1024\\*\\*3|quota:15\\*1024\\*\\*3/);
});


test("subscription response uses one canonical URL for browser dashboard and client feed", async () => {
  const source = await readFile(new URL("../src/app.ts", import.meta.url), "utf8");
  assert.match(source, /X-Zerynx-Subscription-Mode/);
  assert.match(source, /Sec-Fetch-Dest/);
  assert.match(source, /return subscriptionFeed\(request, env, match\[1\]\)/);
  assert.match(source, /subscription_url:subscriptionUrl/);
  assert.match(source, /subscription_feed_url:subscriptionUrl/);
  assert.match(source, /const subscriptionUrl\s*=\s*new URL\("\/api\/v1\/subscriptions\/"\s*\+\s*token/);
  assert.match(source, /dashboard_url:dashboardUrl/);
});


test("each server plan advertises twenty-four VLESS, Trojan and Shadowsocks profiles", async () => {
  const source = await readFile(new URL("../src/app.ts", import.meta.url), "utf8");
  assert.equal((source.match(/profile_count: 24/g) || []).length, 4);
  assert.ok(source.includes('protocol: "VLESS + Trojan + Shadowsocks"'));
  assert.match(source, /buildTransportConfigs/);
  assert.match(source, /buildTrojanConfigs/);
  const start = source.indexOf("async function createSubscription");
  const end = source.indexOf("export function extractClientUuidFromStoredProfiles", start);
  const issuance = source.slice(start, end);
  assert.ok(issuance.includes("generateEdgeTransportProfiles(clientUuid, hosts, serverCode.toLowerCase(), env.RADAR_DB, 0, token)"));
  assert.ok(source.includes('protocols:["VLESS","Trojan","Shadowsocks"]'));
});


test("Config Center exposes four routes and the 24-profile three-protocol pool", async () => {
  const html = await readFile(new URL("../../config.html", import.meta.url), "utf8");
  const source = await readFile(new URL("../src/app.ts", import.meta.url), "utf8");
  assert.match(html, /مسیر آلمان/);
  assert.match(html, /24 PROFILES/);
  assert.ok(source.includes('protocol: "VLESS + Trojan + Shadowsocks"'));
  assert.equal((source.match(/profile_count: 24/g) || []).length, 4);
});


test("logical route cards require their own fresh node health while retaining independent route codes", async () => {
  const source = await readFile(new URL("../src/app.ts", import.meta.url), "utf8");
  assert.match(source, /const node = nodes\.get\(p\.server_code\)/);
  assert.match(source, /node\?\.status === "online"/);
  assert.match(source, /Date\.now\(\) - checkedAt <= 120_000/);
  assert.doesNotMatch(source, /const sharedEngineOnline/);
  assert.match(source, /const availability=online&&capacityAvailable\?"available"/);
});

test("public IP-wide DELETE ALL is disabled until ownership can be authenticated", async () => {
  const html = await readFile(new URL("../../config.html", import.meta.url), "utf8");
  const source = await readFile(new URL("../src/app.ts", import.meta.url), "utf8");
  assert.doesNotMatch(html, /deleteAllBtn|\/api\/v1\/vip\/delete-all/);
  assert.doesNotMatch(source, /deleteAllForIp|\/api\/v1\/vip\/delete-all/);
  assert.match(source, /vip-validate", 5, 600/);
});
