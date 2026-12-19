interface Env {
  DB?: D1Database;
  RATE_LIMIT?: KVNamespace;
  BOT_STATE?: KVNamespace;
}

export default {
  async fetch(_request: Request, env: Env): Promise<Response> {
    let socketsModule: "ready" | "failed" = "failed";
    let socketError: string | null = null;
    try {
      const sockets = await import("cloudflare:sockets");
      if (typeof sockets.connect !== "function") throw new Error("CONNECT_EXPORT_MISSING");
      socketsModule = "ready";
    } catch (error) {
      socketError = error instanceof Error ? error.message : String(error);
    }

    const bindings = {
      d1_binding: !!env.DB,
      rate_limit_kv: !!env.RATE_LIMIT,
      bot_state_kv: !!env.BOT_STATE
    };
    const ok = Object.values(bindings).every(Boolean) && socketsModule === "ready";
    return Response.json({
      boot: true,
      ...bindings,
      sockets_module: socketsModule,
      ...(socketError ? { socket_error: socketError.slice(0, 500) } : {})
    }, {
      status: ok ? 200 : 503,
      headers: { "cache-control": "no-store" }
    });
  }
};
