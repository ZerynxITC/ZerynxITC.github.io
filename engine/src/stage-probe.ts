export default {
  async fetch(_request: Request, env: { DB?: D1Database; RATE_LIMIT?: KVNamespace; BOT_STATE?: KVNamespace }): Promise<Response> {
    const body = JSON.stringify({
      stage: "minimal-runtime",
      ready: true,
      bindings: { d1: !!env.DB, rate_limit: !!env.RATE_LIMIT, bot_state: !!env.BOT_STATE },
      timestamp: new Date().toISOString()
    });
    return new Response(body, {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
    });
  }
};

// Trigger refreshed account/subdomain diagnostics.
