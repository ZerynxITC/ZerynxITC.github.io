// Thin, statically-loaded Core entrypoint. The feature-rich application is
// imported only inside the guarded request path so module-evaluation failures
// cannot escape as an uncaught Worker exception (1101).
type AppModule = typeof import("./app.ts");
type AppEnv = Parameters<AppModule["default"]["fetch"]>[1];
type AppContext = Parameters<AppModule["default"]["fetch"]>[2];
type AppLoader = () => Promise<AppModule>;

export async function dispatchCoreRequest(
  request: Request,
  env: AppEnv,
  ctx: AppContext,
  loadApp: AppLoader = () => import("./app.ts")
): Promise<Response> {
  try {
    const app = await loadApp();
    return await app.default.fetch(request, env, ctx);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const stack = error instanceof Error ? error.stack : undefined;
    console.error("ZERYNX_CORE_RUNTIME_CAUGHT", JSON.stringify({
      core_id: env.CORE_ID || null,
      message: message.slice(0, 300),
      stack: stack?.slice(0, 4000) || null
    }));
    return Response.json({
      ok: false,
      role: "core",
      core_id: env.CORE_ID || null,
      error: "CORE_RUNTIME_UNAVAILABLE"
    }, {
      status: 503,
      headers: { "cache-control": "no-store" }
    });
  }
}

export default {
  fetch(request: Request, env: AppEnv, ctx: AppContext): Promise<Response> {
    return dispatchCoreRequest(request, env, ctx);
  }
};
