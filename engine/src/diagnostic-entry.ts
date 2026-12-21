export default {
  async fetch(request: Request, env: any, ctx: ExecutionContext): Promise<Response> {
    try {
      const application = await import("./app");
      const url = new URL(request.url);
      if (url.pathname === "/__bindings") {
        return new Response(JSON.stringify({
          ok: true,
          bindings: { DB: !!env.DB, RATE_LIMIT: !!env.RATE_LIMIT, BOT_STATE: !!env.BOT_STATE }
        }), {
          status: 200,
          headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
        });
      }
      return await application.default.fetch(request, env, ctx);
    } catch (error) {
      const details = error instanceof Error
        ? { name: error.name, message: error.message, stack: error.stack || "" }
        : { error: String(error) };
      console.error("ZERYNX_APP_IMPORT_FAILURE", details);
      return new Response(JSON.stringify({ ok: false, error: "APP_IMPORT_FAILURE", details }), {
        status: 500,
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
      });
    }
  }
};
