import { isAllowedVlessDestination, parseVlessRequest } from "./vless-protocol";
export default {
  async fetch(): Promise<Response> {
    return Response.json({ ok: true, parser_type: typeof parseVlessRequest, allow_type: typeof isAllowedVlessDestination });
  }
};
