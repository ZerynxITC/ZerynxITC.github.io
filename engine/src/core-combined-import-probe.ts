import app from "./app.ts";
import { dispatchCoreRequest } from "./core-runtime.ts";

export default {
  async fetch(): Promise<Response> {
    return new Response(JSON.stringify({
      ok: true,
      app_fetch: typeof app.fetch,
      dispatcher: typeof dispatchCoreRequest
    }), { headers: { "content-type": "application/json" } });
  }
};
