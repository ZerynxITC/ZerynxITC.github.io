import test from "node:test";
import assert from "node:assert/strict";
import {
  getCapability, assertRuntimeSupported, validateSecurityProfile,
  selectRoute, validateQuotaPolicy, isQuotaActive
} from "../src/zeus-compat.ts";

test("existing VLESS and Trojan WebSocket handlers are the only advertised implemented combinations", () => {
  assert.equal(getCapability("vless", "websocket").support, "implemented");
  assert.equal(getCapability("trojan", "websocket").support, "implemented");
  assert.throws(() => assertRuntimeSupported("vmess", "websocket"), /TRANSPORT_NOT_IMPLEMENTED/);
  assert.throws(() => assertRuntimeSupported("shadowsocks", "websocket"), /TRANSPORT_NOT_IMPLEMENTED/);
  assert.throws(() => assertRuntimeSupported("vless", "grpc"), /TRANSPORT_NOT_IMPLEMENTED/);
});

test("SNI is normalized and validated", () => {
  const profile = validateSecurityProfile({
    tls: true, serverName: "Example.COM", ech: "client_configured",
    fingerprint: "chrome", fragmentation: "client_configured"
  });
  assert.equal(profile.serverName, "example.com");
  assert.throws(() => validateSecurityProfile({
    tls: true, serverName: "bad host", ech: "disabled",
    fingerprint: "default", fragmentation: "disabled"
  }), /INVALID_SNI/);
});

test("ECH and fragmentation client settings require TLS", () => {
  assert.throws(() => validateSecurityProfile({
    tls: false, ech: "client_configured", fingerprint: "default", fragmentation: "disabled"
  }), /TLS_REQUIRED/);
});

test("route selection prefers healthy preferred region then quality and latency", () => {
  const selected = selectRoute([
    { id: "slow-de", region: "DE", healthy: true, latencyMs: 180, successRate: 0.99, priority: 1 },
    { id: "fast-gb", region: "GB", healthy: true, latencyMs: 40, successRate: 0.99, priority: 1 },
    { id: "dead-de", region: "DE", healthy: false, latencyMs: 5, successRate: 1, priority: 0 }
  ], "DE");
  assert.equal(selected?.id, "slow-de");
});

test("route selection excludes malformed or unhealthy candidates", () => {
  assert.equal(selectRoute([
    { id: "bad", region: "DE", healthy: true, latencyMs: -1, successRate: 1, priority: 0 }
  ]), null);
});

test("quota policy rejects unsafe limits", () => {
  assert.throws(() => validateQuotaPolicy({
    quotaBytes: -1, expiresAt: null, maxConcurrentDevices: 2, startsOnFirstConnection: false
  }), /INVALID_QUOTA_BYTES/);
  assert.throws(() => validateQuotaPolicy({
    quotaBytes: null, expiresAt: null, maxConcurrentDevices: 0, startsOnFirstConnection: false
  }), /INVALID_DEVICE_LIMIT/);
});

test("quota expiry and byte limits are enforced", () => {
  const policy = validateQuotaPolicy({
    quotaBytes: 1000, expiresAt: 5000, maxConcurrentDevices: 2, startsOnFirstConnection: true
  });
  assert.equal(isQuotaActive(policy, 4999, 999), true);
  assert.equal(isQuotaActive(policy, 5000, 0), false);
  assert.equal(isQuotaActive(policy, 4000, 1000), false);
});
