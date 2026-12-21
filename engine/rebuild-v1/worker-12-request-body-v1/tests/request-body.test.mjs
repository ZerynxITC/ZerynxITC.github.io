import test from "node:test";
import assert from "node:assert/strict";
import worker, { readBoundedJson } from "../src/index.ts";

test("bounded reader parses valid JSON objects", async () => {
  const request = new Request("https://example.test/parse", { method: "POST", body: JSON.stringify({ ok: true }) });
  assert.deepEqual(await readBoundedJson(request, 1024), { ok: true });
});

test("bounded reader rejects a declared oversized body before reading", async () => {
  const request = new Request("https://example.test/parse", { method: "POST", headers: { "Content-Length": "4096" }, body: "{}" });
  assert.equal(await readBoundedJson(request, 100), null);
});

test("bounded reader cancels a streamed body as soon as the byte limit is exceeded", async () => {
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(80)); controller.enqueue(new Uint8Array(80)); },
    cancel() { cancelled = true; }
  });
  const request = new Request("https://example.test/parse", { method: "POST", body, duplex: "half" });
  assert.equal(await readBoundedJson(request, 100), null);
  assert.equal(cancelled, true);
});

test("bounded reader rejects arrays and malformed JSON", async () => {
  assert.equal(await readBoundedJson(new Request("https://example.test", { method: "POST", body: "[1,2]" }), 100), null);
  assert.equal(await readBoundedJson(new Request("https://example.test", { method: "POST", body: "{" }), 100), null);
});

test("request-body Worker returns a controlled 400 for oversized input", async () => {
  const response = await worker.fetch(new Request("https://example.test/parse", { method: "POST", body: JSON.stringify({ value: "x".repeat(1200) }) }));
  assert.equal(response.status, 400);
});
