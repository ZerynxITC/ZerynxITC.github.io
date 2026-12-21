import { buildTransportConfigs, buildTrojanConfigs } from "../../../src/config-generator.ts";

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method !== "GET" || url.pathname !== "/__module-check") {
      return Response.json({ ok: false, error: "NOT_FOUND" }, { status: 404 });
    }
    return Response.json({
      ok: true,
      worker: "zerynx-config-v1",
      exports: ["buildTransportConfigs", "buildTrojanConfigs"]
    });
  }
};

export { buildTransportConfigs, buildTrojanConfigs };
