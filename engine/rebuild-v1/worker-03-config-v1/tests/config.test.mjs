import test from "node:test";
import assert from "node:assert/strict";
import { buildTransportConfigs, buildTrojanConfigs } from "../src/index.ts";

const uuid = "11111111-1111-4111-8111-111111111111";
const profiles = [{ id: "ws-01", label: "WebSocket 01" }, { id: "ws-02", label: "WebSocket 02" }];

test("VLESS configs are generated with unique route-bound paths", () => {
  const configs = buildTransportConfigs(uuid, "edge.example.com", profiles, 443, "de");
  assert.equal(configs.length, 2);
  assert.equal(new Set(configs.map(x => x.uri)).size, 2);
  assert.match(configs[0].uri, /^vless:\/\//);
  assert.equal(new URL(configs[0].uri).searchParams.get("path"), "/api/v1/connect/de-ws-01");
});

test("Trojan configs are generated with TLS WebSocket parameters", () => {
  const configs = buildTrojanConfigs(uuid, "edge.example.com", profiles, 443, "gb");
  assert.equal(configs.length, 2);
  assert.match(configs[0].uri, /^trojan:\/\//);
  assert.equal(new URL(configs[0].uri).searchParams.get("path"), "/api/v1/trojan/gb-ws-01");
});

test("invalid UUID, host, port and duplicate profiles are rejected", () => {
  assert.throws(() => buildTransportConfigs("bad", "edge.example.com", profiles), /INVALID_CLIENT_UUID/);
  assert.throws(() => buildTransportConfigs(uuid, "localhost", profiles), /INVALID_CONFIG_HOST/);
  assert.throws(() => buildTransportConfigs(uuid, "edge.example.com", profiles, 70000), /INVALID_CONFIG_PORT/);
  assert.throws(() => buildTransportConfigs(uuid, "edge.example.com", [profiles[0], profiles[0]]), /INVALID_OR_DUPLICATE_PROFILE/);
});

test("invalid route and empty profile set are rejected", () => {
  assert.throws(() => buildTransportConfigs(uuid, "edge.example.com", profiles, 443, "xx"), /INVALID_ROUTE_CODE/);
  assert.throws(() => buildTransportConfigs(uuid, "edge.example.com", []), /INVALID_PROFILE_SET/);
});
