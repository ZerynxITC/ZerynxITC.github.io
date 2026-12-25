export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/health")) {
      return Response.json({
        ok: true,
        role: "runtime-canary",
        build: "new-account-canary-v1",
        timestamp: new Date().toISOString()
      }, { headers: { "cache-control": "no-store" } });
    }
    return Response.json({ ok: false, error: "NOT_FOUND" }, { status: 404 });
  }
};
