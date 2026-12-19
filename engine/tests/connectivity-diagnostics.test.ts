import test from "node:test";
import assert from "node:assert/strict";
import { CRITICAL_SERVICES, probeCriticalServices } from "../src/connectivity-diagnostics.ts";

test("probes only the three fixed critical services over TCP 443", async () => {
  const opened = [];
  const closed = [];
  const connector = (hostname, port) => {
    opened.push({ hostname, port });
    return { opened: Promise.resolve(), close: () => closed.push(hostname) };
  };
  const fetcher = async () => new Response(JSON.stringify({ Status: 3, Answer: [] }), {
    status: 200,
    headers: { "content-type": "application/dns-json" }
  });
  const result = await probeCriticalServices(connector, fetcher, 1500);
  assert.deepEqual(opened.map(item => item.hostname), [...CRITICAL_SERVICES]);
  assert.ok(opened.every(item => item.port === 443));
  assert.equal(result.reachable, 3);
  assert.equal(result.total, 3);
  assert.ok(result.results.every(item => item.ok && item.tcp_connect_ms >= 0));
  assert.deepEqual(closed, [...CRITICAL_SERVICES]);
});


test("reports a failed destination without aborting other service probes", async () => {
  const connector = (hostname, port) => {
    if (hostname === "api.telegram.org") throw new Error("destination unavailable");
    return { opened: Promise.resolve(), close: () => undefined };
  };
  const fetcher = async () => new Response(JSON.stringify({ Status: 3, Answer: [] }), {
    status: 200,
    headers: { "content-type": "application/dns-json" }
  });
  const result = await probeCriticalServices(connector, fetcher, 1500);
  assert.equal(result.reachable, 2);
  assert.equal(result.total, 3);
  assert.deepEqual(result.results.find(item => item.host === "api.telegram.org"), {
    host: "api.telegram.org",
    port: 443,
    ok: false,
    tcp_connect_ms: result.results.find(item => item.host === "api.telegram.org").tcp_connect_ms,
    error: "TCP_CONNECT_FAILED"
  });
});
