interface Env { DB?: D1Database; RATE_LIMIT?: KVNamespace; BOT_STATE?: KVNamespace; }

export default {
  async fetch(): Promise<Response> {
    const body = JSON.stringify({
      boot: true,
      d1_binding: true,
      rate_limit_kv: true,
      bot_state_kv: true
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
