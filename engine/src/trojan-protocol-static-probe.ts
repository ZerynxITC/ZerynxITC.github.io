import { parseTrojanRequest } from "./trojan-protocol";
export default {
  async fetch(): Promise<Response> {
    return Response.json({ ok: true, parser_type: typeof parseTrojanRequest });
  }
};
