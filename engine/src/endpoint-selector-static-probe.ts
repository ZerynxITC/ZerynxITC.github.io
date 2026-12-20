import { selectProfileEndpoint } from "./endpoint-selector";
export default {
  async fetch(): Promise<Response> {
    const selected = selectProfileEndpoint([{ host: "edge.example.com", addresses: ["1.1.1.1"] }], 0);
    return Response.json({ ok: true, selected });
  }
};
