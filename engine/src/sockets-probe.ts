export default {
  async fetch(): Promise<Response> {
    try {
      // Match the production application's lazy loading path: the sockets
      // runtime module is imported only when a connectivity route is invoked.
      const { connect } = await import("cloudflare:sockets");
      return Response.json({ ok: true, boot: "sockets-module", connect_type: typeof connect });
    } catch (error) {
      return Response.json({
        ok: false,
        error: error instanceof Error ? error.message : "SOCKETS_IMPORT_FAILED"
      }, { status: 500 });
    }
  }
};
