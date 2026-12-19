const DNS_PROVIDERS = [
  { name: "cloudflare", url: "https://cloudflare-dns.com/dns-query" },
  { name: "google", url: "https://dns.google/resolve" },
  { name: "adguard", url: "https://dns.adguard-dns.com/resolve" }
] as const;

type DnsAnswer = { type?: number; data?: string; TTL?: number; ttl?: number };
type DnsResponse = { Status?: number; Answer?: DnsAnswer[]; AnswerData?: DnsAnswer[] };
type DnsResult = { addresses: string[]; ttlSeconds: number };

const cache = new Map<string, { expiresAt: number; addresses: string[] }>();
const DNS_CACHE_FALLBACK_MS = 30_000;

export function isPublicIPv4(value: string): boolean {
  const parts = String(value || "").trim().split(".");
  if (parts.length !== 4) return false;
  const octets = parts.map((part) => /^(0|[1-9]\d{0,2})$/.test(part) ? Number(part) : -1);
  if (octets.some((part) => part < 0 || part > 255)) return false;
  const [a, b, c] = octets;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) return false;
  if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

function readAnswers(payload: DnsResponse): DnsResult {
  if (payload.Status !== undefined && payload.Status !== 0) return { addresses: [], ttlSeconds: 30 };
  const answers = (payload.Answer || payload.AnswerData || [])
    .filter((answer) => answer.type === 1 && typeof answer.data === "string" && isPublicIPv4(answer.data.trim()));
  const addresses = [...new Set(answers.map((answer) => answer.data!.trim()))];
  const ttls = answers.map((answer) => Number(answer.TTL ?? answer.ttl ?? 60)).filter((ttl) => Number.isFinite(ttl) && ttl > 0);
  return { addresses, ttlSeconds: ttls.length ? Math.min(...ttls) : 30 };
}

async function queryProvider(provider: typeof DNS_PROVIDERS[number], host: string): Promise<DnsResult> {
  const url = new URL(provider.url);
  url.searchParams.set("name", host);
  url.searchParams.set("type", "A");
  const response = await fetch(url.toString(), {
    headers: { accept: "application/dns-json" },
    signal: AbortSignal.timeout(1800),
    cf: { cacheTtl: 0 }
  } as RequestInit);
  if (!response.ok) throw new Error("DNS_PROVIDER_HTTP_" + provider.name.toUpperCase());
  return readAnswers(await response.json() as DnsResponse);
}

export async function resolveWorkerIPv4s(host: string): Promise<string[]> {
  const normalized = String(host || "").trim().toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.workers\.dev$/.test(normalized)) {
    throw new TypeError("DNS_HOST_NOT_ALLOWLISTED");
  }
  const now = Date.now();
  const cached = cache.get(normalized);
  if (cached && cached.expiresAt > now) return cached.addresses;
  const results = await Promise.allSettled(DNS_PROVIDERS.map((provider) => queryProvider(provider, normalized)));
  const fulfilled = results.filter((result): result is PromiseFulfilledResult<DnsResult> => result.status === "fulfilled").map((result) => result.value);
  const addresses = [...new Set(fulfilled.flatMap((result) => result.addresses))].slice(0, 12);
  const validTtls = fulfilled.filter((result) => result.addresses.length).map((result) => result.ttlSeconds);
  const ttlSeconds = addresses.length ? Math.max(30, Math.min(300, Math.min(...validTtls))) : 30;
  const ttl = addresses.length ? ttlSeconds * 1000 : DNS_CACHE_FALLBACK_MS;
  cache.set(normalized, { expiresAt: now + ttl, addresses });
  if (cache.size > 256) {
    for (const [key, entry] of cache) if (entry.expiresAt <= now) cache.delete(key);
  }
  return addresses;
}
