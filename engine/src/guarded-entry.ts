// Keep the initial Worker shell independent from application imports.
// The shell endpoint is liveness only; /__app-boot and /api/v1/ping exercise
// the real application module and must never report shell-only readiness.
const JSON_HEADERS = {
  "cache-control": "no-store",
  "content-type": "application/json; charset=utf-8"
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

export default {
  async fetch(request: Request, env: any, ctx: any): Promise<Response> {
    let stage = "request_parse";
    let path = "/";
    try {
      const url = new URL(request.url);
      path = url.pathname;

      if (request.method === "GET" && (path === "/" || path === "/__boot")) {
        return json({
          ok: true,
          status: "shell_ready",
          application: "ZERYNX Config Engine",
          guarded_entry_ready: true,
          app_module_loaded: false
        });
      }

      stage = "app_module_import";
      const module = await import("./app.ts");
      const worker = module.default;
      if (!worker || typeof worker.fetch !== "function") {
        throw new Error("APP_DEFAULT_FETCH_HANDLER_MISSING");
      }

      if (request.method === "GET" && path === "/__app-boot") {
        return json({
          ok: true,
          status: "application_ready",
          app_module_loaded: true,
          fetch_handler: "available"
        });
      }

      stage = "app_request_dispatch";
      return await worker.fetch(request, env, ctx);
    } catch (error) {
      const details = error instanceof Error
        ? {
            name: error.name,
            message: error.message,
            stack: error.stack || ""
          }
        : { name: "UnknownError", message: String(error), stack: "" };
      console.error("ZERYNX_GUARDED_BOOT_FAILURE", JSON.stringify({
        stage,
        path,
        ...details
      }));
      return json({
        ok: false,
        status: "degraded",
        error: stage === "app_module_import" ? "ENGINE_BOOT_FAILURE" : "ENGINE_REQUEST_FAILURE",
        stage,
        message: stage === "app_module_import"
          ? "The application module could not start."
          : "The application request could not be completed."
      }, 503);
    }
  }
};
