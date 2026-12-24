import { dispatchCoreRequest } from "./core-runtime";
import type { CoreEnv } from "./core-runtime";

export default {
  fetch(request: Request, env: CoreEnv, ctx: ExecutionContext): Promise<Response> {
    return dispatchCoreRequest(request, env, ctx);
  }
};
