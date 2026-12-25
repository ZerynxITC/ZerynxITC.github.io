import { dispatchCoreRequest, type CoreEnv } from "./core-runtime";

const NO_STORE_JSON = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store"
};

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}

export default {
  async fetch(request: Request, env: CoreEnv, ctx: ExecutionContext): Promise<Response> {
    const pathname = new URL(request.url).pathname.replace(/\\/+$/, "") || "/";
    const isGet = request.method === "GET";
    const isIndependentHealth = isGet && (
      pathname === "/__runtime" ||
      pathname === "/__config" ||
      pathname.startsWith("/__probe/") ||
      pathname === "/" ||
      pathname === "/health" ||
      pathname === "/api/v1/health"
    );

    // Health and binding probes must not evaluate the application module.
    if (isIndependentHealth) {
      return dispatchCoreRequest(request, env, ctx);
    }

    // Load the app only for application requests. A module-load exception is
    // converted into a diagnosable 503 instead of taking down the whole Worker
    // and making even independent health endpoints return Cloudflare 1101.
    try {
      const appModule = await import("./app");
      return await dispatchCoreRequest(request, env, ctx, appModule);
    } catch (error) {
      const name = errorName(error);
      try {
        console.error("ZERYNX_CORE_APP_LOAD_FAILED", JSON.stringify({
          core_id: env.CORE_ID || null,
          error_name: name,
          message: error instanceof Error ? error.message.slice(0, 300) : "unknown",
          stack: error instanceof Error ? error.stack?.slice(0, 4000) || null : null
        }));
      } catch {
        // Logging must not turn a handled application load failure into 1101.
      }
      return new Response(JSON.stringify({
        ok: false,
        role: "core",
        core_id: env.CORE_ID || null,
        error: "CORE_APP_LOAD_FAILED",
        error_name: name
      }), { status: 503, headers: NO_STORE_JSON });
    }
  }
};
