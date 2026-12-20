import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/vless.ts", import.meta.url), "utf8");
const optimizer = readFileSync(new URL("../src/tcp-optimizer.ts", import.meta.url), "utf8");

test("VLESS relay has bounded handshake timeout", () => {
  assert.match(source, /HANDSHAKE_TIMEOUT_MS/);
  assert.match(source, /handshake timeout/);
  assert.match(source, /clearTimeout\(handshakeTimer\)/);
});

test("VLESS outbound TCP connect uses one bounded native-resolver dial", () => {
  assert.match(source, /CONNECT_TIMEOUT_MS/);
  assert.match(source, /connectOnce/);
  assert.match(source, /timeoutMs:\s*connectTimeoutMs/);
  assert.doesNotMatch(source, /maxCandidates/);
  assert.match(optimizer, /TCP_DIAL_TIMEOUT/);
  assert.match(optimizer, /Promise\.race\(/);
  assert.match(optimizer, /TCP_DESTINATION_NOT_ALLOWED/);
  assert.match(optimizer, /exactly one TCP socket/);
});

test("VLESS WebSocket frames are bounded before processing", () => {
  assert.match(source, /MAX_FRAME_BYTES/);
  assert.match(source, /VLESS_FRAME_TOO_LARGE/);
  assert.match(source, /bytes\.byteLength > maxFrameBytes/);
});

test("reserved quota does not revoke a still-active subscription session", () => {
  const activeCheck = source.match(/const active = Boolean\([\s\S]*?\);/);
  assert.ok(activeCheck, "subscription access check should be present");
  assert.match(activeCheck[0], /row\.status === "active"/);
  assert.match(activeCheck[0], /row\.expires_at/);
  assert.doesNotMatch(activeCheck[0], /quota_bytes|used_bytes/);
});
