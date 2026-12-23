// Thin Core entrypoint: keep the module boot path small and guard application
// module evaluation and handler failures against uncaught Worker exceptions.
import { probeD1, probeD1Table } from "./d1-health.ts";
import { probeKVBindings } from "./kv-health.ts";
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

async function directCoreHealth(env: AppEnv): Promise<Response> {
  try {
    const results = await Promise.allSettled([
      probeD1(env.DB),
      probeD1Table(env.RADAR_DB, "radar_results"),
      probeD1Table(env.TELEMETRY_DB, "recovery_attempts"),
      probeKVBindings(env.RATE_LIMIT, env.BOT_STATE)
    ]);
    const mainResponse = results[0].status === "fulfilled" ? results[0].value : null;
    const mainPayload = mainResponse
      ? await mainResponse.json().catch(() => null) as { ok?: unknown } | null
      : null;
    const databases = {
      main: mainResponse?.ok === true && mainPayload?.ok === true,
      radar: results[1].status === "fulfilled" && results[1].value === true,
      telemetry: results[2].status === "fulfilled" && results[2].value === true
    };
    const kvResult = results[3].status === "fulfilled" ? results[3].value : null;
    const kv = {
      rate_limit: kvResult?.rate_limit === true,
      bot_state: kvResult?.bot_state === true
    };
    const ok = databases.main && databases.radar && databases.telemetry && kv.rate_limit && kv.bot_state;
    return Response.json({
      ok, role: "core", core_id: env.CORE_ID || null,
      status: ok ? "ready" : "temporarily_unavailable", databases, kv
    }, { status: ok ? 200 : 503, headers: NO_STORE });
  } catch (error) {
    console.error("ZERYNX_CORE_DIRECT_HEALTH_FAILURE", error instanceof Error ? error.message : "unknown");
    return Response.json({ ok: false, role: "core", core_id: env.CORE_ID || null,
      error: "CORE_HEALTH_UNAVAILABLE" }, { status: 503, headers: NO_STORE });
  }
}

export async function dispatchCoreRequest(
  request: Request,
  env: AppEnv,
  ctx: AppContext,
  loadApp: AppLoader = () => import("./app.ts"),
  healthTimeoutMs = DEFAULT_HEALTH_TIMEOUT_MS
): Promise<Response> {
  try {
    const pathname = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
    const isHealthRequest = request.method === "GET" &&
      (pathname === "/" || pathname === "/health" || pathname === "/api/v1/health");

    const runApplication = async (): Promise<Response> => {
      // Keep the large application module out of the Core entrypoint's static
      // evaluation path. Both import and handler errors are caught below.
      const app = await loadApp();
      return await app.default.fetch(request, env, ctx);
    };

    // Keep health routing independent from the lazily-loaded application bundle.
    // This gives the Coordinator a deterministic Core endpoint even if app module
    // evaluation or route registration is delayed or unavailable.
    if (isHealthRequest) return await directCoreHealth(env);
    return await runApplication();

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
