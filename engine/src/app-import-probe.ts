// Diagnostic entrypoint: dynamically load the exact production application module
// inside fetch so module-evaluation failures are returned as structured diagnostics.
export default {
  async fetch(request: Request, env: unknown, ctx: ExecutionContext): Promise<Response> {
    try {
      const loaded = await import("./app");
      const application = loaded.default;
      if (!application || typeof application.fetch !== "function") {
        return Response.json({ ok: false, diagnostic: "APP_EXPORT_INVALID" }, {
          status: 500,
          headers: { "cache-control": "no-store" }
        });
      }
      return await application.fetch(request, env as never, ctx);
    } catch (error) {
      const value = error instanceof Error
        ? { name: error.name, message: error.message, stack: error.stack || "" }
        : { name: "UnknownError", message: String(error), stack: "" };
      console.error("ZERYNX_APP_MODULE_LOAD_FAILURE", JSON.stringify(value));
      return Response.json({ ok: false, diagnostic: "APP_MODULE_LOAD_FAILURE", ...value }, {
        status: 500,
        headers: { "cache-control": "no-store" }
      });
    }
  },
  async scheduled(controller: ScheduledController, env: unknown, ctx: ExecutionContext): Promise<void> {
    try {
      const application = await import("./app");
      if (typeof application.default.scheduled !== "function") {
        throw new Error("APP_SCHEDULED_HANDLER_MISSING");
      }
      await application.default.scheduled(controller, env as never, ctx);
    } catch (error) {
      console.error("ZERYNX_APP_SCHEDULED_FORWARD_FAILURE", error instanceof Error ? error.stack : String(error));
      throw error;
    }
  }
};
