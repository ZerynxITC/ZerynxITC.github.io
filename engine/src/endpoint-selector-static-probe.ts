import { selectProfileEndpoint } from "./endpoint-selector";
export default {
  async fetch(): Promise<Response> {
    return Response.json({ ok: true, selector_type: typeof selectProfileEndpoint });
  }
};
