import test from "node:test";
import assert from "node:assert/strict";
import { connectOnce, selectProfileEndpoint, getTransportProfile, getPrimaryTransportProfile } from "../src/index.ts";

test("endpoint selection spreads profiles over gateways and addresses", () => {
  const targets = [
    { host: "a.workers.dev", addresses: ["1.1.1.1"] },
    { host: "b.workers.dev", addresses: ["8.8.8.8"] }
  ];
  assert.deepEqual(selectProfileEndpoint(targets, 0), { host: "a.workers.dev", address: "a.workers.dev" });
  assert.deepEqual(selectProfileEndpoint(targets, 1), { host: "b.workers.dev", address: "b.workers.dev" });
  assert.deepEqual(selectProfileEndpoint(targets, 2), { host: "a.workers.dev", address: "1.1.1.1" });
});

test("profile lookup preserves legacy IDs and stable primary profile", () => {
  assert.equal(getTransportProfile("2").id, "low-latency");
  assert.equal(getTransportProfile("unknown").id, "balanced");
  assert.equal(getPrimaryTransportProfile().id, "stable");
});

test("TCP optimizer opens exactly one allowed socket", async () => {
  let calls = 0;
  const expected = { opened: Promise.resolve(), close() {} };
  const socket = await connectOnce("example.com", 443, () => { calls++; return expected; });
  assert.equal(socket, expected);
  assert.equal(calls, 1);
});

test("TCP optimizer rejects private destinations before dialing", async () => {
  let calls = 0;
  await assert.rejects(() => connectOnce("127.0.0.1", 443, () => { calls++; return { opened: Promise.resolve(), close() {} }; }), /TCP_DESTINATION_NOT_ALLOWED/);
  assert.equal(calls, 0);
});

test("TCP optimizer closes a socket when the bounded handshake fails", async () => {
  let closed = false;
  await assert.rejects(() => connectOnce("example.com", 443, () => ({
    opened: Promise.reject(new Error("dial failed")),
    close() { closed = true; }
  })), /dial failed/);
  assert.equal(closed, true);
});
