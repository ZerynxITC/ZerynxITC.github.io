import app from "./app.ts";

export default {
  fetch(): Response {
    return Response.json({
      ok: true,
      role: "core",
      app_fetch: typeof app.fetch,
      readiness_scope: "app_module_import"
    });
  }
};
