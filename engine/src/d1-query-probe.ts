interface Env { DB?: D1Database; }
export default {
  async fetch(_request: Request, env: Env): Promise<Response> {
    if (!env.DB) return Response.json({ ok: false, error: "DB_BINDING_MISSING" }, { status: 503 });
    const result = await env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
    return Response.json({ ok: result?.ok === 1, value: result?.ok ?? null });
  }
};
