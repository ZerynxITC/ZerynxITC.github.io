import app from "./app";

export default {
  async fetch(): Promise<Response> {
    const env = {
      ALLOWED_ORIGINS: "https://zerynxitc.github.io",
      DB: {
        prepare() {
          return { first: async () => ({ ok: 1 }) };
        }
      }
    } as never;
    const ctx = { waitUntil() {} } as never;
    const check = async (path: string) => {
      try {
        const response = await app.fetch(new Request("https://probe.invalid" + path), env, ctx);
        const body = await response.text();
        return { status: response.status, body: body.slice(0, 500) };
      } catch (error) {
        return {
          error: error instanceof Error ? error.name : "UnknownError",
          message: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack?.slice(0, 1200) : undefined
        };
      }
    };
    const root = await check("/");
    const health = await check("/api/v1/health");
    return Response.json({ ok: true, root, health });
  }
};
