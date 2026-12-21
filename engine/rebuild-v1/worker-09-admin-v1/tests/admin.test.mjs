import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.ts";

test("admin Worker serves the existing Persian dashboard shell", async () => {
  const response = await worker.fetch(new Request("https://example.test/admin"));
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") || "", /text\/html/i);
  const html = await response.text();
  assert.match(html, /ZERYNX/);
  assert.match(html, /lang="fa"/);
  assert.match(html, /dir="rtl"/);
});

test("admin Worker returns controlled 404 outside dashboard routes", async () => {
  const response = await worker.fetch(new Request("https://example.test/api"));
  assert.equal(response.status, 404);
});
