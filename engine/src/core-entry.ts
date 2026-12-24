import app from "./app";
import { dispatchCoreRequest, type CoreEnv } from "./core-runtime";

const APP_MODULE = { default: app };

export default {
  async fetch(request: Request, env: CoreEnv, ctx: ExecutionContext): Promise<Response> {
    const pathname = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
    const isGet = request.method === "GET";
    const isIndependentHealth = isGet && (
      pathname === "/__runtime" ||
      pathname === "/__config" ||
      pathname.startsWith("/__probe/") ||
      pathname === "/" ||
      pathname === "/health" ||
      pathname === "/api/v1/health"
    );

    // Keep diagnostic and health requests independent of the application module argument.
    if (isIndependentHealth) {
      return dispatchCoreRequest(request, env, ctx);
    }
    return dispatchCoreRequest(request, env, ctx, APP_MODULE);
  }
};
