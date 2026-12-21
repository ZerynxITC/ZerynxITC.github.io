import test from "node:test";
import assert from "node:assert/strict";
import { resolveWorkerIPv4s, isPublicIPv4 } from "../src/index.ts";

test("DNS filter accepts public IPv4 addresses", () => {
  assert.equal(isPublicIPv4("1.1.1.1"), true);
  assert.equal(isPublicIPv4("8.8.8.8"), true);
});

test("DNS filter rejects private, loopback and special-use IPv4 addresses", () => {
  for (const address of ["127.0.0.1", "10.0.0.1", "172.16.0.1", "192.168.1.1", "169.254.1.1", "224.0.0.1"]) {
    assert.equal(isPublicIPv4(address), false, address);
  }
});

test("resolver rejects hosts outside workers.dev before network access", async () => {
  await assert.rejects(() => resolveWorkerIPv4s("example.com"), /DNS_HOST_NOT_ALLOWLISTED/);
});
