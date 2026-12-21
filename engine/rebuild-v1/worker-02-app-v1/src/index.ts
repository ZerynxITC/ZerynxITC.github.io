import app from "../../../src/app.ts";

export default {
  async fetch(request: Request, env: Parameters<typeof app.fetch>[1], ctx: Parameters<typeof app.fetch>[2]): Promise<Response> {
    return app.fetch(request, env, ctx);
  }
};
