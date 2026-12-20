// Guarded Worker entrypoint: isolate application boot and keep the error
// handler independent of optional convenience APIs in the runtime.
type AppWorker = typeof import("./app").default;
type WorkerEnv = Parameters<AppWorker["fetch"]>[1];
type WorkerExecutionContext = Parameters<AppWorker["fetch"]>[2];

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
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
    let requestId = "zrx-" + Date.now().toString(36);
    try {
      // Keep every operation, including request-ID generation, inside the guard.
      requestId = globalThis.crypto?.randomUUID?.() ?? requestId;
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
      try {
        console.error("ZERYNX_GUARDED_BOOT_FAILURE", JSON.stringify({
          request_id: requestId,
          name: detail.name,
          message: detail.message,
          stack: detail.stack
        }));
      } catch {
        // Logging must never turn a recoverable boot error into an uncaught exception.
      }
      return json({
        ok: false,
        error: "ENGINE_BOOT_FAILURE",
        message: "The application module could not start. The failure was captured for diagnosis.",
        request_id: requestId
      }, 503);
    }
  }
};
