import test from "node:test";
import assert from "node:assert/strict";
import { parseVlessRequest, isAllowedVlessDestination, parseTrojanRequest } from "../src/index.ts";

const uuidBytes = Uint8Array.from([0x11,0x11,0x11,0x11,0x11,0x11,0x41,0x11,0x81,0x11,0x11,0x11,0x11,0x11,0x11,0x11]);
function vlessDomainRequest(host = "example.com", port = 443) {
  const name = new TextEncoder().encode(host);
  return Uint8Array.from([0, ...uuidBytes, 0, 1, port >> 8, port & 255, 2, name.length, ...name, 0xaa]);
}
function trojanDomainRequest(host = "example.com", port = 443) {
  const hash = new TextEncoder().encode("a".repeat(56));
  const name = new TextEncoder().encode(host);
  return Uint8Array.from([...hash, 13, 10, 1, 3, name.length, ...name, port >> 8, port & 255, 13, 10, 0xaa]);
}

test("VLESS parser decodes domain, port, UUID and payload", () => {
  const parsed = parseVlessRequest(vlessDomainRequest());
  assert.equal(parsed.hostname, "example.com");
  assert.equal(parsed.port, 443);
  assert.equal(parsed.payload[0], 0xaa);
  assert.equal(parsed.uuid, "11111111-1111-4111-8111-111111111111");
});

test("VLESS parser rejects truncated and unsupported requests", () => {
  assert.throws(() => parseVlessRequest(new Uint8Array(10)), /VLESS_HEADER_TOO_SHORT/);
  const bytes = vlessDomainRequest();
  bytes[0] = 9;
  assert.throws(() => parseVlessRequest(bytes), /VLESS_VERSION_UNSUPPORTED/);
});

test("VLESS destination filter blocks private and unsupported destinations", () => {
  assert.equal(isAllowedVlessDestination("example.com", 443), true);
  assert.equal(isAllowedVlessDestination("127.0.0.1", 443), false);
  assert.equal(isAllowedVlessDestination("10.0.0.2", 443), false);
  assert.equal(isAllowedVlessDestination("example.com", 25), false);
});

test("Trojan parser decodes a valid domain request", () => {
  const parsed = parseTrojanRequest(trojanDomainRequest());
  assert.equal(parsed.hostname, "example.com");
  assert.equal(parsed.port, 443);
  assert.equal(parsed.payload[0], 0xaa);
});

test("Trojan parser rejects malformed authentication and incomplete headers", () => {
  assert.throws(() => parseTrojanRequest(new Uint8Array(12)), /TROJAN_HEADER_TOO_SHORT/);
  const bytes = trojanDomainRequest();
  bytes[0] = 0x7a;
  assert.throws(() => parseTrojanRequest(bytes), /TROJAN_AUTH_HEADER_INVALID/);
});
