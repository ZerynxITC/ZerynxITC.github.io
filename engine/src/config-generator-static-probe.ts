import { buildTransportConfigs, buildTrojanConfigs } from "./config-generator";
export default {
  async fetch(): Promise<Response> {
    return Response.json({ ok: true, vless_type: typeof buildTransportConfigs, trojan_type: typeof buildTrojanConfigs });
  }
};
