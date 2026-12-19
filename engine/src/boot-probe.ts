interface Env { DB?: D1Database; RATE_LIMIT?: KVNamespace; BOT_STATE?: KVNamespace; }
export default {
  async fetch(_request: Request, env: Env): Promise<Response> {
    const checks: Record<string, unknown> = { boot: true, d1_binding: !!env.DB, rate_limit_kv: !!env.RATE_LIMIT, bot_state_kv: !!env.BOT_STATE };
    try { if (env.DB) checks.d1_query = await env.DB.prepare("SELECT 1 AS ok").first(); } catch (e) { checks.d1_error = e instanceof Error ? e.message : String(e); }
    try { if (env.RATE_LIMIT) { await env.RATE_LIMIT.put("__probe", "ok", { expirationTtl: 60 }); checks.rate_limit_write = await env.RATE_LIMIT.get("__probe"); } } catch (e) { checks.rate_limit_error = e instanceof Error ? e.message : String(e); }
    try { if (env.BOT_STATE) { await env.BOT_STATE.put("__probe", "ok", { expirationTtl: 60 }); checks.bot_state_write = await env.BOT_STATE.get("__probe"); } } catch (e) { checks.bot_state_error = e instanceof Error ? e.message : String(e); }
    return Response.json(checks, { headers: { "cache-control": "no-store" } });
  }
};
