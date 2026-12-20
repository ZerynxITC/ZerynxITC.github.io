import app from "./app";
export default {
  async fetch(): Promise<Response> {
    return Response.json({ ok: true, app_fetch_type: typeof app.fetch });
  }
};
