import test from "node:test";
import assert from "node:assert/strict";
import { CRITICAL_SERVICES, probeCriticalServices } from "../src/connectivity-diagnostics.ts";

test("probes fixed video, social, messaging and search endpoints over TCP 443", async () => {
  const opened = [];
  const closed = [];
  const connector = (hostname, port) => {
    opened.push({ hostname, port });
    return { opened: Promise.resolve(), close: () => closed.push(hostname) };
  };
  const result = await probeCriticalServices(connector, 1500);
  assert.deepEqual(opened.map(item => item.hostname), [...CRITICAL_SERVICES]);
  assert.ok(opened.every(item => item.port === 443));
  assert.equal(result.reachable, CRITICAL_SERVICES.length);
  assert.equal(result.total, CRITICAL_SERVICES.length);
  assert.ok(result.results.every(item => item.ok && item.tcp_connect_ms >= 0));
  assert.deepEqual(closed, [...CRITICAL_SERVICES]);
});


test("reports a failed destination without aborting other service probes", async () => {
  const connector = (hostname, port) => {
    if (hostname === "api.telegram.org") throw new Error("destination unavailable");
    return { opened: Promise.resolve(), close: () => undefined };
  };
  const result = await probeCriticalServices(connector, 1500);
  assert.equal(result.reachable, CRITICAL_SERVICES.length - 1);
  assert.equal(result.total, CRITICAL_SERVICES.length);
  assert.deepEqual(result.results.find(item => item.host === "api.telegram.org"), {
    host: "api.telegram.org",
    port: 443,
    ok: false,
    tcp_connect_ms: result.results.find(item => item.host === "api.telegram.org").tcp_connect_ms,
    error: "TCP_CONNECT_FAILED"
  });
});
