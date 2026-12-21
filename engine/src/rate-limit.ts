interface RateLimitStatement {
  bind(...values: unknown[]): {
    run(): Promise<unknown>;
    first<T = Record<string, unknown>>(): Promise<T | null>;
  };
}
interface RateLimitDatabase {
  prepare(sql: string): RateLimitStatement;
}
interface RateLimitEnv { DB?: RateLimitDatabase; }

function json(body: unknown, status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers }
  });
}

async function hashIp(ip: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip));
  return [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, "0")).join("");
}

/**
 * D1-backed atomic fixed-window limiter. A single SQLite UPSERT increments the
 * counter and returns the resulting value, avoiding KV's non-atomic get/put race.
 */
export async function enforceRateLimit(
  request: Request,
  env: RateLimitEnv,
  bucket: string,
  limit: number,
  windowSeconds: number
): Promise<Response | null> {
  if (!env.DB) return json({ ok: false, error: "RATE_LIMIT_NOT_CONFIGURED" }, 503);
  if (!/^[a-z0-9:_-]{1,80}$/i.test(bucket) || !Number.isInteger(limit) || limit < 1 ||
      !Number.isInteger(windowSeconds) || windowSeconds < 1) {
    return json({ ok: false, error: "RATE_LIMIT_CONFIGURATION_INVALID" }, 500);
  }

  const now = Math.floor(Date.now() / 1000);
  const window = Math.floor(now / windowSeconds);
  const expiresAt = (window + 1) * windowSeconds;
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const key = bucket + ":" + await hashIp(ip) + ":" + window;

  try {
    await env.DB.prepare("DELETE FROM rate_limits WHERE expires_at <= ?").bind(now).run();
    const row = await env.DB.prepare(
      "INSERT INTO rate_limits (bucket_key, request_count, expires_at) VALUES (?, 1, ?) " +
      "ON CONFLICT(bucket_key) DO UPDATE SET " +
      "request_count = CASE WHEN rate_limits.expires_at <= ? THEN 1 ELSE rate_limits.request_count + 1 END, " +
      "expires_at = CASE WHEN rate_limits.expires_at <= ? THEN excluded.expires_at ELSE rate_limits.expires_at END " +
      "RETURNING request_count"
    ).bind(key, expiresAt, now, now).first<{ request_count: number }>();

    const count = Number(row?.request_count);
    if (!Number.isSafeInteger(count) || count < 1) {
      return json({ ok: false, error: "RATE_LIMIT_COUNTER_INVALID" }, 503);
    }
    if (count > limit) {
      const retryAfter = Math.max(1, expiresAt - now);
      return json({ ok: false, error: "RATE_LIMITED", retry_after: retryAfter }, 429, { "retry-after": String(retryAfter) });
    }
    return null;
  } catch (error) {
    console.error("ZERYNX_RATE_LIMIT_FAILURE", error instanceof Error ? error.message : "unknown");
    return json({ ok: false, error: "RATE_LIMIT_UNAVAILABLE" }, 503);
  }
}
