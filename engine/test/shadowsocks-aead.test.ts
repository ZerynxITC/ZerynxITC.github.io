import test from "node:test";
import assert from "node:assert/strict";
import { deriveShadowsocksMasterKey, ShadowsocksAeadStream } from "../src/shadowsocks-aead.ts";

test("Shadowsocks legacy EVP_BytesToKey derives the standard AES-256 master key", () => {
  const key = deriveShadowsocksMasterKey("password");
  assert.equal(Buffer.from(key).toString("hex"), "5f4dcc3b5aa765d61d8327deb882cf992b95990a9151374abd8ff8c5a7a0fe08");
});

test("Shadowsocks master-key derivation rejects empty and oversized secrets", () => {
  assert.throws(() => deriveShadowsocksMasterKey(""), /INVALID_SHADOWSOCKS_PASSWORD/);
  assert.throws(() => deriveShadowsocksMasterKey("x".repeat(257)), /INVALID_SHADOWSOCKS_PASSWORD/);
});

test("Shadowsocks AEAD stream refuses malformed chunk and destination state", async () => {
  const stream = new ShadowsocksAeadStream("0123456789abcdef0123456789abcdef");
  await assert.rejects(() => stream.encode(new Uint8Array([1])), /SHADOWSOCKS_STREAM_NOT_READY/);
  stream.close();
  await assert.rejects(() => stream.push(new Uint8Array([1])), /SHADOWSOCKS_STREAM_CLOSED/);
});
