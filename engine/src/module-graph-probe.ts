// Isolate each production dependency in its own request. A module that crashes
// the Worker isolate must not prevent the remaining modules from being tested.
const modules: Array<[string, () => Promise<unknown>]> = [
  ["transport-profiles", () => import("./transport-profiles")],
  ["vless-handler", () => import("./vless-handler")],
  ["app", () => import("./app")],
  ["config-generator", () => import("./config-generator")],
  ["dns-resolver", () => import("./dns-resolver")],
  ["endpoint-selector", () => import("./endpoint-selector")],
  ["sha224", () => import("./sha224")],
  ["connectivity-diagnostics", () => import("./connectivity-diagnostics")],
  ["vless", () => import("./vless")],
  ["admin-dashboard", () => import("./admin-dashboard")],
  ["embedded-panel-assets", () => import("./embedded-panel-assets")],
  ["embedded-vpn-panel-worker", () => {
    // @ts-ignore -- vendored JavaScript Worker source is bundled with Wrangler.
    return import("../embedded/vpn-panel/worker/src/index.js");
  }]
];

export default {
  async fetch(request: Request): Promise<Response> {
    const requested = new URL(request.url).searchParams.get("module");
    if (!requested) {
      return Response.json({
        ok: false,
        error: "MODULE_NAME_REQUIRED",
        available: modules.map(([name]) => name)
      }, { status: 400, headers: { "cache-control": "no-store" } });
    }
    const selected = modules.find(([name]) => name === requested);
    if (!selected) {
      return Response.json({ ok: false, error: "UNKNOWN_MODULE", available: modules.map(([name]) => name) }, {
        status: 404,
        headers: { "cache-control": "no-store" }
      });
    }
    try {
      await selected[1]();
      return Response.json({ ok: true, module: selected[0] }, {
        headers: { "cache-control": "no-store" }
      });
    } catch (error) {
      const value = error instanceof Error
        ? { name: error.name, message: error.message, stack: error.stack || "" }
        : { name: "UnknownError", message: String(error), stack: "" };
      console.error("ZERYNX_MODULE_LOAD_FAILURE", selected[0], JSON.stringify(value));
      return Response.json({ ok: false, failed_module: selected[0], ...value }, {
        status: 500,
        headers: { "cache-control": "no-store" }
      });
    }
  }
};
