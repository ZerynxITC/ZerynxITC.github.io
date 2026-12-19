import test from "node:test";
import assert from "node:assert/strict";
import { selectProfileEndpoint } from "../src/endpoint-selector.ts";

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


test("falls back to the Worker hostname when DNS has no public IP candidates", () => {
  const target = { host: "edge-fallback.workers.dev", addresses: [] };
  assert.deepEqual(selectProfileEndpoint([target], 0, 1), {
    host: "edge-fallback.workers.dev",
    address: "edge-fallback.workers.dev"
  });
});
