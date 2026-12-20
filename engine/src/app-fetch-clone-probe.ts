import app from "./app";

export default {
  async fetch(request: Request, env: unknown, ctx: ExecutionContext): Promise<Response> {
    const clonedRequest = new Request(request.url, request);
    return app.fetch(clonedRequest, env as never, ctx);
  }
};
