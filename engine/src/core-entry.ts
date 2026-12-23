// Thin Core entrypoint: keep the module boot path small and guard application
// module evaluation and handler failures against uncaught Worker exceptions.
type AppModule = typeof import("./app.ts");
type AppEnv = Parameters<AppModule["default"]["fetch"]>[1];
type AppContext = Parameters<AppModule["default"]["fetch"]>[2];
type AppLoader = () => Promise<AppModule>;

const DEFAULT_HEALTH_TIMEOUT_MS = 8_000;
const NO_STORE = { "cache-control": "no-store" };

function healthTimeoutResponse(coreId: string | null, timeoutMs: number): Response {
  return Response.json({
    ok: false,
    role: "core",
    core_id: coreId,
    error: "CORE_HEALTH_TIMEOUT",
    timeout_ms: timeoutMs
  }, { status: 503, headers: NO_STORE });
}

export async function dispatchCoreRequest(
  request: Request,
  env: AppEnv,
  ctx: AppContext,
  loadApp: AppLoader = () => import("./app.ts"),
  healthTimeoutMs = DEFAULT_HEALTH_TIMEOUT_MS
): Promise<Response> {
  try {
    const pathname = new URL(request.url).pathname.replace(/\\/+$/, "") || "/";
    const isHealthRequest = request.method === "GET" &&
      (pathname === "/" || pathname === "/health" || pathname === "/api/v1/health");

    const runApplication = async (): Promise<Response> => {
      // Keep the large application module out of the Core entrypoint's static
      // evaluation path. Both import and handler errors are caught below.
      const app = await loadApp();
      return await app.default.fetch(request, env, ctx);
    };

    if (!isHealthRequest) return await runApplication();

    // Bound the complete health path, including dynamic module loading and D1
    // health queries. A stalled import or handler becomes a diagnosable 503.
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        runApplication(),
        new Promise<Response>(resolve => {
          timer = setTimeout(() => resolve(
            healthTimeoutResponse(env.CORE_ID || null, healthTimeoutMs)
          ), healthTimeoutMs);
        })
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const stack = error instanceof Error ? error.stack : undefined;
    try {
      console.error("ZERYNX_CORE_RUNTIME_CAUGHT", JSON.stringify({
        core_id: env.CORE_ID || null,
        message: message.slice(0, 300),
        stack: stack?.slice(0, 4000) || null
      }));
    } catch { /* Logging must never rethrow into the Workers runtime. */ }
    return Response.json({
      ok: false,
      role: "core",
      core_id: env.CORE_ID || null,
      error: "CORE_RUNTIME_UNAVAILABLE"
    }, {
      status: 503,
      headers: NO_STORE
    });
  }
}

export default {
  fetch(request: Request, env: AppEnv, ctx: AppContext): Promise<Response> {
    return dispatchCoreRequest(request, env, ctx);
  }
};
