import app from "./app";
import { dispatchCoreRequest } from "./core-runtime";

export default {
  async fetch(): Promise<Response> {
    return new Response(JSON.stringify({ ok: true, app_fetch: typeof app.fetch, dispatcher: typeof dispatchCoreRequest });
  }
};
