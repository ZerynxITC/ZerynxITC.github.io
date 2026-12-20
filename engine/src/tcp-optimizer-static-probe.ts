import { connectOnce } from "./tcp-optimizer";
export default {
  async fetch(): Promise<Response> {
    return Response.json({ ok: true, connector_type: typeof connectOnce });
  }
};
