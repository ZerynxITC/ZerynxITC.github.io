import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/vless-handler.ts", import.meta.url), "utf8");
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
  assert.match(source, /protocol\.toUpperCase\(\) \+ "_FRAME_TOO_LARGE"/);
  assert.match(source, /bytes\.byteLength > maxFrameBytes/);
});


test("failed upstream writes return untransmitted bytes to the quota reservation", () => {
  assert.match(source, /await writer\.write\(destination\.payload\.subarray\(0, allowed\)\);[\s\S]{0,220}reservedRemaining \+= allowed;[\s\S]{0,80}throw error;/);
  assert.match(source, /await writer\.write\(payload\.subarray\(0, allowed\)\);[\s\S]{0,220}reservedRemaining \+= allowed;[\s\S]{0,80}throw error;/);
});
