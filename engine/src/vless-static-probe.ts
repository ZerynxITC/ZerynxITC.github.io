import { handleVlessWebSocket } from "./vless";
export default {
  async fetch(): Promise<Response> {
    return Response.json({ ok: true, handler_type: typeof handleVlessWebSocket });
  }
};
