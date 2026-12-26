import test from "node:test";
import assert from "node:assert/strict";
import { buildTransportConfigs, buildTrojanConfigs, buildShadowsocksConfigs, validateTransportConfig } from "../src/config-generator.ts";
import { TRANSPORT_PROFILES } from "../src/transport-profiles.ts";

const uuid = "9d2c7f70-5d7a-4e7a-9e77-4d8c1f2a3b4c";
const host = "zerynx-vless-prod.example.workers.dev";

test("builds four unique VLESS WebSocket TLS profiles with validated worker routes", () => {
  const configs = buildTransportConfigs(uuid, host, TRANSPORT_PROFILES.slice(0, 4), 443, "de");
  assert.equal(configs.length, 4);
  assert.deepEqual(configs.map(item => item.display_name), ["ZERYNX-vless-1-🇩🇪", "ZERYNX-vless-2-🇩🇪", "ZERYNX-vless-3-🇩🇪", "ZERYNX-vless-4-🇩🇪"]);
  assert.ok(configs.every(item => decodeURIComponent(new URL(item.uri).hash.slice(1)).startsWith("ZERYNX-vless-")));
  assert.equal(new Set(configs.map((item) => item.uri)).size, 4);
  const paths = configs.map((item) => new URL(new URL(item.uri).searchParams.get("path") || "", "https://" + host).pathname);
  assert.equal(new Set(paths).size, 4, "all VLESS profiles must have different URL paths");
  for (const item of configs) {
    assert.match(item.profile_id, /^de-/);
    assert.equal(validateTransportConfig(item.uri, uuid, host, item.profile_id), true);
    const parsed = new URL(item.uri);
    assert.equal(parsed.searchParams.get("security"), "tls");
    assert.equal(parsed.searchParams.get("type"), "ws");
    assert.equal(parsed.searchParams.get("sni"), host);
    assert.equal(parsed.searchParams.get("fp"), "chrome");
    assert.equal(parsed.searchParams.get("alpn"), "http/1.1");
  }
});

test("rejects malformed UUIDs, host injection and duplicate profile identifiers", () => {
  assert.throws(() => buildTransportConfigs("not-a-uuid", host, TRANSPORT_PROFILES), /UUID/);
  assert.throws(() => buildTransportConfigs(uuid, "evil.example/path", TRANSPORT_PROFILES), /HOST/);
  assert.throws(() => buildTransportConfigs(uuid, "user@evil.example", TRANSPORT_PROFILES), /HOST/);
  assert.throws(() => buildTransportConfigs(uuid, host, [TRANSPORT_PROFILES[0], TRANSPORT_PROFILES[0]]), /PROFILE/);
});

test("rejects a config whose host, transport or profile path was altered", () => {
  const [config] = buildTransportConfigs(uuid, host, TRANSPORT_PROFILES);
  const tampered = config.uri.replace("security=tls", "security=none");
  assert.throws(() => validateTransportConfig(tampered, uuid, host, config.profile_id), /HEADER/);
  const badPath = config.uri.replace("%2Fapi%2Fv1%2Fconnect%2F", "%2Fwrong%2F");
  assert.throws(() => validateTransportConfig(badPath, uuid, host, config.profile_id), /PATH/);
});

test("each server route gets a distinct path namespace", () => {
  const de = buildTransportConfigs(uuid, host, TRANSPORT_PROFILES.slice(0, 4), 443, "de");
  const gb = buildTransportConfigs(uuid, host, TRANSPORT_PROFILES.slice(0, 4), 443, "gb");
  assert.deepEqual(gb.map(item => item.display_name), ["ZERYNX-vless-1-🇬🇧", "ZERYNX-vless-2-🇬🇧", "ZERYNX-vless-3-🇬🇧", "ZERYNX-vless-4-🇬🇧"]);
  const dePaths = de.map(item => new URL(new URL(item.uri).searchParams.get("path") || "", "https://" + host).pathname);
  const gbPaths = gb.map(item => new URL(new URL(item.uri).searchParams.get("path") || "", "https://" + host).pathname);
  assert.equal(new Set([...dePaths, ...gbPaths]).size, 8);
  assert.ok(dePaths.every(path => path.startsWith("/api/v1/connect/de-")));
  assert.ok(gbPaths.every(path => path.startsWith("/api/v1/connect/gb-")));
});

test("builds Trojan names with the same country flag and continues numbering after VLESS", () => {
  const configs = buildTrojanConfigs(uuid, host, TRANSPORT_PROFILES.slice(4, 8), 443, "de", 8);
  assert.deepEqual(configs.map(item => item.display_name), ["ZERYNX-Trojan-9-🇩🇪", "ZERYNX-Trojan-10-🇩🇪", "ZERYNX-Trojan-11-🇩🇪", "ZERYNX-Trojan-12-🇩🇪"]);
  assert.ok(configs.every(item => decodeURIComponent(new URL(item.uri).hash.slice(1)) === item.display_name));
});


test("pins connection to a public IPv4 while preserving the Worker hostname for TLS and WebSocket", () => {
  const ip = "104.21.88.10";
  const [vless] = buildTransportConfigs(uuid, host, [TRANSPORT_PROFILES[0]], 443, "de", 0, ip);
  const parsedVless = new URL(vless.uri);
  assert.equal(parsedVless.hostname, ip);
  assert.equal(parsedVless.searchParams.get("sni"), host);
  assert.equal(parsedVless.searchParams.get("host"), host);
  assert.equal(validateTransportConfig(vless.uri, uuid, host, vless.profile_id, 443, ip), true);

  const [trojan] = buildTrojanConfigs(uuid, host, [TRANSPORT_PROFILES[4]], 443, "de", 0, ip);
  const parsedTrojan = new URL(trojan.uri);
  assert.equal(parsedTrojan.hostname, ip);
  assert.equal(parsedTrojan.searchParams.get("sni"), host);
  assert.equal(parsedTrojan.searchParams.get("host"), host);
});


test("builds Shadowsocks AEAD WebSocket profiles bound to the subscription token", () => {
  const token = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const configs = buildShadowsocksConfigs(token, host, TRANSPORT_PROFILES.slice(0, 4), 443, "de", 16, "104.16.0.1");
  assert.equal(configs.length, 4);
  assert.ok(configs.every(item => item.protocol === "shadowsocks-ws-tls"));
  assert.equal(new Set(configs.map(item => item.uri)).size, 4);
  for (const item of configs) {
    const uri = new URL(item.uri);
    assert.equal(uri.protocol, "ss:");
    assert.equal(atob(decodeURIComponent(uri.username)), "aes-256-gcm:" + token);
    const plugin = uri.searchParams.get("plugin") || "";
    assert.match(plugin, /^v2ray-plugin;tls;host=/);
    assert.ok(plugin.includes("/api/v1/shadowsocks/" + token + "/" + item.profile_id));
  }
});
