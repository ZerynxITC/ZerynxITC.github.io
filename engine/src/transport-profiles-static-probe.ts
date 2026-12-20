import { TRANSPORT_PROFILES, getPrimaryTransportProfile } from "./transport-profiles";
export default {
  async fetch(): Promise<Response> {
    return Response.json({ ok: true, count: TRANSPORT_PROFILES.length, primary: getPrimaryTransportProfile().id });
  }
};
