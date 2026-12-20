import { resolveWorkerIPv4s } from "./dns-resolver";
export default {
  async fetch(): Promise<Response> {
    return Response.json({ ok: true, resolver_type: typeof resolveWorkerIPv4s });
  }
};
