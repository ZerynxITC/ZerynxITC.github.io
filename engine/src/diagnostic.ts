export default {
  async fetch(request: Request, env: { DB?: D1Database }): Promise<Response> {
    const url = new URL(request.url);
    const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
    if (url.pathname === "/__boot") {
      return new Response(JSON.stringify({ ok: true, boot: "entrypoint", app: "ZERYNX Config Engine", release: "v2-isolate-check" }), { headers });
    }
    if (url.pathname === "/api/v1/health") {
      if (!env.DB) return new Response(JSON.stringify({ ok: false, error: "DATABASE_NOT_CONFIGURED" }), { status: 503, headers });
      try {
        await env.DB.prepare("SELECT 1 AS ok").first();
        return new Response(JSON.stringify({ ok: true, database: "connected", schema: "probe" }), { headers });
      } catch {
        return new Response(JSON.stringify({ ok: false, database: "unavailable" }), { status: 503, headers });
      }
    }
    return new Response(JSON.stringify({ ok: true, service: "ZERYNX Config Engine", status: "diagnostic-ready" }), { headers });
  }
};
