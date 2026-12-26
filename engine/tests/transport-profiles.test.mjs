import test from "node:test";
import assert from "node:assert/strict";
import { TRANSPORT_PROFILES, getTransportProfile, getPrimaryTransportProfile } from "../src/transport-profiles.ts";
import { buildTransportConfigs, buildTrojanConfigs, buildShadowsocksConfigs } from "../src/config-generator.ts";

test("generator exposes eight named transport profiles", () => {
  assert.equal(TRANSPORT_PROFILES.length, 8);
  assert.equal(new Set(TRANSPORT_PROFILES.map((profile) => profile.id)).size, 8);
});

test("each transport profile has bounded and valid timeout and buffer settings", () => {
  for (const profile of TRANSPORT_PROFILES) {
    assert.ok(profile.handshakeTimeoutMs >= 3000 && profile.handshakeTimeoutMs <= 30000);
    assert.ok(profile.connectTimeoutMs >= 2500 && profile.connectTimeoutMs <= 15000);
    assert.ok(profile.clientBufferHighWaterBytes >= 65536 && profile.clientBufferHighWaterBytes <= 2097152);
    assert.ok(profile.maxFrameBytes >= 65536 && profile.maxFrameBytes <= 4194304);
  }
});

test("old numeric subscription links remain backward compatible", () => {
  assert.equal(getTransportProfile("1").id, "balanced");
  assert.equal(getTransportProfile("3").id, "stable");
  assert.equal(getTransportProfile("8").id, "fallback");
});

test("unknown profile safely falls back to balanced", () => {
  assert.equal(getTransportProfile("unknown-profile").id, "balanced");
  assert.equal(getTransportProfile(null).id, "balanced");
});


test("distributed 24 Trojan, VLESS and Shadowsocks profiles keep unique sequential names and paths", () => {
  const uuid = "123e4567-e89b-42d3-a456-426614174000";
  const hosts = [
    "zerynx-config-engine-v8.hithit-hess.workers.dev",
    "zerynx-config-edge-2.hithit-hess.workers.dev",
    "zerynx-config-edge-3.hithit-hess.workers.dev",
    "zerynx-config-edge-4.hithit-hess.workers.dev"
  ];
  const trojan = TRANSPORT_PROFILES.map((profile, index) => buildTrojanConfigs(uuid, hosts[(index + 1) % hosts.length], [profile], 443, "de", index)[0]);
  const vless = TRANSPORT_PROFILES.map((profile, index) => buildTransportConfigs(uuid, hosts[index % hosts.length], [profile], 443, "de", index + 8)[0]);
  const password = "subscription-token-with-32-characters";
  const shadowsocks = TRANSPORT_PROFILES.map((profile, index) => buildShadowsocksConfigs(password, hosts[(index + 2) % hosts.length], [profile], 443, "de", index + 16)[0]);
  const all = [...trojan, ...vless, ...shadowsocks];
  assert.equal(all.length, 24);
  assert.deepEqual(trojan.map(item => item.display_name), Array.from({ length: 8 }, (_, index) => "ZERYNX-Trojan-" + (index + 1) + "-🇩🇪"));
  assert.deepEqual(vless.map(item => item.display_name), Array.from({ length: 8 }, (_, index) => "ZERYNX-vless-" + (index + 9) + "-🇩🇪"));
  assert.deepEqual(shadowsocks.map(item => item.display_name), Array.from({ length: 8 }, (_, index) => "ZERYNX-ss-" + (index + 17) + "-🇩🇪"));
  assert.equal(new Set(all.map(item => item.uri)).size, 24);
  assert.ok(new Set(all.map(item => new URL(item.uri).hostname)).size > 1);
  assert.ok(all.every(item => new URL(item.uri).protocol === "trojan:" || new URL(item.uri).protocol === "vless:" || new URL(item.uri).protocol === "ss:"));
  assert.equal(vless.length, 8);
  assert.equal(trojan.length, 8);
  assert.equal(shadowsocks.length, 8);
});

test("stable profile raises throughput buffers without exceeding Worker frame cap", () => {
  const stable = getTransportProfile("stable");
  assert.equal(stable.clientBufferHighWaterBytes, 2 * 1024 * 1024);
  assert.equal(stable.maxFrameBytes, 4 * 1024 * 1024);
  assert.ok(stable.maxFrameBytes <= 4 * 1024 * 1024);
});

test("primary profile is the single high-throughput option with the maximum bounded timeouts", () => {
  const primary = getPrimaryTransportProfile();
  assert.equal(primary.id, "stable");
  assert.equal(primary.handshakeTimeoutMs, 30000);
  assert.equal(primary.connectTimeoutMs, 15000);
  assert.equal(primary.clientBufferHighWaterBytes, 2 * 1024 * 1024);
  assert.equal(primary.maxFrameBytes, 4 * 1024 * 1024);
});
