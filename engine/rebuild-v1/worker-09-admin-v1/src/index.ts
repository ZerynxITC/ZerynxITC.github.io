import { adminDashboard } from "../../../src/admin-dashboard.ts";

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/admin")) return adminDashboard();
    return Response.json({ ok: false, error: "NOT_FOUND" }, { status: 404 });
  }
};
