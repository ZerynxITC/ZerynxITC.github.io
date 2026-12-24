// Static application linkage is intentional. The dynamic-import Worker path
// reproducibly returned Cloudflare 1101, while static app.fetch probes returned 200.
// Runtime/health dispatch remains in core-runtime.ts and does not call app.fetch.
import app from "./app";
import { dispatchCoreRequest } from "./core-runtime";
import type { CoreEnv } from "./core-runtime";

export { dispatchCoreRequest } from "./core-runtime";

export default {
  fetch(request: Request, env: CoreEnv, ctx: ExecutionContext): Promise<Response> {
    return dispatchCoreRequest(request, env, ctx, async () => ({
      default: app
    }) as never);
  }
};
