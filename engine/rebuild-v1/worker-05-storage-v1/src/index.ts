import { probeD1 } from "../../../src/d1-health.ts";

interface Env { DB?: Parameters<typeof probeD1>[0]; }

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/") {
      return Response.json({ ok: true, worker: "zerynx-storage-v1", stage: "storage" });
    }
    if (request.method === "GET" && url.pathname === "/health") return probeD1(env.DB);
    return Response.json({ ok: false, error: "NOT_FOUND" }, { status: 404 });
  }
};

export { probeD1 };
