import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/app.ts";

test("admin dashboard is served by the core Worker without requiring a panel binding", async () => {
  const response = await worker.fetch(
    new Request("https://engine.example.test/panel/admin"),
    {},
    {} as ExecutionContext
  );
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") || "", /text\/html/);
  const html = await response.text();
  assert.match(html, /ZERYNX · مرکز فرماندهی/);
  assert.match(html, /api\/v1\/admin\/overview/);
  assert.match(html, /ADMIN_API_TOKEN/);
});

test("admin dashboard route does not expose protected API data without credentials", async () => {
  const response = await worker.fetch(
    new Request("https://engine.example.test/api/v1/admin/overview"),
    {},
    {} as ExecutionContext
  );
  assert.equal(response.status, 401);
});
