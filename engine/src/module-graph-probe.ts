import { connect } from "cloudflare:sockets";
import { TRANSPORT_PROFILES } from "./transport-profiles";
import { buildTransportConfigs, buildTrojanConfigs } from "./config-generator";
import { resolveWorkerIPv4s } from "./dns-resolver";
import { selectProfileEndpoint } from "./endpoint-selector";
import { sha224Hex } from "./sha224";
import { probeCriticalServices } from "./connectivity-diagnostics";
import { handleVlessWebSocket } from "./vless";
import { adminDashboard } from "./admin-dashboard";
import { EMBEDDED_PANEL_HTML, EMBEDDED_PANEL_LOGO } from "./embedded-panel-assets";
export default {
  async fetch(): Promise<Response> {
    return Response.json({
      ok: true,
      boot: "module-graph",
      sockets: typeof connect,
      profiles: TRANSPORT_PROFILES.length,
      generator: typeof buildTransportConfigs,
      trojan: typeof buildTrojanConfigs,
      dns: typeof resolveWorkerIPv4s,
      selector: typeof selectProfileEndpoint,
      sha: typeof sha224Hex,
      connectivity: typeof probeCriticalServices,
      vless: typeof handleVlessWebSocket,
      admin: typeof adminDashboard,
      panel: EMBEDDED_PANEL_HTML.length + EMBEDDED_PANEL_LOGO.length
    });
  }
};
