import test from "node:test";
import assert from "node:assert/strict";
import { TRANSPORT_PROFILES, getTransportProfile, getPrimaryTransportProfile } from "../src/transport-profiles.ts";
import { buildTransportConfigs, buildTrojanConfigs } from "../src/config-generator.ts";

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


test("distributed VLESS and Trojan profiles keep unique sequential names and paths", () => {
  const uuid = "123e4567-e89b-42d3-a456-426614174000";
  const hosts = [
    "zerynx-config-engine-v2.zerynxitc-edge-20261217.workers.dev",
    "zerynx-config-edge-2.zerynxitc-edge-20261217.workers.dev",
    "zerynx-config-edge-3.zerynxitc-edge-20261217.workers.dev"
  ];
  const vless = TRANSPORT_PROFILES.slice(0, 4).flatMap((profile, index) =>
    buildTransportConfigs(uuid, hosts[index % hosts.length], [profile], 443, "de", index));
  const trojan = TRANSPORT_PROFILES.slice(4, 8).flatMap((profile, index) =>
    buildTrojanConfigs(uuid, hosts[(index + 1) % hosts.length], [profile], 443, "de", index));
  const all = [...vless, ...trojan];
  assert.equal(all.length, 8);
  assert.deepEqual(all.map(item => item.display_name), [
    "ZERYNX-🇩🇪-1", "ZERYNX-🇩🇪-2", "ZERYNX-🇩🇪-3", "ZERYNX-🇩🇪-4",
    "ZERYNX-🇩🇪-5", "ZERYNX-🇩🇪-6", "ZERYNX-🇩🇪-7", "ZERYNX-🇩🇪-8"
  ]);
  assert.equal(new Set(all.map(item => item.uri)).size, 8);
  assert.deepEqual(new Set(all.map(item => new URL(item.uri).hostname)), new Set(hosts));
  assert.ok(all.every(item => new URL(item.uri).searchParams.get("security") === "tls"));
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
