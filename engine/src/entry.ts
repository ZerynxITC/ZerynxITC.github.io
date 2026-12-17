export default {
  async fetch(request: Request, env: unknown, ctx: unknown): Promise<Response> {
    try {
      console.log("ZERYNX_ENTRY_RECEIVED", request.method, request.url);
      if (typeof request.url === "string" && request.url.includes("/__boot")) {
        return new Response(JSON.stringify({ ok: true, boot: "entrypoint", app: "ZERYNX Config Engine" }), {
          headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
        });
      }
      const url = new URL(request.url);
      const path = url.pathname.replace(/\/+$/, "") || "/";
      const engine = await import("./index");
      return await engine.default.fetch(request, env as never, ctx as never);
    } catch (error) {
      const detail = error instanceof Error
        ? { name: error.name, message: error.message, stack: error.stack }
        : { message: String(error) };
      console.error("ZERYNX_ENTRY_FAILURE", JSON.stringify(detail));
      return new Response(JSON.stringify({ ok: false, error: "ENTRY_FAILURE", detail }), {
        status: 500,
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
      });
    }
  }
};
