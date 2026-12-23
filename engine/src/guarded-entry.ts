// Minimal Worker entrypoint. Keep liveness independent from all application
// imports and avoid runtime helpers in the boot path.
export default {
  async fetch(request: Request, env: any, ctx: any): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/__boot") {
      return new Response(
        '{"ok":true,"status":"entrypoint_ready","application":"ZERYNX CORE i7","guarded_entry_ready":true,"app_module_loaded":false,"scope":"entrypoint_only","health_endpoint":"/health"}',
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
      const detail = error instanceof Error
        ? { name: error.name, message: error.message, stack: error.stack || "" }
        : { name: "UnknownError", message: String(error), stack: "" };
      console.error("ZERYNX_GUARDED_BOOT_FAILURE", JSON.stringify(detail));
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
