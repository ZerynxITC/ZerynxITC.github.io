export interface ProfileHostTarget {
  host: string;
  addresses: string[];
}

export interface ProfileEndpoint {
  host: string;
  address: string;
}

/**
 * Spread each protocol's profiles across all healthy Worker gateways first,
 * then rotate through DNS-resolved IPs for that gateway. The TLS SNI/Host
 * remains the hostname even when the TCP destination is an IP literal.
 */
export function selectProfileEndpoint(
  targets: readonly ProfileHostTarget[],
  profileIndex: number,
  protocolOffset = 0
): ProfileEndpoint {
  if (!Array.isArray(targets) || targets.length === 0) throw new TypeError("NO_PROFILE_HOST_TARGETS");
  if (!Number.isInteger(profileIndex) || profileIndex < 0) throw new TypeError("INVALID_PROFILE_INDEX");
  if (!Number.isInteger(protocolOffset) || protocolOffset < 0) throw new TypeError("INVALID_PROTOCOL_OFFSET");
  const target = targets[profileIndex % targets.length];
  const addresses = [...new Set([target.host, ...(target.addresses || [])])];
  if (!target.host || addresses.length === 0) throw new TypeError("INVALID_PROFILE_HOST_TARGET");
  const addressIndex = (protocolOffset + Math.floor(profileIndex / targets.length)) % addresses.length;
  return { host: target.host, address: addresses[addressIndex] };
}

/** Benchmark healthy edge hosts in parallel before distributing subscription profiles. */
export async function benchmarkProfileTargets(
  targets: readonly ProfileHostTarget[],
  options: { timeoutMs?: number; fetcher?: typeof fetch } = {}
): Promise<ProfileHostTarget[]> {
  if (!targets.length) return [];
  const timeoutMs = Math.max(500, Math.min(5000, Number(options.timeoutMs) || 1800));
  const fetcher = options.fetcher || fetch;
  const results = await Promise.all(targets.map(async (target, index) => {
    const started = Date.now();
    try {
      const response = await fetcher("https://" + target.host + "/api/v1/ping", {
        method: "GET", headers: { accept: "application/json", "cache-control": "no-store" },
        redirect: "error", signal: AbortSignal.timeout(timeoutMs)
      });
      if (!response.ok) return { target, index, ok: false, latencyMs: Number.POSITIVE_INFINITY };
      const body = await response.json().catch(() => null) as Record<string, unknown> | null;
      if (!body || body.ok !== true) return { target, index, ok: false, latencyMs: Number.POSITIVE_INFINITY };
      return { target, index, ok: true, latencyMs: Date.now() - started };
    } catch {
      return { target, index, ok: false, latencyMs: Number.POSITIVE_INFINITY };
    }
  }));
  const reachable = results.filter(result => result.ok).sort((a,b) => a.latencyMs-b.latencyMs || a.index-b.index);
  // Never discard the previously health-checked pool because a transient ping
  // endpoint failure should not make config issuance unavailable.
  return reachable.length ? [...reachable.map(result=>result.target), ...results.filter(result=>!result.ok).map(result=>result.target)] : [...targets];
}
