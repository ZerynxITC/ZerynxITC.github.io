// Minimal Worker entrypoint. Keep liveness independent from all application
// imports and avoid runtime helpers in the boot path.
export default {
  async fetch(request: Request, env: any, ctx: any): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/__boot")) {
      return new Response(
        '{"ok":true,"status":"ready","application":"ZERYNX Config Engine","guarded_entry_ready":true,"app_module_loaded":false}',
        {
          status: 200,
          headers: {
            "cache-control": "no-store",
            "content-type": "application/json; charset=utf-8"
          }
        }
      );
    }
    try {
      const module = await import("./app");
      const worker = module.default;
      if (!worker || typeof worker.fetch !== "function") {
        throw new Error("APP_DEFAULT_FETCH_HANDLER_MISSING");
      }
      return await worker.fetch(request, env, ctx);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error("ZERYNX_GUARDED_BOOT_FAILURE", message);
      return new Response(
        '{"ok":false,"error":"ENGINE_BOOT_FAILURE","message":"The application module could not start."}',
        {
          status: 503,
          headers: {
            "cache-control": "no-store",
            "content-type": "application/json; charset=utf-8"
          }
        }
      );
    }
  }
};
