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
    const app = await loadApp();
    const pathname = new URL(request.url).pathname.replace(/\\/+$/, "") || "/";
    const isHealthRequest = request.method === "GET" &&
      (pathname === "/" || pathname === "/health" || pathname === "/api/v1/health");

    if (!isHealthRequest) return await app.default.fetch(request, env, ctx);

    // D1 or a downstream health handler must not leave the health request
    // pending forever. Return a controlled 503 before the Workers runtime
    // classifies a never-resolving request as a 1101 exception.
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        app.default.fetch(request, env, ctx),
        new Promise<Response>(resolve => {
          timer = setTimeout(() => resolve(healthTimeoutResponse(env.CORE_ID || null, healthTimeoutMs)), healthTimeoutMs);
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
