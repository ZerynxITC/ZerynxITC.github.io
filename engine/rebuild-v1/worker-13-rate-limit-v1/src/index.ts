import { enforceRateLimit } from "../../../src/rate-limit.ts";
export default {
  async fetch(request: Request, env: { DB?: Parameters<typeof enforceRateLimit>[1]["DB"] }): Promise<Response> {
    if (new URL(request.url).pathname !== "/check") return Response.json({ ok: false, error: "NOT_FOUND" }, { status: 404 });
    return await enforceRateLimit(request, env, "probe", 3, 60) || Response.json({ ok: true });
  }
};
export { enforceRateLimit };
