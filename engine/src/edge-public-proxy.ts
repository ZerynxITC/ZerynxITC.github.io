const CORE_ORIGIN = "https://zerynx-engine-prod-v2.dna-dna2028.workers.dev";

export default {
  async fetch(request: Request): Promise<Response> {
    try {
      const incoming = new URL(request.url);
      const target = new URL(CORE_ORIGIN);
      target.pathname = incoming.pathname;
      target.search = incoming.search;

      const headers = new Headers(request.headers);
      headers.delete("host");
      headers.delete("content-length");

      const init: RequestInit = {
        method: request.method,
        headers,
        redirect: "manual"
      };

      if (request.method !== "GET" && request.method !== "HEAD") {
        init.body = request.body;
      }

      const upstreamRequest = new Request(target.toString(), init);
      return await fetch(upstreamRequest);
    } catch (error) {
      console.error("ZERYNX_EDGE_PROXY_FAILURE", error instanceof Error ? error.stack : String(error));
      return new Response(JSON.stringify({ ok: false, error: "UPSTREAM_UNAVAILABLE" }), {
        status: 502,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store"
        }
      });
    }
  }
};

// Recovery verification trigger: reconcile Core's existing D1 edge routes to the replacement gateways.
