// Guarded Worker entrypoint inspired by MiLi-Bot's 1101 recovery pattern.
// Load the application lazily so module-evaluation failures are logged and
// returned as a controlled diagnostic response instead of an opaque 1101.
// Type-only references preserve the app's exact Worker environment/context
// contracts without creating a static runtime import of the application graph.
type AppWorker = typeof import("./app").default;
type WorkerEnv = Parameters<AppWorker["fetch"]>[1];
type WorkerExecutionContext = Parameters<AppWorker["fetch"]>[2];

function json(data: unknown, status = 200): Response {
  return Response.json(data, {
    status,
    headers: {
      "cache-control": "no-store",
      "content-type": "application/json; charset=utf-8"
    }
  });
}

function describeError(error: unknown): { name: string; message: string; stack: string } {
  if (error instanceof Error) {
    return {
      name: error.name || "Error",
      message: error.message || "Unknown application boot error",
      stack: error.stack || ""
    };
  }
  return { name: "UnknownError", message: String(error), stack: "" };
}

async function loadApp(): Promise<AppWorker> {
  const module = await import("./app");
  const worker = module.default as AppWorker | undefined;
  if (!worker || typeof worker.fetch !== "function") {
    throw new Error("APP_DEFAULT_FETCH_HANDLER_MISSING");
  }
  return worker;
}

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: WorkerExecutionContext): Promise<Response> {
    const requestId = crypto.randomUUID();
    try {
      const worker = await loadApp();
      const url = new URL(request.url);
      if (url.pathname === "/__boot") {
        return json({
          ok: true,
          status: "ready",
          application: "ZERYNX Config Engine",
          app_module_loaded: true,
          request_id: requestId
        });
      }
      return await worker.fetch(request, env, ctx);
    } catch (error) {
      const detail = describeError(error);
      console.error("ZERYNX_GUARDED_BOOT_FAILURE", JSON.stringify({
        request_id: requestId,
        name: detail.name,
        message: detail.message,
        stack: detail.stack
      }));
      return json({
        ok: false,
        error: "ENGINE_BOOT_FAILURE",
        message: "The application module could not start. The failure was captured for diagnosis.",
        request_id: requestId
      }, 503);
    }
  }
};
