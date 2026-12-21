export interface D1ProbeDatabase {
  prepare(sql: string): { first<T = Record<string, unknown>>(): Promise<T | null> };
}

const REQUIRED_TABLES = [
  "nodes",
  "subscriptions",
  "config_profiles",
  "client_credentials",
  "usage_events",
  "active_sessions",
  "rate_limits",
  "ip_issue_limits",
  "audit_events"
] as const;

export async function probeD1(db?: D1ProbeDatabase): Promise<Response> {
  const json = (body: unknown, status: number) => new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
  if (!db) return json({ ok: false, status: "temporarily_unavailable" }, 503);
  try {
    const result = await db.prepare(
      "SELECT COUNT(*) AS present FROM sqlite_master WHERE type = 'table' AND name IN (" +
      REQUIRED_TABLES.map((name) => "'" + name + "'").join(",") + ")"
    ).first<{ present: number }>();
    if (Number(result?.present) !== REQUIRED_TABLES.length) {
      throw new Error("D1_REQUIRED_SCHEMA_MISSING");
    }
    return json({ ok: true, status: "ready", timestamp: new Date().toISOString() }, 200);
  } catch (error) {
    console.error("ZERYNX_HEALTH_CHECK_FAILURE", error instanceof Error ? error.message : "unknown");
    return json({ ok: false, status: "temporarily_unavailable" }, 503);
  }
}
