import { connect } from "cloudflare:sockets";
export default {
  async fetch(): Promise<Response> {
    return Response.json({ ok: true, boot: "sockets-module", connect_type: typeof connect });
  }
};
