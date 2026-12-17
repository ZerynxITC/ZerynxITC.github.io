import test from "node:test";
import assert from "node:assert/strict";
import { sha224Hex } from "../src/sha224.ts";
import { parseTrojanRequest } from "../src/trojan-protocol.ts";
import { TRANSPORT_PROFILES } from "../src/transport-profiles.ts";
import { buildTrojanConfigs } from "../src/config-generator.ts";

test("SHA-224 matches standard known vectors", () => {
  assert.equal(sha224Hex(""), "d14a028c2a3a2bc9476102bb288234c415a2b01f828ea62ac5b3e42f");
  assert.equal(sha224Hex("abc"), "23097d223405d8228642a477bda255b32aadbce4bda0b3f7e36c9da7");
});

test("Trojan parser validates password hash, CONNECT command and domain target", () => {
  const hash = "a".repeat(56);
  const domain = Buffer.from("example.com");
  const header = Buffer.from([
    ...Buffer.from(hash, "ascii"), 13, 10, 1, 3, domain.length, ...domain,
    1, 187, 13, 10, ...Buffer.from("hello")
  ]);
  const parsed = parseTrojanRequest(header);
  assert.equal(parsed.passwordHash, hash);
  assert.equal(parsed.hostname, "example.com");
  assert.equal(parsed.port, 443);
  assert.equal(Buffer.from(parsed.payload).toString(), "hello");
  assert.throws(() => parseTrojanRequest(Buffer.from("invalid")), /TROJAN_HEADER_TOO_SHORT/);
});

test("Trojan profile generator creates authenticated WS/TLS URIs", () => {
  const configs = buildTrojanConfigs("550e8400-e29b-41d4-a716-446655440000", "edge.example.workers.dev", TRANSPORT_PROFILES.slice(0, 4), 443, "de");
  assert.equal(configs.length, 4);
  assert.ok(configs.every(item => item.protocol === "trojan-ws-tls" && item.uri.startsWith("trojan://")));
  assert.ok(configs.every(item => new URL(item.uri).searchParams.get("path")?.startsWith("/api/v1/trojan/de-")));
  assert.equal(new Set(configs.map(item => item.profile_id)).size, 4);
});
