import { parseVlessRequest, isAllowedVlessDestination } from "../../../src/vless-protocol.ts";
import { parseTrojanRequest } from "../../../src/trojan-protocol.ts";

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method !== "GET" || url.pathname !== "/__module-check") {
      return Response.json({ ok: false, error: "NOT_FOUND" }, { status: 404 });
    }
    return Response.json({
      ok: true,
      worker: "zerynx-protocol-v1",
      exports: ["parseVlessRequest", "isAllowedVlessDestination", "parseTrojanRequest"]
    });
  }
};

export { parseVlessRequest, isAllowedVlessDestination, parseTrojanRequest };
