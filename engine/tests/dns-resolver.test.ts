import test from "node:test";
import assert from "node:assert/strict";
import { isPublicIPv4 } from "../src/dns-resolver.ts";

test("accepts public IPv4 addresses returned by DNS", () => {
  assert.equal(isPublicIPv4("104.21.88.10"), true);
  assert.equal(isPublicIPv4("1.1.1.1"), true);
});

test("rejects private, reserved, malformed and non-IPv4 DNS answers", () => {
  for (const ip of ["10.0.0.1", "127.0.0.1", "192.168.1.1", "169.254.1.1", "172.20.1.1", "100.64.0.1", "224.0.0.1", "8.8.8.999", "192.0.2.1", "198.51.100.10", "203.0.113.5", "::1", "example.com"]) {
    assert.equal(isPublicIPv4(ip), false, ip);
  }
});


test("rejects arbitrary hostnames before sending DNS requests", async () => {
  const { resolveWorkerIPv4s } = await import("../src/dns-resolver.ts");
  await assert.rejects(resolveWorkerIPv4s("example.com"), /ALLOWLISTED/);
});
