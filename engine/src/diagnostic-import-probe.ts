import "./transport-profiles";
import "./config-generator";
import "./endpoint-selector";
import "./dns-resolver";
import "./sha224";
import "./connectivity-diagnostics";
import "./vless";
import { connect } from "cloudflare:sockets";

void connect;

interface Env {
  DB?: D1Database;
  RATE_LIMIT?: KVNamespace;
  BOT_STATE?: KVNamespace;
}

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
};

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { ...JSON_HEADERS } });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      const url = new URL(request.url);
      const path = url.pathname.replace(/\\/+$/, "") || "/";
      if (path === "/__boot") {
        return json({
          ok: true,
          boot: "entrypoint",
          runtime_host: url.hostname,
          bindings: { DB: !!env.DB, RATE_LIMIT: !!env.RATE_LIMIT, BOT_STATE: !!env.BOT_STATE },
        });
      }
      if (path === "/api/v1/health") {
        if (!env.DB) return json({ ok: false, status: "degraded", reason: "D1_BINDING_MISSING" }, 503);
        await env.DB.prepare("SELECT 1 AS ok").first();
        return json({ ok: true, status: "ready" });
      }
      return json({ ok: true, status: "ready" });
    } catch (error) {
      return json({ ok: false, error: "DIAGNOSTIC_FAILURE", message: String(error) }, 500);
    }
  },
};
