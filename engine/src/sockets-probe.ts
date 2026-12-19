import { connect } from "cloudflare:sockets";
export default {
  async fetch(_request: Request): Promise<Response> {
    return Response.json({ ok: true, boot: "sockets-module", connect_type: typeof connect });
  }
};
