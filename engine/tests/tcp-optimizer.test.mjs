import test from "node:test";
import assert from "node:assert/strict";
import { connectOnce } from "../src/tcp-optimizer.ts";

test("TCP data plane opens exactly one native-resolved socket", async () => {
  const created = [];
  const connector = (hostname, port) => {
    const socket = {
      hostname,
      port,
      closed: false,
      close() { this.closed = true; },
      opened: Promise.resolve()
    };
    created.push(socket);
    return socket;
  };

  const winner = await connectOnce("example.com", 443, connector, { timeoutMs: 15000 });
  assert.equal(created.length, 1, "no speculative parallel TCP sockets may be opened");
  assert.equal(winner.hostname, "example.com", "Cloudflare native DNS resolves the destination");
  assert.equal(winner.port, 443);
  assert.equal(winner.closed, false);
});

test("TCP dial timeout closes the single pending socket", async () => {
  let calls = 0;
  let closed = false;
  const connector = () => {
    calls++;
    return {
      opened: new Promise(() => {}),
      close() { closed = true; }
    };
  };

  await assert.rejects(
    connectOnce("example.com", 443, connector, { timeoutMs: 1000 }),
    /TCP_DIAL_TIMEOUT/
  );
  assert.equal(calls, 1);
  assert.equal(closed, true);
});

test("TCP dial rejects private or disallowed destinations before opening a socket", async () => {
  let calls = 0;
  await assert.rejects(
    connectOnce("127.0.0.1", 443, () => {
      calls++;
      return { opened: Promise.resolve(), close() {} };
    }),
    /TCP_DESTINATION_NOT_ALLOWED/
  );
  assert.equal(calls, 0);
});

test("TCP dial supports an allowed IPv4 literal without doing any DNS race", async () => {
  const created = [];
  const connector = (hostname) => {
    const socket = { hostname, closed: false, opened: Promise.resolve(), close() { this.closed = true; } };
    created.push(socket);
    return socket;
  };
  const winner = await connectOnce("1.1.1.1", 443, connector);
  assert.equal(created.length, 1);
  assert.equal(winner.hostname, "1.1.1.1");
});
