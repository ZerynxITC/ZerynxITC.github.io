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


test("client and Worker codecs exchange an authenticated SIP004 stream", async () => {
  const password = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const client = new (await import("../src/shadowsocks-aead.ts")).ShadowsocksAeadClient(password);
  const server = new ShadowsocksAeadStream(password);
  const payload = new TextEncoder().encode("HEAD / HTTP/1.1\\r\\nHost: example.com\\r\\n\\r\\n");
  const wire = await client.encodeRequest("example.com", 80, payload);
  assert.equal(await server.push(wire.subarray(0, 17)), null);
  const request = await server.push(wire.subarray(17));
  assert.equal(request?.hostname, "example.com");
  assert.equal(request?.port, 80);
  assert.equal(new TextDecoder().decode(request?.payload), new TextDecoder().decode(payload));
  const reply = new TextEncoder().encode("HTTP/1.1 200 OK\\r\\nContent-Length: 0\\r\\n\\r\\n");
  const encryptedReply = await server.encode(reply);
  assert.equal(new TextDecoder().decode(await client.decodeResponse(encryptedReply)), new TextDecoder().decode(reply));
  client.close();
  server.close();
});
