import app from "./app.ts";

export default {
  fetch(): Response {
    return new Response(JSON.stringify({
      ok: true,
      role: "core",
      app_type: typeof app,
      app_fetch: typeof app?.fetch,
      readiness_scope: "app_module_import"
    }), { headers: { "content-type": "application/json" } });
  }
};
