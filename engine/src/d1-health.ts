export interface D1ProbeDatabase {
  prepare(sql: string): { first<T = Record<string, unknown>>(): Promise<T | null> };
}

export async function probeD1(db?: D1ProbeDatabase): Promise<Response> {
  const json = (body: unknown, status: number) => new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
  if (!db) return json({ ok: false, status: "temporarily_unavailable", error: "DATABASE_NOT_CONFIGURED" }, 503);
  try {
    const result = await db.prepare("SELECT 1 AS ok").first<{ ok: number }>();
    if (Number(result?.ok) !== 1) throw new Error("D1_HEALTH_QUERY_INVALID");
    return json({ ok: true, status: "ready" }, 200);
  } catch (error) {
    console.error("ZERYNX_HEALTH_CHECK_FAILURE", error instanceof Error ? error.message : "unknown");
    return json({ ok: false, status: "temporarily_unavailable", error: "DATABASE_UNAVAILABLE" }, 503);
  }
}
