// Minimal Cloudflare entrypoint. Keep boot and database health independent from the full engine graph.
interface Env { DB?: D1Database; }
function reply(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}
export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (request.method === "GET" && path === "/__boot") {
      return reply({ ok: true, boot: "entrypoint", engine: "isolated" });
    }
    if (request.method === "GET" && path === "/__ping") {
      return reply({ ok: true, probe: "edge-rtt", timestamp: Date.now() });
    }
    if (request.method === "GET" && path === "/api/v1/health") {
      if (!env.DB) return reply({ ok: false, status: "database_binding_missing" }, 503);
      try {
        await env.DB.prepare("SELECT 1 AS ok").first();
        return reply({ ok: true, status: "ready", timestamp: new Date().toISOString() });
      } catch (error) {
        return reply({ ok: false, status: "database_query_failed", detail: error instanceof Error ? error.message : String(error) }, 503);
      }
    }
    try {
      const app = await import("./app");
      return await app.default.fetch(request, env as never, _ctx);
    } catch (error) {
      const detail = error instanceof Error ? error.stack || error.message : String(error);
      console.error("ZERYNX_APPLICATION_MODULE_LOAD_FAILURE", detail);
      return reply({ ok: false, error: "ENGINE_MODULE_LOAD_FAILED", detail: String(detail).slice(0, 4000) }, 503);
    }
  },
  async scheduled(_controller: ScheduledController, _env: Env, _ctx: ExecutionContext): Promise<void> {
    // The full engine scheduler is temporarily isolated until the application module is verified.
  }
};
