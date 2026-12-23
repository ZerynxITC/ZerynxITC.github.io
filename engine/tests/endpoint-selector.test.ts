import test from "node:test";
import assert from "node:assert/strict";
import { selectProfileEndpoint, benchmarkProfileTargets } from "../src/endpoint-selector.ts";

const targets = [
  { host: "edge-1.workers.dev", addresses: ["104.16.1.1", "104.16.1.2"] },
  { host: "edge-2.workers.dev", addresses: ["104.16.2.1", "104.16.2.2"] },
  { host: "edge-3.workers.dev", addresses: ["104.16.3.1", "104.16.3.2"] },
  { host: "edge-4.workers.dev", addresses: ["104.16.4.1", "104.16.4.2"] }
];

test("spreads VLESS and Trojan profiles across every healthy gateway", () => {
  const vless = targets.map((_, index) => selectProfileEndpoint(targets, index, 0));
  const trojan = targets.map((_, index) => selectProfileEndpoint(targets, index, 1));
  assert.deepEqual(vless.map(item => item.host), targets.map(item => item.host));
  assert.deepEqual(trojan.map(item => item.host), targets.map(item => item.host));
  assert.deepEqual(vless.map(item => item.address), targets.map(item => item.host));
  assert.deepEqual(trojan.map(item => item.address), targets.map(item => item.addresses[0]));
});

test("rotates through multiple DNS IPs without losing the TLS hostname", () => {
  const first = selectProfileEndpoint(targets, 0, 0);
  const second = selectProfileEndpoint(targets, 4, 0);
  assert.equal(first.host, second.host);
  assert.notEqual(first.address, second.address);
});

test("rejects empty or invalid endpoint selection inputs", () => {
  assert.throws(() => selectProfileEndpoint([], 0), /NO_PROFILE_HOST_TARGETS/);
  assert.throws(() => selectProfileEndpoint(targets, -1), /INVALID_PROFILE_INDEX/);
});

test("single-gateway recovery rotation selects a different DNS IP for replacement configs", () => {
  const isolated = [{ host: "edge-only.workers.dev", addresses: ["104.16.8.1", "104.16.8.2", "104.16.8.3"] }];
  const first = selectProfileEndpoint(isolated, 0, 0);
  const replacement = selectProfileEndpoint(isolated, 0, 1);
  assert.equal(first.host, replacement.host);
  assert.notEqual(first.address, replacement.address);
});


test("gateway latency benchmark is cached and concurrent cold starts are deduplicated", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    await Promise.resolve();
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const isolated = [
      { host: "cache-gateway-a.workers.dev", addresses: ["104.16.9.1"] },
      { host: "cache-gateway-b.workers.dev", addresses: ["104.16.9.2"] }
    ];
    const [first, concurrent] = await Promise.all([
      benchmarkProfileTargets(isolated),
      benchmarkProfileTargets(isolated)
    ]);
    const cached = await benchmarkProfileTargets(isolated);
    assert.equal(first.length, 2);
    assert.deepEqual(concurrent.map(item => item.host), first.map(item => item.host));
    assert.deepEqual(cached.map(item => item.host), first.map(item => item.host));
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
