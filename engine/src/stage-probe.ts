export default {
  async fetch(_request: Request, env: { DB?: D1Database; RATE_LIMIT?: KVNamespace; BOT_STATE?: KVNamespace }): Promise<Response> {
    return Response.json({
      stage: "minimal-runtime",
      ready: true,
      bindings: { d1: !!env.DB, rate_limit: !!env.RATE_LIMIT, bot_state: !!env.BOT_STATE },
      timestamp: new Date().toISOString()
    }, { headers: { "cache-control": "no-store" } });
  }
};
