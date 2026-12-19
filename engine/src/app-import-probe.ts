// Diagnostic-only entrypoint: catch module-evaluation failures before app.fetch exists.
interface DiagnosticEnv {
  [key: string]: unknown;
}

export default {
  async fetch(request: Request, env: DiagnosticEnv, ctx: ExecutionContext): Promise<Response> {
    try {
      const application = await import("./app-core-probe");
      return await application.default.fetch(request, env as never, ctx);
    } catch (error) {
      const value = error instanceof Error
        ? { name: error.name, message: error.message, stack: error.stack || "" }
        : { name: "UnknownError", message: String(error), stack: "" };
      console.error("ZERYNX_APP_MODULE_IMPORT_FAILURE", JSON.stringify(value));
      return Response.json({
        ok: false,
        diagnostic: "APP_MODULE_IMPORT_FAILURE",
        ...value
      }, { status: 500, headers: { "cache-control": "no-store" } });
    }
  }
};
