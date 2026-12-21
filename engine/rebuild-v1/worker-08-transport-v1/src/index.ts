import { connectOnce } from "../../../src/tcp-optimizer.ts";
import { selectProfileEndpoint } from "../../../src/endpoint-selector.ts";
import { getTransportProfile, getPrimaryTransportProfile } from "../../../src/transport-profiles.ts";

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method !== "GET" || url.pathname !== "/__module-check") {
      return Response.json({ ok: false, error: "NOT_FOUND" }, { status: 404 });
    }
    return Response.json({ ok: true, worker: "zerynx-transport-v1" });
  }
};
export { connectOnce, selectProfileEndpoint, getTransportProfile, getPrimaryTransportProfile };
