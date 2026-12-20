import { sha224Hex } from "./sha224";
export default {
  async fetch(): Promise<Response> {
    return Response.json({ ok: true, hash: sha224Hex("abc") });
  }
};
