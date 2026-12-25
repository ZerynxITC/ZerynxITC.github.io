export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    return new Response(JSON.stringify({
      ok: true,
      role: "core-smoke",
      path: url.pathname,
      method: request.method,
      timestamp: new Date().toISOString()
    }), {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store"
      }
    });
  }
};
