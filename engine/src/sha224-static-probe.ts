import { sha224Hex } from "./sha224";
export default {
  async fetch(): Promise<Response> {
    return Response.json({ ok: true, digest_length: sha224Hex("zerynx-probe").length });
  }
};
