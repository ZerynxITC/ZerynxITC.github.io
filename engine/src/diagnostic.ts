interface DiagnosticEnv { DB?: D1Database; }
function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}
export default {
  async fetch(request: Request, env: DiagnosticEnv): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === "/__boot" || path === "/") return json({ ok: true, service: "ZERYNX Config Engine", diagnostic: true });
    if (path === "/api/v1/health") {
      if (!env.DB) return json({ ok: false, error: "DATABASE_NOT_CONFIGURED" }, 503);
      try {
        const result = await env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
        return json({ ok: result?.ok === 1, database: "connected", diagnostic: true });
      } catch (error) {
        return json({ ok: false, error: error instanceof Error ? error.message : String(error), diagnostic: true }, 503);
      }
    }
    return json({ ok: false, error: "NOT_FOUND", diagnostic: true }, 404);
  }
};
