export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
    if (url.pathname === "/__boot") {
      return new Response(JSON.stringify({ ok: true, boot: "entrypoint", service: "ZERYNX Config Engine v2" }), { headers });
    }
    if (url.pathname === "/api/v1/health") {
      if (!env.DB) return new Response(JSON.stringify({ ok: false, error: "DATABASE_NOT_CONFIGURED" }), { status: 503, headers });
      try {
        await env.DB.prepare("SELECT 1 AS ok").first();
        const tables = await env.DB.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table'").first();
        return new Response(JSON.stringify({ ok: true, database: "connected", schema: Number(tables?.n || 0) > 0 ? "migrations_applied" : "empty" }), { headers });
      } catch {
        return new Response(JSON.stringify({ ok: false, database: "unavailable" }), { status: 503, headers });
      }
    }
    return new Response(JSON.stringify({ ok: true, service: "ZERYNX Config Engine v2", status: "edge-online" }), { headers });
  }
};
