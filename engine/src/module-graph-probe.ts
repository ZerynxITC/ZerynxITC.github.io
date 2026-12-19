// Load each production dependency inside its own try/catch so the first
// module-evaluation failure is reported instead of collapsing into Cloudflare 1101.
const modules: Array<[string, () => Promise<unknown>]> = [
  ["cloudflare:sockets", () => import("cloudflare:sockets")],
  ["transport-profiles", () => import("./transport-profiles")],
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
  async fetch(): Promise<Response> {
    const loaded: string[] = [];
    for (const [name, load] of modules) {
      try {
        await load();
        loaded.push(name);
      } catch (error) {
        const value = error instanceof Error
          ? { name: error.name, message: error.message, stack: error.stack || "" }
          : { name: "UnknownError", message: String(error), stack: "" };
        console.error("ZERYNX_MODULE_LOAD_FAILURE", name, JSON.stringify(value));
        return Response.json({ ok: false, failed_module: name, loaded, ...value }, {
          status: 500,
          headers: { "cache-control": "no-store" }
        });
      }
    }
    return Response.json({ ok: true, boot: "module-graph", loaded }, {
      headers: { "cache-control": "no-store" }
    });
  }
};
