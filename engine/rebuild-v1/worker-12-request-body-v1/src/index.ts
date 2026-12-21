import { readBoundedJson } from "../../../src/request-body.ts";
export default {
  async fetch(request: Request): Promise<Response> {
    if (request.method !== "POST" || new URL(request.url).pathname !== "/parse") {
      return Response.json({ ok: false, error: "NOT_FOUND" }, { status: 404 });
    }
    const body = await readBoundedJson(request, 1024);
    return body ? Response.json({ ok: true, body }) : Response.json({ ok: false, error: "INVALID_JSON_OR_BODY_TOO_LARGE" }, { status: 400 });
  }
};
export { readBoundedJson };
