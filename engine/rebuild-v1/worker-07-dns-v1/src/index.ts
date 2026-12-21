import { resolveWorkerIPv4s, isPublicIPv4 } from "../../../src/dns-resolver.ts";

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method !== "GET" || url.pathname !== "/__module-check") {
      return Response.json({ ok: false, error: "NOT_FOUND" }, { status: 404 });
    }
    return Response.json({ ok: true, worker: "zerynx-dns-v1", resolver: "workers.dev IPv4 only" });
  }
};
export { resolveWorkerIPv4s, isPublicIPv4 };
