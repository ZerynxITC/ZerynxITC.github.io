interface Env {
  CORE: Fetcher;
}

/**
 * Public edge entrypoint for a backup hostname.
 * Keep this Worker intentionally tiny: the canonical engine owns D1/KV,
 * subscriptions, protocol handling and authorization. A Service Binding
 * forwards HTTP and WebSocket requests without a public self-fetch.
 */
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (!env.CORE) {
      return new Response("Gateway temporarily unavailable", {
        status: 503,
        headers: { "cache-control": "no-store" }
      });
    }

    try {
      return await env.CORE.fetch(request);
    } catch (error) {
      console.error(
        "ZERYNX_EDGE_GATEWAY_FORWARD_FAILURE",
        error instanceof Error ? error.message : "unknown"
      );
      return new Response("Gateway temporarily unavailable", {
        status: 502,
        headers: { "cache-control": "no-store" }
      });
    }
  }
};
