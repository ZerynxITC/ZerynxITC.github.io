import test from "node:test";
import assert from "node:assert/strict";
import { connectWithRace, resolvePublicAddresses } from "../src/tcp-optimizer.ts";

function dnsResponse(type, answers) {
  return new Response(JSON.stringify({ Status: 0, Answer: answers.map(data => ({ type, data, TTL: 60 })) }), {
    status: 200, headers: { "content-type": "application/dns-json" }
  });
}

test("DoH resolver caches public A/AAAA records and filters private answers", async () => {
  let calls = 0;
  const providers = new Set();
  const fetcher = async (input) => {
    calls++;
    const url = new URL(String(input));
    providers.add(url.hostname);
    return url.searchParams.get("type") === "A"
      ? dnsResponse(1, ["1.1.1.1", "10.0.0.4", "8.8.8.8"])
      : dnsResponse(28, ["2606:4700:4700::1111", "fe80::1"]);
  };
  const first = await resolvePublicAddresses("race-test.example.com", 443, fetcher);
  assert.deepEqual(first, ["1.1.1.1", "8.8.8.8", "2606:4700:4700:0:0:0:0:1111"]);
  const second = await resolvePublicAddresses("race-test.example.com", 443, fetcher);
  assert.deepEqual(second, first);
  assert.equal(calls, 6);
  assert.deepEqual([...providers].sort(), ["cloudflare-dns.com", "dns.adguard-dns.com", "dns.google"]);
});

test("TCP race keeps the first opened socket and closes every loser", async () => {
  const fetcher = async (input) => {
    const url = new URL(String(input));
    return url.searchParams.get("type") === "A"
      ? dnsResponse(1, ["1.1.1.1", "8.8.8.8"])
      : dnsResponse(28, []);
  };
  const created = [];
  const connector = (hostname) => {
    const delay = hostname === "1.1.1.1" ? 5 : hostname === "8.8.8.8" ? 30 : 80;
    let closed = false;
    const socket = {
      hostname,
      get closed() { return closed; },
      close() { closed = true; },
      opened: new Promise((resolve, reject) => setTimeout(() => closed ? reject(new Error("closed")) : resolve(), delay))
    };
    created.push(socket);
    return socket;
  };
  const winner = await connectWithRace("race-win.example.com", 443, connector, { timeoutMs: 300, fetcher });
  assert.equal(winner.hostname, "1.1.1.1");
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(winner.closed, false);
  assert.ok(created.filter(socket => socket !== winner).every(socket => socket.closed));
});

test("TCP race falls back to the platform hostname resolver when DoH has no public answers", async () => {
  const fetcher = async () => new Response(JSON.stringify({ Status: 0, Answer: [] }), { status: 200 });
  const connector = (hostname) => ({
    hostname,
    close() {},
    opened: hostname === "fallback.example.com"
      ? Promise.resolve()
      : Promise.reject(new Error("candidate failed"))
  });
  const winner = await connectWithRace("fallback.example.com", 443, connector, { fetcher });
  assert.equal(winner.hostname, "fallback.example.com");
});

test("IP literals bypass DoH and are dialed directly", async () => {
  let calls = 0;
  const connector = (hostname) => ({ hostname, close() {}, opened: Promise.resolve() });
  const winner = await connectWithRace("1.1.1.1", 443, connector, {
    fetcher: async () => { calls++; throw new Error("must not query DNS"); }
  });
  assert.equal(winner.hostname, "1.1.1.1");
  assert.equal(calls, 0);
});


test("multi-DNS keeps usable answers when one resolver is unavailable", async () => {
  const fetcher = async (input) => {
    const url = new URL(String(input));
    if (url.hostname === "dns.google") throw new Error("resolver unavailable");
    if (url.searchParams.get("type") === "A") {
      return dnsResponse(1, [url.hostname === "cloudflare-dns.com" ? "1.1.1.1" : "8.8.8.8"]);
    }
    return dnsResponse(28, []);
  };
  const addresses = await resolvePublicAddresses("multi-dns-fallback.example.net", 443, fetcher);
  assert.deepEqual(addresses, ["1.1.1.1", "8.8.8.8"]);
});
