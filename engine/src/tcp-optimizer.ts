import { isAllowedVlessDestination } from "./vless-protocol.ts";
export interface OpenableSocket {
  opened: Promise<unknown>;
  close(): void;
}

export type SocketConnector<T extends OpenableSocket> = (hostname: string, port: number) => T;
type DnsAnswer = { type?: number; data?: string; TTL?: number; ttl?: number };
type DnsResponse = { Status?: number; Answer?: DnsAnswer[] };

const DNS_ENDPOINTS = [
  "https://cloudflare-dns.com/dns-query",
  "https://dns.google/resolve",
  "https://dns.adguard-dns.com/resolve"
] as const;
const DNS_TIMEOUT_MS = 1800;
const DNS_CACHE_MAX = 256;
const DNS_CACHE_MIN_TTL_SECONDS = 5;
const DNS_CACHE_MAX_TTL_SECONDS = 300;

type CacheEntry = { expiresAt: number; addresses: string[] };
const dnsCache = new Map<string, CacheEntry>();
const dnsPending = new Map<string, Promise<string[]>>();

function isIpLiteral(host: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(":");
}

function expandIpv6(value: string): string | null {
  const input = value.toLowerCase().replace(/^\[|\]$/g, "");
  if (!input.includes(":")) return null;
  try { new URL("http://[" + input + "]/"); } catch { return null; }
  const halves = input.split("::");
  if (halves.length > 2) return null;
  const parseHalf = (half: string): string[] => half ? half.split(":") : [];
  const left = parseHalf(halves[0]);
  const right = parseHalf(halves[1] || "");
  const missing = 8 - left.length - right.length;
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 1) return null;
  const groups = [...left, ...Array(Math.max(0, missing)).fill("0"), ...right];
  if (groups.length !== 8 || groups.some(group => !/^[0-9a-f]{1,4}$/.test(group))) return null;
  return groups.map(group => Number.parseInt(group, 16).toString(16)).join(":");
}

function normalizePublicAddress(value: string): string | null {
  const raw = String(value || "").trim().replace(/^\[|\]$/g, "");
  if (!raw) return null;
  if (!raw.includes(":")) {
    const parts = raw.split(".");
    if (parts.length !== 4 || parts.some(part => !/^\d{1,3}$/.test(part) || Number(part) > 255 || String(Number(part)) !== part)) return null;
    const [a, b, c] = parts.map(Number);
    const reserved = a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 0 || b === 2 || b === 168)) ||
      (a === 192 && b === 88 && c === 99) || (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113);
    return reserved ? null : raw;
  }
  const expanded = expandIpv6(raw);
  if (!expanded) return null;
  const groups = expanded.split(":").map(group => Number.parseInt(group, 16));
  // Race only globally routable unicast IPv6. Exclude documentation and transition ranges.
  if ((groups[0] & 0xe000) !== 0x2000 ||
      (groups[0] === 0x2001 && (groups[1] === 0x0000 || groups[1] === 0x0020 || groups[1] === 0x0db8)) ||
      groups[0] === 0x2002 ||
      (groups[0] === 0x3fff && groups[1] <= 0x0fff)) return null;
  return expanded;
}

async function queryDns(hostname: string, type: "A" | "AAAA", fetcher: typeof fetch, endpoint: string): Promise<{ addresses: string[]; ttl: number }> {
  const url = new URL(endpoint);
  url.searchParams.set("name", hostname);
  url.searchParams.set("type", type);
  const response = await fetcher(url.toString(), {
    method: "GET",
    headers: { accept: "application/dns-json", "cache-control": "no-cache" },
    redirect: "error",
    signal: AbortSignal.timeout(DNS_TIMEOUT_MS)
  });
  if (!response.ok) throw new Error("DOH_HTTP_" + response.status);
  const payload = await response.json() as DnsResponse;
  if (payload.Status !== 0 || !Array.isArray(payload.Answer)) return { addresses: [], ttl: DNS_CACHE_MIN_TTL_SECONDS };
  const expectedType = type === "A" ? 1 : 28;
  const addresses: string[] = [];
  let ttl = DNS_CACHE_MAX_TTL_SECONDS;
  for (const answer of payload.Answer) {
    if (Number(answer.type) !== expectedType || typeof answer.data !== "string") continue;
    const address = normalizePublicAddress(answer.data);
    if (!address) continue;
    addresses.push(address);
    const answerTtl = Number(answer.TTL ?? answer.ttl);
    if (Number.isFinite(answerTtl) && answerTtl >= 0) ttl = Math.min(ttl, answerTtl);
  }
  return { addresses: [...new Set(addresses)], ttl };
}

/** Resolve and cache only public A/AAAA addresses; private/special-use answers are never dialed. */
export async function resolvePublicAddresses(
  hostname: string,
  port: number,
  fetcher: typeof fetch = fetch
): Promise<string[]> {
  const host = String(hostname || "").trim().toLowerCase().replace(/\.$/, "");
  if (!host || isIpLiteral(host) || !isAllowedVlessDestination(host, port)) return [];
  const key = host + ":" + port;
  const cached = dnsCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    dnsCache.delete(key);
    dnsCache.set(key, cached);
    return [...cached.addresses];
  }
  const pending = dnsPending.get(key);
  if (pending) return [...await pending];

  const task = (async () => {
    const answers = await Promise.allSettled(
      DNS_ENDPOINTS.flatMap((endpoint) => [
        queryDns(host, "A", fetcher, endpoint),
        queryDns(host, "AAAA", fetcher, endpoint)
      ])
    );
    const results = answers.filter((item): item is PromiseFulfilledResult<{ addresses: string[]; ttl: number }> => item.status === "fulfilled");
    const addresses = [...new Set(results.flatMap(item => item.value.addresses))].slice(0, 8);
    const ttl = addresses.length
      ? Math.max(DNS_CACHE_MIN_TTL_SECONDS, Math.min(DNS_CACHE_MAX_TTL_SECONDS, ...results.map(item => item.value.ttl)))
      : DNS_CACHE_MIN_TTL_SECONDS;
    dnsCache.set(key, { addresses, expiresAt: Date.now() + ttl * 1000 });
    while (dnsCache.size > DNS_CACHE_MAX) dnsCache.delete(dnsCache.keys().next().value as string);
    return addresses;
  })().finally(() => dnsPending.delete(key));
  dnsPending.set(key, task);
  return [...await task];
}

async function waitForSocket(socket: OpenableSocket, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      socket.opened,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("TCP_DIAL_TIMEOUT")), timeoutMs);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Race the platform hostname resolver against a small set of cached/DoH IPs.
 * The first successfully opened TCP socket wins; every losing socket is closed.
 */
export async function connectWithRace<T extends OpenableSocket>(
  hostname: string,
  port: number,
  connector: SocketConnector<T>,
  options: { timeoutMs?: number; maxCandidates?: number; fetcher?: typeof fetch } = {}
): Promise<T> {
  const host = String(hostname || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  const timeoutMs = Math.max(1000, Math.min(15000, Number(options.timeoutMs) || 6000));
  const maxCandidates = Math.max(1, Math.min(3, Math.floor(Number(options.maxCandidates) || 2)));
  if (isIpLiteral(host)) {
    const direct = connector(host, port);
    try { await waitForSocket(direct, timeoutMs); return direct; }
    catch (error) { try { direct.close(); } catch {} throw error; }
  }

  const sockets = new Set<T>();
  let winner: T | undefined;
  const openCandidate = async (candidate: string): Promise<T> => {
    if (winner) throw new Error("TCP_DIAL_ALREADY_WON");
    let socket: T | undefined;
    try {
      socket = connector(candidate, port);
      sockets.add(socket);
      await waitForSocket(socket, timeoutMs);
      // Claim the winner inside the candidate task, not after Promise.any.
      // Otherwise two sockets resolving in the same turn can both escape the
      // race, and a late loser may remain open after the outer finally runs.
      if (winner) {
        try { socket.close(); } catch {}
        throw new Error("TCP_DIAL_LOST_RACE");
      }
      winner = socket;
      return socket;
    } catch (error) {
      try { socket?.close(); } catch {}
      throw error;
    }
  };

  const directAttempt = openCandidate(host);
  const dnsAttempt = resolvePublicAddresses(host, port, options.fetcher || fetch).then(addresses => {
    if (winner || !addresses.length) throw new Error("TCP_DOH_NO_PUBLIC_CANDIDATES");
    return Promise.any(addresses.slice(0, maxCandidates).map(openCandidate));
  });

  try {
    winner = await Promise.any([directAttempt, dnsAttempt]);
    return winner;
  } catch {
    throw new Error("TCP_CONNECT_ALL_CANDIDATES_FAILED");
  } finally {
    if (winner) {
      for (const socket of sockets) {
        if (socket !== winner) {
          try { socket.close(); } catch {}
        }
      }
    } else {
      for (const socket of sockets) {
        try { socket.close(); } catch {}
      }
    }
  }
}
