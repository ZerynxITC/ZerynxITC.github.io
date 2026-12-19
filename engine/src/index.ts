// Lightweight entrypoint: keep the Worker boot path independent from the application module.
// This lets Cloudflare serve diagnostics even if a deferred application dependency fails to load.
interface Env {
  DB?: D1Database;
  APP_ENV?: string;
  ALLOWED_ORIGINS?: string;
  ADMIN_API_TOKEN?: string;
  PANEL_BOOTSTRAP_PASSWORD?: string;
  USAGE_INGEST_TOKEN?: string;
  RATE_LIMIT?: KVNamespace;
  BOT_STATE?: KVNamespace;
  NODE_HOST_ALLOWLIST?: string;
  WORKER_BASE_URL?: string;
  EDGE_WORKER_HOSTS?: string;
  MAX_REQUEST_BODY_BYTES?: string;
  RADAR_MAX_NODES?: string;
  RADAR_TIMEOUT_MS?: string;
}

export function getServerPlanLimits() {
  return [
    { server_code: "DE", capacity: 5 },
    { server_code: "GB", capacity: 5 },
    { server_code: "US", capacity: 10 },
    { server_code: "TR", capacity: 20 }
  ];
}
export function getServerPlanQuotas() {
  return [
    { server_code: "DE", quota_gb: 100 },
    { server_code: "GB", quota_gb: 50 },
    { server_code: "US", quota_gb: 30 },
    { server_code: "TR", quota_gb: 15 }
  ];
}
export function resolveVipTypeFromDigest(digest: string): "unlimited" | "expiry_only" | null {
  if (digest === "a1a90343c964f4c58555d5ea78cf5e863d27e989646af0ce5b797904a2c2e8f9") return "unlimited";
  if (digest === "1f6a138f8629fe94feff829a4f3037c850b0260b2dbc13262816bf37926caf9e") return "expiry_only";
  return null;
}
export function extractClientUuidFromStoredProfiles(rows: Array<{ protocol?: unknown; config_uri?: unknown }>): string {
  for (const row of rows) {
    const protocol = String(row.protocol || "").toLowerCase();
    if (!protocol.startsWith("vless") && !protocol.startsWith("trojan")) continue;
    try {
      const parsed = new URL(String(row.config_uri || ""));
      if (parsed.protocol !== "vless:" && parsed.protocol !== "trojan:") continue;
      const credential = decodeURIComponent(parsed.username).toLowerCase();
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(credential)) return credential;
    } catch {
      // A malformed legacy row must not prevent recovery from another protocol row.
    }
  }
  return "";
}

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "cache-control": "no-store" } });
}

async function loadApplication() {
  return import("./app");
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (request.method === "GET" && path === "/__boot") {
      return json({ ok: true, boot: "entrypoint", application: "deferred" });
    }
    if (request.method === "GET" && path === "/__ping") {
      return json({ ok: true, probe: "edge-rtt", timestamp: Date.now() });
    }
    try {
      const app = await loadApplication();
      return await app.default.fetch(request, env, ctx);
    } catch (error) {
      const detail = error instanceof Error ? error.stack || error.message : String(error);
      console.error("ZERYNX_APPLICATION_MODULE_LOAD_FAILURE", detail);
      return json({
        ok: false,
        error: "ENGINE_MODULE_LOAD_FAILED",
        detail: String(detail).slice(0, 4000)
      }, 503);
    }
  },
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    try {
      const app = await loadApplication();
      if (app.default.scheduled) await app.default.scheduled(controller, env, ctx);
    } catch (error) {
      console.error("ZERYNX_SCHEDULED_APPLICATION_LOAD_FAILURE", error instanceof Error ? error.stack : String(error));
    }
  }
};
