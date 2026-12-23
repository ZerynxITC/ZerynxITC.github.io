export interface KVReadBinding {
  get(key: string): Promise<string | null>;
}

export interface KVHealthResult {
  rate_limit: boolean;
  bot_state: boolean;
}

/**
 * Verify that a configured KV namespace can be reached without mutating
 * production data. A missing key is a healthy read; a rejected read is not.
 */
export async function probeKV(binding?: KVReadBinding): Promise<boolean> {
  if (!binding) return false;
  try {
    await binding.get("__zerynx_health_probe__");
    return true;
  } catch {
    return false;
  }
}

let cachedBindings: [KVReadBinding | undefined, KVReadBinding | undefined] | null = null;
let cachedResult: KVHealthResult | null = null;
let cacheUntil = 0;
let pendingBindings: [KVReadBinding | undefined, KVReadBinding | undefined] | null = null;
let pending: Promise<KVHealthResult> | null = null;

/**
 * Cache read-only namespace checks for 15 seconds. Gateways and the Coordinator
 * can probe the same Core frequently; this avoids multiplying KV reads per request.
 */
export async function probeKVBindings(
  rateLimit?: KVReadBinding,
  botState?: KVReadBinding
): Promise<KVHealthResult> {
  const sameCached = cachedBindings?.[0] === rateLimit && cachedBindings?.[1] === botState;
  if (sameCached && cachedResult && Date.now() < cacheUntil) return cachedResult;

  const samePending = pendingBindings?.[0] === rateLimit && pendingBindings?.[1] === botState;
  if (samePending && pending) return pending;

  const bindings: [KVReadBinding | undefined, KVReadBinding | undefined] = [rateLimit, botState];
  pendingBindings = bindings;
  const current = Promise.all([probeKV(rateLimit), probeKV(botState)]).then(([rateLimitOk, botStateOk]) => {
    const result = { rate_limit: rateLimitOk, bot_state: botStateOk };
    if (pendingBindings?.[0] === rateLimit && pendingBindings?.[1] === botState) {
      cachedBindings = bindings;
      cachedResult = result;
      cacheUntil = Date.now() + 15_000;
    }
    return result;
  }).finally(() => {
    if (pending === current) pending = null;
  });
  pending = current;
  return current;
}
