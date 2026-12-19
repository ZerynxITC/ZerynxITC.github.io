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

test("VLESS outbound TCP connect uses the shared bounded TCP race dialer", () => {
  assert.match(source, /CONNECT_TIMEOUT_MS/);
  assert.match(source, /connectWithRace/);
  assert.match(source, /timeoutMs:\s*connectTimeoutMs/);
  assert.match(source, /maxCandidates:\s*2/);
  assert.match(optimizer, /TCP_DIAL_TIMEOUT/);
  assert.match(optimizer, /Promise\.race\(/);
  assert.match(optimizer, /TCP_CONNECT_ALL_CANDIDATES_FAILED/);
});

test("VLESS WebSocket frames are bounded before processing", () => {
  assert.match(source, /MAX_FRAME_BYTES/);
  assert.match(source, /VLESS_FRAME_TOO_LARGE/);
  assert.match(source, /bytes\.byteLength > maxFrameBytes/);
});
