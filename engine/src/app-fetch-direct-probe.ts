import app from "./app";

export default {
  async fetch(request: Request, env: unknown, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const targetPath = url.searchParams.get("path") || "/";
    const innerRequest = new Request("https://probe.invalid" + targetPath, { method: "GET" });
    return app.fetch(innerRequest, env as never, ctx);
  }
};
