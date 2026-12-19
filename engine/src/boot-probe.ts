interface Env { DB?: D1Database; RATE_LIMIT?: KVNamespace; BOT_STATE?: KVNamespace; }

export default {
  async fetch(_request: Request, env: Env): Promise<Response> {
    const body = JSON.stringify({
      boot: true,
      d1_binding: !!env.DB,
      rate_limit_kv: !!env.RATE_LIMIT,
      bot_state_kv: !!env.BOT_STATE
    });
    return new Response(body, {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store"
      }
    });
  }
};
