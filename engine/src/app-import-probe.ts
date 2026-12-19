// Diagnostic entrypoint: statically import the exact production application module.
import application from "./app";

export default {
  async fetch(request: Request, env: unknown, ctx: ExecutionContext): Promise<Response> {
    try {
      return await application.fetch(request, env as never, ctx);
    } catch (error) {
      const value = error instanceof Error
        ? { name: error.name, message: error.message, stack: error.stack || "" }
        : { name: "UnknownError", message: String(error), stack: "" };
      console.error("ZERYNX_APP_FETCH_FAILURE", JSON.stringify(value));
      return Response.json({ ok: false, diagnostic: "APP_FETCH_FAILURE", ...value }, {
        status: 500,
        headers: { "cache-control": "no-store" }
      });
    }
  }
};
