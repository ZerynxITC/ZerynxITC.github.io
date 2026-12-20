import app from "./app";

export default {
  async fetch(request: Request, env: Record<string, unknown>, ctx: ExecutionContext): Promise<Response> {
    try {
      const url = new URL(request.url);
      const response = await app.fetch(request, env as never, ctx);
      const headers = new Headers(response.headers);
      headers.set("x-zerynx-diagnostic", "app-fetch-delegated");
      return new Response(response.body, { status: response.status, headers });
    } catch (error) {
      console.error("ZERYNX_DIAGNOSTIC_APP_FETCH_FAILURE", error instanceof Error ? error.stack : String(error));
      return Response.json({
        ok: false,
        error: "DIAGNOSTIC_APP_FETCH_FAILURE",
        message: error instanceof Error ? error.message : String(error),
        path: new URL(request.url).pathname,
      }, { status: 500, headers: { "cache-control": "no-store" } });
    }
  },
};
