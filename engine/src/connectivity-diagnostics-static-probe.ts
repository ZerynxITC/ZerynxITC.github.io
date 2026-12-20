import { probeCriticalServices } from "./connectivity-diagnostics";
export default {
  async fetch(): Promise<Response> {
    return Response.json({ ok: true, probe_type: typeof probeCriticalServices });
  }
};
