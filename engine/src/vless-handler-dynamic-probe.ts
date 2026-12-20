export default {
  async fetch(): Promise<Response> {
    try {
      const module = await import("./vless-handler");
      return Response.json({ ok: true, handler_type: typeof module.handleVlessWebSocket });
    } catch (error) {
      return Response.json({
        ok: false,
        name: error instanceof Error ? error.name : "UnknownError",
        message: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined
      }, { status: 500 });
    }
  }
};
