import app from "./app";

export default {
  async fetch(_request: Request): Promise<Response> {
    return Response.json({
      ok: true,
      app_module_loaded: typeof app.fetch === "function",
    }, {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  },
};
