import { probeD1, probeD1Table } from "./d1-health.ts";
import { probeKVBindings } from "./kv-health.ts";
import { readBoundedJson } from "./request-body.ts";
import { enforceRateLimit } from "./rate-limit.ts";
import { WORKER_LAYOUT, getCoreTopology, validateWorkerLayout, rankCandidatesDual, CORE_COUNT, MAIN_WORKER_COUNT, RECOVERY_WORKER_COUNT, TOTAL_WORKER_COUNT } from "./core-i7.ts";
// @ts-ignore -- vendored JavaScript Worker source is bundled with Wrangler.
interface InternalWorkerBinding { fetch(request: Request): Promise<Response>; }
interface Env {
  DB?: D1Database;
  RADAR_DB?: D1Database;
  TELEMETRY_DB?: D1Database;
  TESTER_01?: InternalWorkerBinding;
  TESTER_02?: InternalWorkerBinding;
  TESTER_03?: InternalWorkerBinding;
  GATEWAY_01?: InternalWorkerBinding;
  GATEWAY_02?: InternalWorkerBinding;
  GATEWAY_03?: InternalWorkerBinding;
  GATEWAY_04?: InternalWorkerBinding;
  TESTER_TOKEN?: string;
  CONFIG_TESTING_REQUIRED?: string;
  CORE_ID?: string;
  APP_ENV?: string;
  ALLOWED_ORIGINS?: string;
  INTERNAL_TOKENS_JSON?: string;
  PANEL_BOOTSTRAP_PASSWORD?: string;
  RATE_LIMIT?: KVNamespace;
  BOT_STATE?: KVNamespace;
  NODE_HOST_ALLOWLIST?: string;
  WORKER_BASE_URL?: string;
  EDGE_WORKER_HOSTS?: string;
  MAX_REQUEST_BODY_BYTES?: string;
  RADAR_MAX_NODES?: string;
  RADAR_TIMEOUT_MS?: string;
}

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const MAX_BODY_BYTES = 16_384;
const SERVER_PLANS = [
  { server_code: "DE", name: "مسیر اتصال ۰۱", quota_gb: 100, capacity: Number.MAX_SAFE_INTEGER, route_id: "route-01", route_path_prefix: "de", protocol: "VLESS + Trojan + Shadowsocks", transport: "WebSocket + TLS", profile_count: 24, validity_days: 7 },
  { server_code: "GB", name: "مسیر اتصال ۰۲", quota_gb: 50, capacity: Number.MAX_SAFE_INTEGER, route_id: "route-02", route_path_prefix: "gb", protocol: "VLESS + Trojan + Shadowsocks", transport: "WebSocket + TLS", profile_count: 24, validity_days: 7 },
  { server_code: "US", name: "مسیر اتصال ۰۳", quota_gb: 10, capacity: Number.MAX_SAFE_INTEGER, route_id: "route-03", route_path_prefix: "us", protocol: "VLESS + Trojan + Shadowsocks", transport: "WebSocket + TLS", profile_count: 24, validity_days: 7 },
  { server_code: "TR", name: "مسیر اتصال ۰۴", quota_gb: 20, capacity: Number.MAX_SAFE_INTEGER, route_id: "route-04", route_path_prefix: "tr", protocol: "VLESS + Trojan + Shadowsocks", transport: "WebSocket + TLS", profile_count: 24, validity_days: 7 }
] as const;
export function getServerPlanLimits() {
  return SERVER_PLANS.map(({ server_code, capacity }) => ({ server_code, capacity }));
}
export function getServerPlanQuotas() {
  return SERVER_PLANS.map(({ server_code, quota_gb }) => ({ server_code, quota_gb }));
}
export function resolveVipTypeFromDigest(digest: string): "unlimited" | "expiry_only" | null {
  if (digest === "a1a90343c964f4c58555d5ea78cf5e863d27e989646af0ce5b797904a2c2e8f9") return "unlimited";
  if (digest === "1f6a138f8629fe94feff829a4f3037c850b0260b2dbc13262816bf37926caf9e") return "expiry_only";
  return null;
}

function json(data: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...extra } });
}

function getAllowedOrigins(env: Env): string[] {
  return (env.ALLOWED_ORIGINS || "https://zerynxitc.github.io")
    .split(",").map((value) => value.trim()).filter(Boolean);
}

function corsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get("Origin") || "";
  const allowed = getAllowedOrigins(env);
  if (!origin || !allowed.includes(origin)) return { "Vary": "Origin" };
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type,Authorization,X-Zerynx-Subscription-Mode",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function authorized(request: Request, secret: string | undefined): boolean {
  if (!secret) return false;
  const header = request.headers.get("Authorization") || "";
  const supplied = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  return constantTimeEqual(supplied, secret.trim());
}

type InternalTokenScope = "admin" | "usage";

function internalToken(env: Env, scope: InternalTokenScope): string | undefined {
  try {
    const parsed: unknown = JSON.parse(env.INTERNAL_TOKENS_JSON || "null");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const token = (parsed as Record<string, unknown>)[scope];
    return typeof token === "string" && token.length >= 32 ? token : undefined;
  } catch {
    return undefined;
  }
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function readJson(request: Request, env: Env): Promise<Record<string, unknown> | null> {
  const configuredLimit = Number(env.MAX_REQUEST_BODY_BYTES || MAX_BODY_BYTES);
  const maxBytes = Math.max(1024, Math.min(65_536, Number.isFinite(configuredLimit) ? configuredLimit : MAX_BODY_BYTES));
  return readBoundedJson(request, maxBytes);
}

function dbUnavailable(env: Env): Response | null {
  return env.DB ? null : json({ ok: false, error: "DATABASE_NOT_CONFIGURED" }, 503);
}

async function probeAuxiliaryD1(db: D1Database | undefined, tableName: string): Promise<boolean> {
  return probeD1Table(db, tableName);
}

async function health(env: Env): Promise<Response> {
  // Health probes must never allow one failing D1 binding to escape as a Worker
  // runtime exception (1101). Probe each binding independently and degrade to 503.
  try {
    const results = await Promise.allSettled([
      probeD1(env.DB),
      probeAuxiliaryD1(env.RADAR_DB, "radar_results"),
      probeAuxiliaryD1(env.TELEMETRY_DB, "recovery_attempts"),
      probeKVBindings(env.RATE_LIMIT, env.BOT_STATE)
    ]);
    const mainResponse = results[0].status === "fulfilled" ? results[0].value : null;
    const mainPayload = mainResponse
      ? await mainResponse.json().catch(() => null) as { ok?: unknown } | null
      : null;
    const radarOk = results[1].status === "fulfilled" && results[1].value === true;
    const telemetryOk = results[2].status === "fulfilled" && results[2].value === true;
    const kvResult = results[3].status === "fulfilled" ? results[3].value : null;
    const rateLimitKvOk = kvResult?.rate_limit === true;
    const botStateKvOk = kvResult?.bot_state === true;
    const mainOk = mainResponse?.ok === true && mainPayload?.ok === true;
    const ok = mainOk && radarOk && telemetryOk && rateLimitKvOk && botStateKvOk;
    if (!mainOk) console.error("ZERYNX_HEALTH_MAIN_PROBE_FAILED");
    if (!radarOk) console.error("ZERYNX_HEALTH_RADAR_PROBE_FAILED");
    if (!telemetryOk) console.error("ZERYNX_HEALTH_TELEMETRY_PROBE_FAILED");
    if (!rateLimitKvOk) console.error("ZERYNX_HEALTH_RATE_LIMIT_KV_PROBE_FAILED");
    if (!botStateKvOk) console.error("ZERYNX_HEALTH_BOT_STATE_KV_PROBE_FAILED");
    return json({ ok, status: ok ? "ready" : "temporarily_unavailable",
      databases: { main: mainOk, radar: radarOk, telemetry: telemetryOk },
      kv: { rate_limit: rateLimitKvOk, bot_state: botStateKvOk } }, ok ? 200 : 503);
  } catch (error) {
    console.error("ZERYNX_HEALTH_HANDLER_FAILURE", error instanceof Error ? error.message : "unknown");
    return json({ ok: false, status: "temporarily_unavailable" }, 503);
  }
}

async function coreHealth(env: Env): Promise<Response> {
  const response = await health(env);
  const payload = await response.json().catch(() => ({
    ok: false, status: "temporarily_unavailable"
  })) as Record<string, unknown>;
  return json({ ...payload, role: "core", core_id: env.CORE_ID || null }, response.status);
}

const EDGE_NODE_INDEX: Record<string, number> = { DE: 0, GB: 1, US: 2, TR: 3 };
function gatewayBindingFor(env: Env, index: number): InternalWorkerBinding | undefined {
  return [env.GATEWAY_01, env.GATEWAY_02, env.GATEWAY_03, env.GATEWAY_04][index];
}

function getConfiguredEdgeHosts(env: Env): string[] {
  return [...new Set(String(env.EDGE_WORKER_HOSTS || "")
    .split(",").map((value) => value.trim().toLowerCase()).filter((host) =>
      /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.workers\.dev$/.test(host)
    ))];
}

async function probeNodes(env: Env): Promise<void> {
  if (!env.DB) return;
  const allowedHosts = new Set((env.NODE_HOST_ALLOWLIST || "").split(",").map((host) => host.trim().toLowerCase()).filter(Boolean));
  let canonicalOrigin: string | null = null;
  try {
    const configured = new URL(String(env.WORKER_BASE_URL || ""));
    if (configured.protocol === "https:" && allowedHosts.has(configured.hostname.toLowerCase())) canonicalOrigin = configured.origin;
  } catch {}
  const edgeHosts = getConfiguredEdgeHosts(env);
  const configuredMax = Number(env.RADAR_MAX_NODES || 40);
  const maxNodes = Math.max(1, Math.min(40, Number.isFinite(configuredMax) ? Math.floor(configuredMax) : 40));
  const result = await env.DB.prepare(
    "SELECT id, endpoint, health_path, enabled, region FROM nodes ORDER BY name LIMIT ?"
  ).bind(maxNodes).all<Record<string, unknown>>();
  const nodes = result.results || [];
  const groups = new Map<string, { target: URL; nodes: Record<string, unknown>[]; local: boolean; binding?: InternalWorkerBinding }>();
  const now = new Date().toISOString();
  const writes: Promise<unknown>[] = [];

  for (const node of nodes) {
    if (node.enabled !== 1) {
      writes.push(env.DB.prepare(
        "UPDATE nodes SET status = 'disabled', last_check_at = ?, last_latency_ms = NULL, last_error = NULL, updated_at = ? WHERE id = ?"
      ).bind(now, now, node.id).run());
      continue;
    }
    try {
      let endpoint = String(node.endpoint || "");
      let gatewayBinding: InternalWorkerBinding | undefined;
      if (String(node.region || "") === "shared-cloudflare-edge") {
        const routeIndex = EDGE_NODE_INDEX[String(node.id || "").toUpperCase()];
        const mappedHost = routeIndex === undefined || edgeHosts.length === 0 ? "" : edgeHosts[routeIndex % edgeHosts.length] || "";
        if (mappedHost) endpoint = "https://" + mappedHost;
        if (routeIndex !== undefined) gatewayBinding = gatewayBindingFor(env, routeIndex);
      }
      const base = new URL(endpoint);
      if (base.protocol !== "https:" || !allowedHosts.has(base.hostname.toLowerCase())) {
        throw new Error("NODE_HOST_NOT_ALLOWLISTED");
      }
      const healthPath = String(node.region || "") === "shared-cloudflare-edge"
        ? "/health" : String(node.health_path || "/api/v1/health");
      const target = new URL(healthPath, base);
      if (target.origin !== base.origin) throw new Error("CROSS_ORIGIN_HEALTH_PATH");
      const key = target.toString();
      const group = groups.get(key) || { target, nodes: [], local: canonicalOrigin !== null && target.origin === canonicalOrigin, binding: gatewayBinding };
      group.nodes.push(node);
      groups.set(key, group);
    } catch (error) {
      const reason = error instanceof Error ? error.message.slice(0, 100) : "HEALTH_CHECK_FAILED";
      writes.push(env.DB.prepare(
        "UPDATE nodes SET status = 'offline', last_check_at = ?, last_latency_ms = NULL, last_error = ?, updated_at = ? WHERE id = ?"
      ).bind(now, reason, now, node.id).run());
    }
  }
  await Promise.all(writes);

  const configuredTimeout = Number(env.RADAR_TIMEOUT_MS || 3000);
  const timeoutMs = Math.max(500, Math.min(2500, Number.isFinite(configuredTimeout) ? Math.floor(configuredTimeout) : 1200));
  const targets = [...groups.values()];
  for (let offset = 0; offset < targets.length; offset += 10) {
    await Promise.all(targets.slice(offset, offset + 10).map(async (group) => {
      const checkedAt = new Date().toISOString();
      let status = "offline";
      let latency: number | null = null;
      let lastError: string | null = null;
      try {
        const started = Date.now();
        const probeRequest = new Request(group.target.toString(), {
          method: "GET",
          headers: { "accept": "application/json", "cache-control": "no-store" }
        });
        const response = group.binding
          ? await group.binding.fetch(probeRequest)
          : group.local
            ? json({ ok: true, probe: "local-edge-fast-path" })
            : await fetch(group.target.toString(), {
                method: "GET",
                headers: { "accept": "application/json", "cache-control": "no-store" },
                signal: AbortSignal.timeout(timeoutMs),
                redirect: "manual"
              });
        latency = group.local ? null : Date.now() - started;
        const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
        const sharedGateway = group.nodes.some(node => String(node.region || "") === "shared-cloudflare-edge");
        if (sharedGateway) {
          const healthyCores = Number(payload?.healthy_cores || 0);
          const totalCores = Number(payload?.total_cores || 0);
          const gatewayReady = response.ok && payload?.ok === true &&
            payload?.role === "gateway" && Number(payload?.configured_cores) >= 1 &&
            totalCores === 4 && healthyCores >= 1;
          status = gatewayReady ? "online" : "offline";
          lastError = !gatewayReady ? "GATEWAY_HEALTH_OR_UPSTREAM_UNAVAILABLE" :
            healthyCores < totalCores ? "GATEWAY_DEGRADED_" + healthyCores + "_OF_" + totalCores : null;
        } else {
          status = response.ok && payload?.ok === true ? "online" : "degraded";
          lastError = status === "online" ? null : "HEALTH_RESPONSE_INVALID_OR_UNHEALTHY";
        }
        try { await response.body?.cancel(); } catch {}
      } catch (error) {
        lastError = error instanceof Error ? error.message.slice(0, 100) : "HEALTH_CHECK_FAILED";
      }
      await Promise.all(group.nodes.map((node) => env.DB!.prepare(
        "UPDATE nodes SET status = ?, last_check_at = ?, last_latency_ms = ?, last_error = ?, updated_at = ? WHERE id = ?"
      ).bind(status, checkedAt, latency, lastError, checkedAt, node.id).run()));
    }));
  }
}

const RADAR_CACHE_MS = 30_000;
let radarFreshUntil = 0;
let radarRefreshPromise: Promise<void> | null = null;

async function ensureRadarFresh(env: Env): Promise<void> {
  if (Date.now() < radarFreshUntil) return;
  if (!radarRefreshPromise) {
    radarRefreshPromise = (async () => {
      // Share recent health observations through D1 so each Core isolate does not
      // fan out to all four Gateways again after its own in-memory cache expires.
      try {
        const cutoff = new Date(Date.now() - RADAR_CACHE_MS).toISOString();
        const freshness = await env.DB!.prepare(
          "SELECT COUNT(*) AS total, SUM(CASE WHEN last_check_at >= ? THEN 1 ELSE 0 END) AS fresh " +
          "FROM nodes WHERE id IN ('DE','GB','US','TR')"
        ).bind(cutoff).first<{ total: number; fresh: number | null }>();
        if (Number(freshness?.total || 0) === 4 && Number(freshness?.fresh || 0) === 4) {
          radarFreshUntil = Date.now() + RADAR_CACHE_MS;
          return;
        }
      } catch (error) {
        console.warn("ZERYNX_RADAR_SHARED_FRESHNESS_LOOKUP_FAILED", error instanceof Error ? error.message : "unknown");
      }
      await probeNodes(env);
      radarFreshUntil = Date.now() + RADAR_CACHE_MS;
    })().finally(() => { radarRefreshPromise = null; });
  }
  await radarRefreshPromise;
}

async function radar(env: Env, ctx?: ExecutionContext): Promise<Response> {
  if (!env.DB) return json({ ok: false, status: "temporarily_unavailable" }, 503);
  if (ctx) ctx.waitUntil(ensureRadarFresh(env).catch((error) => {
    console.error("ZERYNX_RADAR_BACKGROUND_REFRESH_FAILURE", error instanceof Error ? error.message : "unknown");
  }));
  try {
    const result = await env.DB!.prepare(
      "SELECT COUNT(*) AS total, SUM(CASE WHEN enabled = 1 AND status = 'online' THEN 1 ELSE 0 END) AS ready FROM nodes"
    ).first<{ total: number; ready: number | null }>();
    return json({
      ok: true,
      checked_at: new Date().toISOString(),
      total: Number(result?.total || 0),
      ready: Number(result?.ready || 0),
      status: Number(result?.ready || 0) > 0 ? "ready" : "checking"
    });
  } catch {
    return json({ ok: false, status: "temporarily_unavailable" }, 503);
  }
}

async function capacity(env: Env, ctx?: ExecutionContext): Promise<Response> {
  if (!env.DB) return json({ ok: false, status: "temporarily_unavailable" }, 503);
  // Capacity controls issuance, so it must use the result of a fresh probe.
  // Do not return stale offline states while the health refresh is still running.
  try {
    await ensureRadarFresh(env);
  } catch (error) {
    console.error("ZERYNX_RADAR_CAPACITY_REFRESH_FAILURE", error instanceof Error ? error.message : "unknown");
    return json({ ok: false, status: "radar_refresh_failed" }, 503);
  }
  const now = new Date().toISOString();
  try {
    const countsResult = await env.DB!.prepare(
      "SELECT server_code, COUNT(*) AS active_accounts FROM subscriptions WHERE status = 'active' AND expires_at > ? AND (quota_bytes IS NULL OR used_bytes < quota_bytes) GROUP BY server_code"
    ).bind(now).all<{server_code:string;active_accounts:number}>();
    const nodeResult = await env.DB!.prepare(
      "SELECT id, enabled, status, last_check_at, last_latency_ms, last_error FROM nodes WHERE id IN ('DE','GB','US','TR')"
    ).all<Record<string, unknown>>();
    const counts = new Map((countsResult.results||[]).map(r=>[r.server_code,Number(r.active_accounts||0)]));
    const nodes = new Map((nodeResult.results||[]).map(n=>[String(n.id),n]));
    const definitions = SERVER_PLANS;
    // Each logical route must pass its own health check. Do not mark GB/US/TR
    // available merely because the Germany node (or any shared gateway) is online.
    const plans = definitions.map(p=>{
      const active_accounts=counts.get(p.server_code)||0;
      const node = nodes.get(p.server_code);
      const checkedAt = Date.parse(String(node?.last_check_at || ""));
      const online = Boolean(node) && Number(node?.enabled) === 1 &&
        node?.status === "online" && Number.isFinite(checkedAt) &&
        Date.now() - checkedAt <= 120_000;
      const capacityAvailable=active_accounts<p.capacity;
      const degraded = String(node?.last_error || "").startsWith("GATEWAY_DEGRADED_");
      const availability=online&&capacityAvailable?"available":!online?"unavailable":"capacity_reached";
      return {
        server_code:p.server_code,
        gateway_degraded:degraded,
        gateway_health:degraded ? String(node?.last_error || "GATEWAY_DEGRADED") : online ? "healthy" : "unavailable",
        name:p.name,
        quota_gb:p.quota_gb,
        capacity:p.capacity,
        protocol:p.protocol,
        profile_count:p.profile_count,
        validity_days:p.validity_days,
        active_accounts,
        display_accounts:active_accounts,
        issuance_enabled:online&&capacityAvailable,
        availability
      };
    });
    return json({ok:true,checked_at:now,quota_options_gb:[5,10,20,50,100],plans});
  } catch { return json({ok:false,error:"CAPACITY_QUERY_FAILED"},503); }
}

async function adminOverview(request: Request, env: Env): Promise<Response> {
  if (!authorized(request, internalToken(env, "admin"))) return json({ ok: false, error: "UNAUTHORIZED" }, 401);
  const db = dbUnavailable(env);
  if (db) return db;
  try {
    const now = new Date().toISOString();
    const recentCutoff = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    const [totals, byServer, nodes, profiles, recentActivity, sessions] = await Promise.all([
      env.DB!.prepare(
        "SELECT COUNT(*) AS total, " +
        "SUM(CASE WHEN status='active' AND expires_at>? AND (quota_bytes IS NULL OR used_bytes<quota_bytes) THEN 1 ELSE 0 END) AS active, " +
        "SUM(CASE WHEN status='expired' OR (status='active' AND expires_at<=?) THEN 1 ELSE 0 END) AS expired, " +
        "SUM(CASE WHEN status='revoked' OR status='suspended' THEN 1 ELSE 0 END) AS disabled, " +
        "SUM(CASE WHEN last_usage_at>=? THEN 1 ELSE 0 END) AS recently_active_5m, " +
        "COALESCE(SUM(used_bytes),0) AS used_bytes, " +
        "COALESCE(SUM(CASE WHEN quota_bytes IS NULL THEN 0 ELSE quota_bytes END),0) AS finite_quota_bytes " +
        "FROM subscriptions"
      ).bind(now, now, recentCutoff).first<Record<string, number>>(),
      env.DB!.prepare(
        "SELECT server_code, COUNT(*) AS total, " +
        "SUM(CASE WHEN status='active' AND expires_at>? AND (quota_bytes IS NULL OR used_bytes<quota_bytes) THEN 1 ELSE 0 END) AS active, " +
        "COALESCE(SUM(used_bytes),0) AS used_bytes " +
        "FROM subscriptions GROUP BY server_code ORDER BY server_code"
      ).bind(now).all<Record<string, unknown>>(),
      env.DB!.prepare(
        "SELECT COUNT(*) AS configured, SUM(CASE WHEN enabled=1 AND status='online' THEN 1 ELSE 0 END) AS online " +
        "FROM nodes"
      ).first<Record<string, number>>(),
      env.DB!.prepare("SELECT COUNT(*) AS total FROM config_profiles WHERE enabled=1").first<Record<string, number>>(),
      env.DB!.prepare(
        "SELECT substr(id, -8) AS subscription_ref, substr(user_id, -8) AS user_ref, server_code, status, " +
        "expires_at, quota_bytes, used_bytes, last_usage_at, " +
        "CASE WHEN last_usage_at>=? THEN 1 ELSE 0 END AS recently_active_5m " +
        "FROM subscriptions ORDER BY COALESCE(last_usage_at, created_at) DESC LIMIT 50"
      ).bind(recentCutoff).all<Record<string, unknown>>(),
      env.DB!.prepare("SELECT COUNT(*) AS active FROM active_sessions WHERE last_seen_at >= ?").bind(new Date(Date.now() - 90_000).toISOString()).first<Record<string, number>>()
    ]);
    const t = totals || {};
    const n = nodes || {};
    return json({
      ok: true,
      checked_at: now,
      subscriptions: {
        total: Number(t.total || 0),
        active: Number(t.active || 0),
        expired: Number(t.expired || 0),
        disabled: Number(t.disabled || 0),
        recently_active_5m: Number(t.recently_active_5m || 0),
        used_bytes: Number(t.used_bytes || 0),
        finite_quota_bytes: Number(t.finite_quota_bytes || 0)
      },
      profiles: { enabled: Number(profiles?.total || 0) },
      sessions: { active: Number(sessions?.active || 0) },
      nodes: {
        configured: Number(n.configured || 0),
        online: Number(n.online || 0)
      },
      recent_activity: (recentActivity.results || []).map(row => ({
        subscription_ref: String(row.subscription_ref || ""),
        user_ref: String(row.user_ref || ""),
        server_code: String(row.server_code || "unknown"),
        status: String(row.status || "unknown"),
        expires_at: String(row.expires_at || ""),
        quota_bytes: row.quota_bytes === null ? null : Number(row.quota_bytes || 0),
        used_bytes: Number(row.used_bytes || 0),
        last_usage_at: row.last_usage_at ? String(row.last_usage_at) : null,
        recently_active_5m: Number(row.recently_active_5m || 0) === 1
      })),
      activity_note: "recently_active_5m counts subscriptions with a usage report in the last five minutes; it is not a live connected-session count."
    });
  } catch (error) {
    console.error("ZERYNX_ADMIN_OVERVIEW_FAILURE", error instanceof Error ? error.message : String(error));
    return json({ ok: false, error: "ADMIN_OVERVIEW_QUERY_FAILED" }, 503);
  }
}

async function upsertNode(request: Request, env: Env): Promise<Response> {
  if (!authorized(request, internalToken(env, "admin"))) return json({ ok: false, error: "UNAUTHORIZED" }, 401);
  const db = dbUnavailable(env);
  if (db) return db;
  const body = await readJson(request, env);
  if (!body) return json({ ok: false, error: "INVALID_JSON_OR_BODY_TOO_LARGE" }, 400);
  const id = typeof body.id === "string" ? body.id.trim() : "";
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const region = typeof body.region === "string" ? body.region.trim() : "unknown";
  const endpoint = typeof body.endpoint === "string" ? body.endpoint.trim() : "";
  const healthPath = typeof body.health_path === "string" ? body.health_path.trim() : "/health";
  const enabled = body.enabled === false ? 0 : 1;
  if (!/^[A-Za-z0-9_-]{2,64}$/.test(id) || !name || name.length > 80 || region.length > 40 || healthPath.length > 120 || !healthPath.startsWith("/")) {
    return json({ ok: false, error: "INVALID_NODE_FIELDS" }, 400);
  }
  try {
    const parsed = new URL(endpoint);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash) {
      return json({ ok: false, error: "NODE_ENDPOINT_MUST_BE_HTTPS_ORIGIN" }, 400);
    }
    const normalizedEndpoint = parsed.origin;
    const now = new Date().toISOString();
    await env.DB!.prepare(
      "INSERT INTO nodes (id, name, region, endpoint, health_path, enabled, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'unknown', ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, region = excluded.region, endpoint = excluded.endpoint, health_path = excluded.health_path, enabled = excluded.enabled, updated_at = excluded.updated_at"
    ).bind(id, name, region || "unknown", normalizedEndpoint, healthPath, enabled, now, now).run();
    await env.DB!.prepare(
      "INSERT INTO audit_events (id, event_type, subject_id, detail_json) VALUES (?, 'node.upsert', ?, ?)"
    ).bind(crypto.randomUUID(), id, JSON.stringify({ name, region, enabled: Boolean(enabled) })).run();
    return json({ ok: true, node: { id, name, region, endpoint: normalizedEndpoint, health_path: healthPath, enabled: Boolean(enabled) } }, 201);
  } catch {
    return json({ ok: false, error: "NODE_SAVE_FAILED" }, 503);
  }
}


async function adminSubscriptions(request: Request, env: Env): Promise<Response> {
  if (!authorized(request, internalToken(env, "admin"))) return json({ ok: false, error: "UNAUTHORIZED" }, 401);
  const db = dbUnavailable(env); if (db) return db;
  const url = new URL(request.url);
  const rawLimit = Number(url.searchParams.get("limit") || 50);
  const limit = Math.max(1, Math.min(100, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 50));
  const status = (url.searchParams.get("status") || "").trim().toLowerCase();
  const query = (url.searchParams.get("q") || "").trim().slice(0, 80);
  if (status && !["active", "expired", "revoked", "suspended"].includes(status)) return json({ ok: false, error: "INVALID_STATUS_FILTER" }, 400);
  try {
    const pattern = query ? "%" + query + "%" : "";
    const result = await env.DB!.prepare(
      "SELECT id, user_id, server_code, status, expires_at, quota_bytes, used_bytes, last_usage_at, created_at FROM subscriptions WHERE (? = '' OR status = ?) AND (? = '' OR id LIKE ? OR user_id LIKE ? OR server_code LIKE ?) ORDER BY created_at DESC LIMIT ?"
    ).bind(status, status, query, pattern, pattern, pattern, limit).all<Record<string, unknown>>();
    return json({ ok: true, limit, count: result.results?.length || 0, subscriptions: (result.results || []).map(row => ({
      id: String(row.id), subscription_ref: String(row.id || "").slice(-8), user_ref: String(row.user_id || "").slice(-8),
      server_code: String(row.server_code || "unknown"), status: String(row.status || "unknown"),
      expires_at: String(row.expires_at || ""), quota_bytes: row.quota_bytes === null ? null : Number(row.quota_bytes || 0),
      used_bytes: Number(row.used_bytes || 0), last_usage_at: row.last_usage_at ? String(row.last_usage_at) : null,
      created_at: String(row.created_at || "")
    })) });
  } catch (error) {
    console.error("ZERYNX_ADMIN_SUBSCRIPTIONS_FAILURE", error instanceof Error ? error.message : String(error));
    return json({ ok: false, error: "ADMIN_SUBSCRIPTIONS_QUERY_FAILED" }, 503);
  }
}
async function adminEvents(request: Request, env: Env): Promise<Response> {
  if (!authorized(request, internalToken(env, "admin"))) return json({ ok: false, error: "UNAUTHORIZED" }, 401);
  const db = dbUnavailable(env); if (db) return db;
  const rawLimit = Number(new URL(request.url).searchParams.get("limit") || 50);
  const limit = Math.max(1, Math.min(100, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 50));
  try {
    const result = await env.DB!.prepare(
      "SELECT id, event_type, subject_id, detail_json, created_at FROM audit_events ORDER BY created_at DESC LIMIT ?"
    ).bind(limit).all<Record<string, unknown>>();
    return json({ ok: true, events: (result.results || []).map(row => ({
      event_ref: String(row.id || "").slice(-8), event_type: String(row.event_type || "unknown"),
      subject_ref: row.subject_id ? String(row.subject_id).slice(-8) : null,
      detail: String(row.detail_json || "").slice(0, 240), created_at: String(row.created_at || "")
    })) });
  } catch {
    return json({ ok: false, error: "ADMIN_EVENTS_QUERY_FAILED" }, 503);
  }
}
async function runAdminRadarProbe(request: Request, env: Env): Promise<Response> {
  if (!authorized(request, internalToken(env, "admin"))) return json({ ok: false, error: "UNAUTHORIZED" }, 401);
  const unavailable = dbUnavailable(env); if (unavailable) return unavailable;
  const limited = await enforceRateLimit(request, env, "admin-radar-probe", 2, 60);
  if (limited) return limited;
  const started = Date.now();
  try {
    await probeNodes(env);
    radarFreshUntil = Date.now() + RADAR_CACHE_MS;
    const result = await env.DB!.prepare(
      "SELECT COUNT(*) AS total, SUM(CASE WHEN enabled=1 AND status='online' THEN 1 ELSE 0 END) AS online, SUM(CASE WHEN enabled=1 AND status<>'online' THEN 1 ELSE 0 END) AS not_online FROM nodes"
    ).first<Record<string, number>>();
    return json({ ok: true, elapsed_ms: Date.now() - started, total: Number(result?.total || 0), online: Number(result?.online || 0), not_online: Number(result?.not_online || 0) });
  } catch (error) {
    console.error("ZERYNX_ADMIN_RADAR_PROBE_FAILURE", error instanceof Error ? error.message : String(error));
    return json({ ok: false, error: "RADAR_PROBE_FAILED" }, 503);
  }
}

async function adminNodes(request: Request, env: Env): Promise<Response> {
  if (!authorized(request, internalToken(env, "admin"))) return json({ ok: false, error: "UNAUTHORIZED" }, 401);
  const db = dbUnavailable(env); if (db) return db;
  try {
    const result = await env.DB!.prepare("SELECT id, name, region, endpoint, health_path, enabled, status, last_check_at, last_latency_ms FROM nodes ORDER BY name LIMIT 40").all<Record<string, unknown>>();
    return json({ ok: true, nodes: result.results || [] });
  } catch { return json({ ok: false, error: "ADMIN_NODES_QUERY_FAILED" }, 503); }
}
async function revokeAdminSubscription(request: Request, env: Env, id: string): Promise<Response> {
  if (!authorized(request, internalToken(env, "admin"))) return json({ ok: false, error: "UNAUTHORIZED" }, 401);
  const db = dbUnavailable(env); if (db) return db;
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(id)) return json({ ok: false, error: "INVALID_SUBSCRIPTION_ID" }, 400);
  try {
    const row = await env.DB!.prepare("SELECT id, status FROM subscriptions WHERE id = ? LIMIT 1").bind(id).first<{id:string;status:string}>();
    if (!row) return json({ ok: false, error: "SUBSCRIPTION_NOT_FOUND" }, 404);
    const now = new Date().toISOString();
    await env.DB!.batch([
      env.DB!.prepare("DELETE FROM client_credentials WHERE subscription_id = ?").bind(id),
      env.DB!.prepare("DELETE FROM config_profiles WHERE subscription_id = ?").bind(id),
      env.DB!.prepare("UPDATE subscriptions SET status = 'revoked', updated_at = ? WHERE id = ?").bind(now, id),
      env.DB!.prepare("INSERT INTO audit_events (id, event_type, subject_id, detail_json) VALUES (?, 'subscription.admin_revoke', ?, ?)").bind(crypto.randomUUID(), id, JSON.stringify({ previous_status: row.status, credentials_removed: true, profiles_removed: true }))
    ]);
    return json({ ok: true, id, status: "revoked", credentials_removed: true, profiles_removed: true });
  } catch (error) {
    console.error("ZERYNX_ADMIN_REVOKE_FAILURE", error instanceof Error ? error.message : String(error));
    return json({ ok: false, error: "ADMIN_SUBSCRIPTION_REVOKE_FAILED" }, 503);
  }
}

async function setAdminSubscriptionStatus(request: Request, env: Env, id: string): Promise<Response> {
  if (!authorized(request, internalToken(env, "admin"))) return json({ ok: false, error: "UNAUTHORIZED" }, 401);
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(id)) return json({ ok: false, error: "INVALID_SUBSCRIPTION_ID" }, 400);
  const body = await readJson(request, env);
  if (!body) return json({ ok: false, error: "INVALID_JSON_OR_BODY_TOO_LARGE" }, 400);
  const next = typeof body.status === "string" ? body.status.trim().toLowerCase() : "";
  if (!["active", "suspended", "revoked"].includes(next)) return json({ ok: false, error: "INVALID_SUBSCRIPTION_STATUS" }, 400);
  const unavailable = dbUnavailable(env); if (unavailable) return unavailable;
  try {
    const current = await env.DB!.prepare(
      "SELECT id, status, expires_at, unlimited_expiry, quota_bytes, used_bytes FROM subscriptions WHERE id = ? LIMIT 1"
    ).bind(id).first<Record<string, unknown>>();
    if (!current) return json({ ok: false, error: "SUBSCRIPTION_NOT_FOUND" }, 404);
    if (next === "active" && current.status === "revoked") return json({ ok: false, error: "REVOKED_CREDENTIALS_REMOVED" }, 409);
    if (next === "active") {
      const expiryValid = Number(current.unlimited_expiry || 0) === 1 || Date.parse(String(current.expires_at || "")) > Date.now();
      const quotaValid = current.quota_bytes === null || Number(current.used_bytes || 0) < Number(current.quota_bytes);
      if (!expiryValid || !quotaValid) return json({ ok: false, error: "SUBSCRIPTION_EXPIRED_OR_QUOTA_EXHAUSTED" }, 409);
    }
    const now = new Date().toISOString();
    const statements = [
      env.DB!.prepare("UPDATE subscriptions SET status = ?, updated_at = ? WHERE id = ?").bind(next, now, id)
    ];
    if (next !== "active") statements.push(env.DB!.prepare("DELETE FROM active_sessions WHERE subscription_id = ?").bind(id));
    if (next === "revoked") {
      statements.push(env.DB!.prepare("DELETE FROM client_credentials WHERE subscription_id = ?").bind(id));
      statements.push(env.DB!.prepare("UPDATE config_profiles SET enabled = 0 WHERE subscription_id = ?").bind(id));
    }
    statements.push(env.DB!.prepare(
      "INSERT INTO audit_events (id, event_type, subject_id, detail_json, created_at) VALUES (?, ?, ?, ?, ?)"
    ).bind(crypto.randomUUID(), "subscription.status_changed", id, JSON.stringify({ from: String(current.status || "unknown"), to: next }), now));
    await env.DB!.batch(statements);
    return json({ ok: true, id, status: next, sessions_closed: next !== "active", credentials_revoked: next === "revoked" });
  } catch (error) {
    console.error("ZERYNX_ADMIN_STATUS_CHANGE_FAILURE", error instanceof Error ? error.message : String(error));
    return json({ ok: false, error: "ADMIN_STATUS_CHANGE_FAILED" }, 503);
  }
}

async function getEdgeWorkerHosts(request: Request, env: Env, preferredRoute = ""): Promise<string[]> {
  let radarReady = true;
  if (env.DB) {
    try {
      await ensureRadarFresh(env);
    } catch (error) {
      radarReady = false;
      console.error("ZERYNX_EDGE_RADAR_REFRESH_FAILURE", error instanceof Error ? error.message : "unknown");
    }
  }
  const requestHost = new URL(request.url).hostname.toLowerCase();
  const configured = getConfiguredEdgeHosts(env);
  const hosts = [...new Set([...configured, requestHost])].filter((host) =>
    /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.workers\.dev$/.test(host)
  );
  if (!hosts.length) return [];
  const preferredIndex = EDGE_NODE_INDEX[String(preferredRoute || "").toUpperCase()];
  const preferredHost = preferredIndex === undefined ? "" : configured[preferredIndex] || "";
  const fallbackPool = () => [...new Set([preferredHost, ...configured, requestHost])]
    .filter((host) => host && hosts.includes(host))
    .slice(0, 4);
  if (!radarReady || !env.DB) return fallbackPool();

  try {
    const result = await env.DB.prepare(
      "SELECT id, enabled, status, last_check_at, last_latency_ms FROM nodes WHERE id IN ('DE','GB','US','TR')"
    ).all<Record<string, unknown>>();
    const rows = new Map((result.results || []).map((row) => [String(row.id).toUpperCase(), row]));
    const candidates: Array<{ host: string; route: string; latency: number }> = [];
    for (const [route, routeIndex] of Object.entries(EDGE_NODE_INDEX)) {
      const row = rows.get(route);
      const checkedAt = Date.parse(String(row?.last_check_at || ""));
      const fresh = Number.isFinite(checkedAt) && Date.now() - checkedAt <= 120_000;
      const host = configured[routeIndex];
      if (!host || !hosts.includes(host) || !row || Number(row.enabled) !== 1 || row.status !== "online" || !fresh) continue;
      const measured = row.last_latency_ms === null || row.last_latency_ms === undefined
        ? Number.MAX_SAFE_INTEGER
        : Math.max(0, Number(row.last_latency_ms));
      candidates.push({ host, route, latency: Number.isFinite(measured) ? measured : Number.MAX_SAFE_INTEGER });
    }
    candidates.sort((a, b) => a.latency - b.latency || a.host.localeCompare(b.host));
    const preferred = candidates.find((candidate) => candidate.host === preferredHost);
    const ordered = [...(preferred ? [preferred] : []), ...candidates.filter((candidate) => candidate !== preferred)];
    const pool = [...new Set(ordered.map((candidate) => candidate.host))].slice(0, 4);
    if (pool.length) {
      console.log("ZERYNX_ROUTE_POOL_SELECTED", JSON.stringify({
        preferred_route: preferredRoute || null,
        preferred_host: preferredHost || null,
        gateways: pool,
        latency_ms: ordered.map((candidate) => Number.isFinite(candidate.latency) ? candidate.latency : null)
      }));
      return pool;
    }
    return fallbackPool();
  } catch (error) {
    console.error("ZERYNX_EDGE_HEALTH_LOOKUP_FAILURE", error instanceof Error ? error.message : "unknown");
    return fallbackPool();
  }
}

async function getRadarCachedIPs(db: D1Database | undefined, host: string): Promise<string[]> {
  if (!db) return [];
  try {
    const rows = await db.prepare(
      "SELECT payload_json FROM radar_results WHERE host = ? AND radar_kind = 'ip' AND checked_at > ? ORDER BY checked_at DESC LIMIT 35"
    ).bind(host, Date.now() - 5 * 60 * 1000).all<{ payload_json: string }>();
    const candidates: Array<{value:string;evidence:{latencyMs:number;successRate:number;freshnessSeconds:number;sampleCount:number;quarantined:boolean}}> = [];
    for (const row of rows.results || []) {
      try {
        const parsed = JSON.parse(row.payload_json) as { checked_at?:string; results?: Array<{ip?:string;latency_ms?:number;success_rate?:number;freshness_seconds?:number;sample_count?:number;quarantined?:boolean}> };
        const checkedAt=Date.parse(String(parsed.checked_at||""));
        const freshnessSeconds=Number.isFinite(checkedAt)?Math.max(0,(Date.now()-checkedAt)/1000):300;
        for (const item of parsed.results || []) {
          if (typeof item.ip === "string") candidates.push({value:item.ip,evidence:{
            latencyMs:Number(item.latency_ms),successRate:Number(item.success_rate??0),
            freshnessSeconds:Number(item.freshness_seconds??freshnessSeconds),sampleCount:Number(item.sample_count??1),
            quarantined:Boolean(item.quarantined)
          }});
        }
      } catch { /* Ignore malformed radar rows and fall back to live DNS. */ }
    }
    return [...new Set(rankCandidatesDual(candidates).slice(0,12).map(item=>item.value))];
  } catch (error) {
    console.warn("ZERYNX_RADAR_D1_READ_FAILURE", error instanceof Error ? error.message : "unknown");
    return [];
  }
}

async function generateEdgeTransportProfiles(clientUuid: string, hosts: string[], route: string, radarDb?: D1Database, endpointRotation = 0, shadowsocksPassword?: string) {
  if (!Number.isSafeInteger(endpointRotation) || endpointRotation < 0 || endpointRotation > 64) {
    throw new TypeError("INVALID_ENDPOINT_ROTATION");
  }
  const { TRANSPORT_PROFILES } = await import("./transport-profiles");
  const { buildTransportConfigs, buildTrojanConfigs, buildShadowsocksConfigs } = await import("./config-generator");
  const { selectProfileEndpoint, benchmarkProfileTargets } = await import("./endpoint-selector");
  const { resolveWorkerIPv4s } = await import("./dns-resolver");
  if (!hosts.length) throw new Error("NO_HEALTHY_EDGE_HOST");

  // Route 01 is deliberately isolated on its own Worker hostname/IP pool.
  // Routes 02-04 distribute profiles across every freshly healthy gateway.
  const routeTargets = String(route || "").toLowerCase() === "de" ? hosts.slice(0, 1) : hosts.slice(0, 4);
  const targets = await Promise.all(routeTargets.map(async (host) => {
    const radarAddresses = await getRadarCachedIPs(radarDb, host);
    return {
    host,
    addresses: radarAddresses.length
      ? radarAddresses
      : await resolveWorkerIPv4s(host).catch((error) => {
      console.warn("ZERYNX_DNS_POOL_FALLBACK", host, error instanceof Error ? error.message : "unknown");
      return [];
    })
  }; }));
  if (!targets.length) throw new Error("NO_HEALTHY_EDGE_TARGETS");
  const rankedTargets = await benchmarkProfileTargets(targets);

  const vless = TRANSPORT_PROFILES.map((profile, index) => {
    const endpoint = selectProfileEndpoint(rankedTargets, index, endpointRotation);
    return buildTransportConfigs(clientUuid, endpoint.host, [profile], 443, route, index + TRANSPORT_PROFILES.length, endpoint.address)[0];
  });
  const trojan = TRANSPORT_PROFILES.map((profile, index) => {
    const endpoint = selectProfileEndpoint(rankedTargets, index + TRANSPORT_PROFILES.length, endpointRotation + 1);
    return buildTrojanConfigs(clientUuid, endpoint.host, [profile], 443, route, index, endpoint.address)[0];
  });
  const shadowsocks = shadowsocksPassword ? TRANSPORT_PROFILES.map((profile, index) => {
    const endpoint = selectProfileEndpoint(rankedTargets, index + TRANSPORT_PROFILES.length * 2, endpointRotation + 2);
    return buildShadowsocksConfigs(shadowsocksPassword, endpoint.host, [profile], 443, route, index + TRANSPORT_PROFILES.length * 2, endpoint.address)[0];
  }) : [];
  const generated = [...trojan, ...vless, ...shadowsocks];
  if (generated.length === 24) {
    const specialName = "کانفیگ رایگان و غیر قابل فروش";
    generated[0] = { ...generated[0], display_name: specialName, uri: generated[0].uri.split("#")[0] + "#" + encodeURIComponent(specialName) };
  }
  if (generated.length !== (shadowsocksPassword ? 24 : 16) || new Set(generated.map((item) => item.uri)).size !== generated.length) {
    throw new Error("MULTI_ROUTE_PROFILE_SET_INVALID");
  }
  return generated;
}

type GeneratedTransportConfig = Awaited<ReturnType<typeof generateEdgeTransportProfiles>>[number];
type ConfigTestResult = { kind: "pass" | "timeout" | "reject" | "infra"; error?: string };

export async function validateGeneratedConfigs(
  configs: GeneratedTransportConfig[],
  clientUuid: string,
  hosts: string[],
  route: string,
  env: Env,
  subscriptionId: string,
  alternateFactory?: (clientUuid: string, hosts: string[], route: string, radarDb?: D1Database, endpointRotation?: number, shadowsocksPassword?: string) => Promise<GeneratedTransportConfig[]>,
  shadowsocksPassword?: string
): Promise<{ configs: GeneratedTransportConfig[]; summary: Record<string, number | boolean> }> {
  if (env.CONFIG_TESTING_REQUIRED !== "true") {
    return { configs, summary: { required: false, tested: 0, verified: 0, replaced: 0, kept_after_three_timeouts: 0 } };
  }
  const testers = [env.TESTER_01, env.TESTER_02, env.TESTER_03];
  const token = String(env.TESTER_TOKEN || "");
  if (testers.some(tester => !tester) || token.length < 32) throw new Error("CONFIG_TESTERS_UNAVAILABLE");

  let testAttempts = 0;
  const runTest = async (config: GeneratedTransportConfig, testerIndex: number): Promise<ConfigTestResult> => {
    testAttempts++;
    const tester = testers[testerIndex];
    if (!tester) return { kind: "infra", error: "TESTER_BINDING_UNAVAILABLE" };
    try {
      const response = await tester.fetch(new Request("https://internal/probe/config", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + token },
        body: JSON.stringify({ config: config.uri }),
        signal: AbortSignal.timeout(12_000)
      }));
      const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
      if (response.ok && payload.ok === true) return { kind: "pass" };
      const message = String(payload.error || "CONFIG_TEST_REJECTED");
      if (payload.timeout === true || /TIMEOUT/i.test(message)) return { kind: "timeout", error: message };
      if (response.status >= 500) return { kind: "infra", error: message };
      return { kind: "reject", error: message };
    } catch (error) {
      const name = error instanceof Error ? error.name : "";
      const message = error instanceof Error ? error.message.slice(0,160) : "TESTER_REQUEST_FAILED";
      if (name === "TimeoutError" || name === "AbortError" || /TIMEOUT|timed out/i.test(message)) {
        return { kind: "timeout", error: message };
      }
      return { kind: "infra", error: message };
    }
  };

  let alternatePromise: Promise<GeneratedTransportConfig[]> | null = null;
  const getAlternates = () => {
    if (!alternatePromise) {
      const rotatedHosts = hosts.length > 1 ? [...hosts.slice(1), hosts[0]] : hosts;
      alternatePromise = alternateFactory
        ? alternateFactory(clientUuid, rotatedHosts, route, env.RADAR_DB, 1, shadowsocksPassword)
        : generateEdgeTransportProfiles(clientUuid, rotatedHosts, route, env.RADAR_DB, 1, shadowsocksPassword);
    }
    return alternatePromise;
  };

  const testableProfiles = configs;
  const outcomes: Array<{ config: GeneratedTransportConfig; verified: boolean; replaced: boolean; timeoutKept: boolean }> = new Array(testableProfiles.length);
  // Keep each physical Tester on a single sequential lane; never fan out 24 probes at once.
  await Promise.all(testers.map(async (_tester, testerIndex) => {
    for (let index = testerIndex; index < testableProfiles.length; index += testers.length) {
      const original = testableProfiles[index];
      outcomes[index] = await (async () => {
    const assignedTesterIndex = testerIndex;
    const first = await runTest(original, assignedTesterIndex);
    if (first.kind === "pass") return { config: original, verified: true, replaced: false, timeoutKept: false };
    if (first.kind === "infra") throw new Error("CONFIG_TESTER_INFRASTRUCTURE_FAILURE:" + (first.error || "unknown"));

    if (first.kind === "timeout") {
      const second = await runTest(original, assignedTesterIndex);
      if (second.kind === "pass") return { config: original, verified: true, replaced: false, timeoutKept: false };
      if (second.kind === "infra") throw new Error("CONFIG_TESTER_INFRASTRUCTURE_FAILURE:" + (second.error || "unknown"));
      if (second.kind === "timeout") {
        // A third independent attempt prevents transient network stalls from being mistaken for invalid configs.
        const third = await runTest(original, assignedTesterIndex);
        if (third.kind === "pass") return { config: original, verified: true, replaced: false, timeoutKept: false };
        if (third.kind === "infra") throw new Error("CONFIG_TESTER_INFRASTRUCTURE_FAILURE:" + (third.error || "unknown"));
        if (third.kind === "timeout") {
          // Never issue an unverified profile: repeated timeouts are an inconclusive test, not a pass.
          throw new Error("CONFIG_TEST_TIMEOUT_UNVERIFIED:" + original.profile_id);
        }
      }
    }

    const alternates = await getAlternates();
    const replacement = alternates.find(candidate =>
      candidate.protocol === original.protocol &&
      candidate.profile_id === original.profile_id &&
      candidate.uri !== original.uri
    );
    if (!replacement) throw new Error("CONFIG_REPLACEMENT_UNAVAILABLE:" + original.profile_id);
    const replacementResult = await runTest(replacement, assignedTesterIndex);
    if (replacementResult.kind === "pass") return { config: replacement, verified: true, replaced: true, timeoutKept: false };
    if (replacementResult.kind === "timeout") {
      const retry = await runTest(replacement, assignedTesterIndex);
      if (retry.kind === "pass") return { config: replacement, verified: true, replaced: true, timeoutKept: false };
      if (retry.kind === "timeout") {
        const third = await runTest(replacement, assignedTesterIndex);
        if (third.kind === "pass") return { config: replacement, verified: true, replaced: true, timeoutKept: false };
        if (third.kind === "timeout") throw new Error("CONFIG_REPLACEMENT_TIMEOUT_UNVERIFIED:" + original.profile_id);
        if (third.kind === "infra") throw new Error("CONFIG_TESTER_INFRASTRUCTURE_FAILURE:" + (third.error || "unknown"));
      }
      if (retry.kind === "infra") throw new Error("CONFIG_TESTER_INFRASTRUCTURE_FAILURE:" + (retry.error || "unknown"));
    }
    if (replacementResult.kind === "infra") throw new Error("CONFIG_TESTER_INFRASTRUCTURE_FAILURE:" + (replacementResult.error || "unknown"));
    const originalFailure = String(first.error || first.kind).replace(/[^A-Za-z0-9_:.\-]/g, "_").slice(0, 120);
    const replacementFailure = String(replacementResult.error || replacementResult.kind).replace(/[^A-Za-z0-9_:.\-]/g, "_").slice(0, 120);
    throw new Error("CONFIG_REPLACEMENT_FAILED:" + original.profile_id + ":original=" + first.kind + ":" + originalFailure + ":replacement=" + replacementResult.kind + ":" + replacementFailure);
      })();
    }
  }));

  const selected = outcomes.map(item => item.config);
  const vlessCount = selected.filter(item => item.protocol.startsWith("vless")).length;
  const trojanCount = selected.filter(item => item.protocol.startsWith("trojan")).length;
  const shadowsocksCount = selected.filter(item => item.protocol.startsWith("shadowsocks")).length;
  const expectedCount = configs.length;
  if (outcomes.some(item => !item || item.verified !== true)) throw new Error("CONFIG_SET_CONTAINS_UNVERIFIED_PROFILE");
  if (![16,24].includes(expectedCount) || selected.length !== expectedCount || vlessCount !== 8 || trojanCount !== 8 || shadowsocksCount !== (expectedCount === 24 ? 8 : 0) || new Set(selected.map(item=>item.uri)).size !== expectedCount) {
    throw new Error("CONFIG_VALIDATION_DISTRIBUTION_FAILED");
  }
  return {
    configs: selected,
    summary: {
      required: true,
      tested: testAttempts,
      verified: outcomes.filter(item=>item.verified).length,
      replaced: outcomes.filter(item=>item.replaced).length,
      kept_after_three_timeouts: 0
    }
  };
}

async function createSubscription(request: Request, env: Env, publicRequest = false, ctx?: ExecutionContext): Promise<Response> {
  const db=dbUnavailable(env);if(db)return db;
  const body=await readJson(request,env);if(!body)return json({ok:false,error:"INVALID_JSON_OR_BODY_TOO_LARGE"},400);
  const requestedPlan=String(body.server_code??body.plan_code??"").trim().toUpperCase();
  const serverCode=({DE:"DE",GERMANY:"DE",GB:"GB",UK:"GB",US:"US",USA:"US","UNITED STATES":"US",TR:"TR",TURKEY:"TR",TURKIYE:"TR","TÜRKIYE":"TR","100GB":"DE","50GB":"GB","10GB":"US","20GB":"TR"} as Record<string,string>)[requestedPlan]||"";
  if(!serverCode)return json({ok:false,error:"INVALID_SERVER",allowed:["DE","GB","US","TR"]},400);
  const basePlan=({DE:{name:"Route 01",quota:100*1024**3,quotaGb:100},GB:{name:"Route 02",quota:50*1024**3,quotaGb:50},US:{name:"Route 03",quota:10*1024**3,quotaGb:10},TR:{name:"Route 04",quota:20*1024**3,quotaGb:20}} as const)[serverCode as "DE"|"GB"|"US"|"TR"];
  // Reject invalid VIP credentials before checking live route availability, so
  // validation results stay deterministic even while a node is temporarily offline.
  const vipCode=typeof body.vip_code==="string"?body.vip_code.trim():"";
  if(vipCode.length>128)return json({ok:false,error:"INVALID_VIP_CODE"},400);
  const vipDigest=await sha256(vipCode);
  const vipType=resolveVipTypeFromDigest(vipDigest);
  const vipUnlimited=vipType==="unlimited";
  const vipNoExpiry=vipType!==null;
  if(vipCode&&!vipNoExpiry)return json({ok:false,error:"INVALID_VIP_CODE"},400);
  // Subscription issuance must never trust stale node health. The refresh is
  // cached per isolate, so this normally adds no probe cost during the cache window.
  try {
    await ensureRadarFresh(env);
  } catch (error) {
    console.error("ZERYNX_RADAR_ISSUANCE_REFRESH_FAILURE", error instanceof Error ? error.message : "unknown");
    return json({ok:false,error:"RADAR_UNAVAILABLE"},503);
  }
  const routeNode=await env.DB!.prepare("SELECT id, enabled, status, last_check_at FROM nodes WHERE id=? LIMIT 1").bind(serverCode).first<Record<string,unknown>>();
  const routeCheckedAt=Date.parse(String(routeNode?.last_check_at||""));
  const routeFresh=Number.isFinite(routeCheckedAt)&&Date.now()-routeCheckedAt<=120_000;
  if(!routeNode||Number(routeNode.enabled)!==1||routeNode.status!=="online"||!routeFresh) {
    return json({ok:false,error:"SERVER_UNAVAILABLE"},503);
  }
  const rawQuota = body.quota_gb ?? body.plan_gb ?? (/^(\d{1,4})GB$/i.exec(String(body.plan_code || ""))?.[1] ?? null);
  const selectedQuotaGb = rawQuota === null ? basePlan.quotaGb : Number(rawQuota);
  if (!vipNoExpiry && selectedQuotaGb !== basePlan.quotaGb) return json({ok:false,error:"CUSTOM_QUOTA_REQUIRES_VIP_CODE"},403);
  if (vipNoExpiry && !vipUnlimited && (!Number.isInteger(selectedQuotaGb) || ![5,10,20,50,100].includes(selectedQuotaGb))) return json({ok:false,error:"INVALID_QUOTA_SELECTION",allowed_gb:[5,10,20,50,100]},400);
  const quotaBytes=vipUnlimited?null:selectedQuotaGb*1024**3,unlimitedExpiry=vipNoExpiry;
  const createdAt=new Date().toISOString();
  const expiresAt=unlimitedExpiry?"9999-12-31T23:59:59.000Z":new Date(Date.now()+7*86400000).toISOString();
  const ownerIp=request.headers.get("CF-Connecting-IP")||"";if(!ownerIp)return json({ok:false,error:"CLIENT_IP_UNAVAILABLE"},503);const ownerIpHash=await sha256("zerynx-owner-ip:"+ownerIp);
  const id=crypto.randomUUID(),userId=crypto.randomUUID();

  const token=crypto.randomUUID().replaceAll("-","")+crypto.randomUUID().replaceAll("-","");
  const clientUuid=crypto.randomUUID(),tokenHash=await sha256(token),uuidHash=await sha256(clientUuid.toLowerCase());
  const hosts=await getEdgeWorkerHosts(request,env,serverCode),tag=({DE:"Route 01",GB:"Route 02",US:"Route 03",TR:"Route 04"} as const)[serverCode as "DE"|"GB"|"US"|"TR"];
  let baseConfigs: Awaited<ReturnType<typeof generateEdgeTransportProfiles>>;
  try {
    baseConfigs = await generateEdgeTransportProfiles(clientUuid, hosts, serverCode.toLowerCase(), env.RADAR_DB, 0, token);
  } catch (error) {
    console.error("ZERYNX_CONFIG_GENERATION_FAILURE", error instanceof Error ? error.stack : String(error));
    return json({ ok: false, error: "CONFIG_GENERATION_FAILED" }, 503);
  }
  const { sha224Hex } = await import("./sha224");
  const trojanHash=sha224Hex(clientUuid);
  let generatedConfigs = baseConfigs;
  let validationSummary: Record<string, number | boolean> = { required: false, tested: 0, verified: 0, replaced: 0, kept_after_three_timeouts: 0 };
  try {
    const validation = await validateGeneratedConfigs(baseConfigs, clientUuid, hosts, serverCode.toLowerCase(), env, id, undefined, token);
    generatedConfigs = validation.configs;
    validationSummary = validation.summary;
  } catch (error) {
    const failure = error instanceof Error ? error.message : "UNKNOWN_CONFIG_VALIDATION_FAILURE";
    const diagnosticId = request.headers.get("cf-ray") || crypto.randomUUID();
    console.error("ZERYNX_CONFIG_TESTING_FAILURE", JSON.stringify({ diagnostic_id: diagnosticId, failure, stack: error instanceof Error ? error.stack : undefined }));
    // Keep public errors generic; expose only a bounded machine-readable failure code to authenticated admin diagnostics.
    const diagnosticCode = failure.replace(/[^A-Za-z0-9_:.\-]/g, "_").slice(0, 160);
    return json({ ok: false, error: "CONFIG_VALIDATION_FAILED", diagnostic_id: diagnosticId, ...(!publicRequest ? { diagnostic_code: diagnosticCode } : {}) }, 503);
  }
  const configUris=generatedConfigs.map((item)=>item.uri);
  if(publicRequest){
    try{
      const lockUntil=new Date(Date.now()+7*86400000).toISOString();
      // Atomically refuse issuance when this IP already owns a live subscription.
      // Keep the active-subscription check inside the lock INSERT to close concurrent-request races.
      const lock=await env.DB!.prepare(
        "INSERT INTO ip_issue_limits (owner_ip_hash,expires_at,subscription_id,created_at) " +
        "SELECT ?,?,?,? WHERE NOT EXISTS (" +
        "SELECT 1 FROM subscriptions WHERE owner_ip_hash=? AND status='active' AND expires_at>? " +
        "AND (quota_bytes IS NULL OR used_bytes < quota_bytes)) " +
        "ON CONFLICT(owner_ip_hash) DO UPDATE SET expires_at=excluded.expires_at,subscription_id=excluded.subscription_id,created_at=excluded.created_at " +
        "WHERE ip_issue_limits.expires_at <= ?"
      ).bind(ownerIpHash,lockUntil,id,createdAt,ownerIpHash,createdAt,createdAt).run();
      if(!Number(lock.meta?.changes||0)){
        const active=await env.DB!.prepare(
          "SELECT expires_at,unlimited_expiry FROM subscriptions WHERE owner_ip_hash=? AND status='active' " +
          "AND expires_at>? AND (quota_bytes IS NULL OR used_bytes < quota_bytes) ORDER BY created_at DESC LIMIT 1"
        ).bind(ownerIpHash,createdAt).first<{expires_at:string;unlimited_expiry:number}>();
        if(active)return json({ok:false,error:"ACTIVE_SUBSCRIPTION_EXISTS",expires_at:active.unlimited_expiry?null:active.expires_at,unlimited_expiry:Boolean(active.unlimited_expiry)},409);
        return json({ok:false,error:"RATE_LIMITED",retry_after:604800},429,{"retry-after":"604800"});
      }
    }catch{return json({ok:false,error:"IP_ISSUANCE_LOCK_FAILED"},503);}
  }
  // country_code is a legacy column constrained by the original schema to DE/GB.
  // server_code is the authoritative field for all four current plans.
  const countryCode=serverCode==="DE"?"DE":"GB",planCode=vipUnlimited?"UNLIMITED":selectedQuotaGb+"GB";
  try{
    const statements=[
      env.DB!.prepare("INSERT INTO subscriptions (id,user_id,token_hash,status,expires_at,quota_bytes,used_bytes,country_code,server_code,unlimited_expiry,created_at,owner_ip_hash) VALUES (?,?,?,'active',?,?,0,?,?,?,?,?)").bind(id,userId,tokenHash,expiresAt,quotaBytes,countryCode,serverCode,unlimitedExpiry?1:0,createdAt,ownerIpHash),
      env.DB!.prepare("INSERT INTO client_credentials (id,subscription_id,uuid_hash,trojan_hash) VALUES (?,?,?,?)").bind(crypto.randomUUID(),id,uuidHash,trojanHash),
      // Persist all 24 validated profiles: 8 VLESS, 8 Trojan and 8 Shadowsocks.
      ...generatedConfigs.map(item=>env.DB!.prepare("INSERT INTO config_profiles (id,subscription_id,protocol,display_name,config_uri,enabled) VALUES (?,?,?,?,?,1)").bind(crypto.randomUUID(),id,item.protocol,item.display_name,item.uri)),
      env.DB!.prepare("INSERT INTO audit_events (id,event_type,subject_id,detail_json) VALUES (?,'subscription.created',?,?)").bind(crypto.randomUUID(),id,JSON.stringify({server_code:serverCode,plan_code:planCode,validity_days:unlimitedExpiry?null:7,vip:vipUnlimited?"unlimited":vipNoExpiry?"expiry_only":"none",config_validation:validationSummary}))
    ];
    await env.DB!.batch(statements);
    const subscriptionUrl=new URL("/api/v1/subscriptions/"+token,request.url).toString();
    const dashboardUrl="https://zerynxitc.github.io/subscription.html?token="+token;
    return json({ok:true,subscription:{id,server_code:serverCode,plan_code:planCode,plan_name:"ZERYNX "+tag+" "+(vipUnlimited?"Unlimited":planCode),quota_gb:vipUnlimited?null:selectedQuotaGb,quota_bytes:quotaBytes,unlimited_expiry:unlimitedExpiry,validity_days:unlimitedExpiry?null:7,expires_at:unlimitedExpiry?null:expiresAt},subscription_url:subscriptionUrl,dashboard_url:dashboardUrl,subscription_feed_url:subscriptionUrl,config_uri:configUris[0],config_count:configUris.length,configurations:generatedConfigs.map(({profile_id,display_name,protocol,uri})=>({id:profile_id,name:display_name,protocol,uri})),config_validation:{uri_structure:"passed",automated_test:validationSummary,protocols:["VLESS","Trojan","Shadowsocks"],transport:"WebSocket + TLS",profiles:generatedConfigs.map(({profile_id,display_name,protocol})=>({id:profile_id,name:display_name,protocol}))},transport_profiles:generatedConfigs.map(({profile_id,display_name,protocol})=>({id:profile_id,label:display_name,protocol})),token},201);
  }catch(error){
    if(publicRequest){
      try{await env.DB!.prepare("DELETE FROM ip_issue_limits WHERE owner_ip_hash=? AND subscription_id=?").bind(ownerIpHash,id).run();}
      catch(cleanupError){console.error("ZERYNX_ISSUANCE_LOCK_CLEANUP_FAILURE",cleanupError instanceof Error?cleanupError.message:String(cleanupError));}
    }
    const message=error instanceof Error?error.message:String(error);
    const diagnosticId=request.headers.get("cf-ray")||crypto.randomUUID();
    if(message.includes("SERVER_CAPACITY_REACHED")||message.includes("COUNTRY_CAPACITY_REACHED"))
      return json({ok:false,error:"SERVER_CAPACITY_REACHED",diagnostic_id:diagnosticId},409);
    const errorCode=message.includes("SERVER_PLAN_QUOTA_MISMATCH")?"SUBSCRIPTION_PLAN_CONSTRAINT_FAILED"
      :(message.includes("MAX_EIGHT_CONFIG_PROFILES")||message.includes("MAX_32_CONFIG_PROFILES"))?"SUBSCRIPTION_PROFILE_LIMIT_FAILED"
      :message.includes("SERVER_CAPACITY_REACHED")||message.includes("COUNTRY_CAPACITY_REACHED")?"SERVER_CAPACITY_REACHED"
      :message.includes("CHECK constraint failed")?"SUBSCRIPTION_DATA_CONSTRAINT_FAILED"
      :message.includes("no such column")?"SUBSCRIPTION_SCHEMA_COLUMN_MISSING"
      :message.includes("no such table")?"SUBSCRIPTION_SCHEMA_MISSING"
      :message.includes("FOREIGN KEY constraint failed")?"SUBSCRIPTION_RELATION_FAILED"
      :message.includes("UNIQUE constraint failed")?"SUBSCRIPTION_DUPLICATE_DATA"
      :message.includes("NOT NULL constraint failed")?"SUBSCRIPTION_REQUIRED_DATA_MISSING"
      :"SUBSCRIPTION_CREATE_FAILED";
    const planDiagnostic = {
      server_code: serverCode,
      country_code: countryCode,
      quota_bytes: quotaBytes,
      selected_quota_gb: selectedQuotaGb,
      base_quota_gb: basePlan.quotaGb,
      unlimited_expiry: unlimitedExpiry
    };
    console.error("ZERYNX_SUBSCRIPTION_CREATE_FAILURE",JSON.stringify({
      diagnostic_id:diagnosticId,stage:"subscription_batch",...planDiagnostic,
      error_code:errorCode,error_name:error instanceof Error?error.name:"UnknownError",
      error_message:message.slice(0,500),stack:error instanceof Error?error.stack:undefined
    }));
    return json({
      ok:false,error:errorCode,stage:"subscription_persist",diagnostic_id:diagnosticId,
      ...(publicRequest ? {} : { debug: planDiagnostic })
    },503);
  }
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

const SUBSCRIPTION_EDGE_PROBE_TIMEOUT_MS = 1800;
const SUBSCRIPTION_EDGE_PROBE_CACHE_MS = 20_000;
const subscriptionEdgeProbeCache = new Map<string, { ok: boolean; checkedAt: number }>();

async function probeSubscriptionEdge(host: string): Promise<boolean> {
  const now = Date.now();
  const cached = subscriptionEdgeProbeCache.get(host);
  if (cached && now - cached.checkedAt < SUBSCRIPTION_EDGE_PROBE_CACHE_MS) return cached.ok;
  let ok = false;
  try {
    const response = await fetch("https://" + host + "/api/v1/health", {
      method: "GET",
      headers: { "accept": "application/json", "cache-control": "no-store" },
      signal: AbortSignal.timeout(SUBSCRIPTION_EDGE_PROBE_TIMEOUT_MS),
      redirect: "manual"
    });
    ok = response.ok;
    try { await response.body?.cancel(); } catch {}
  } catch (error) {
    console.warn("ZERYNX_SUBSCRIPTION_EDGE_TIMEOUT", host, error instanceof Error ? error.message : "unknown");
  }
  subscriptionEdgeProbeCache.set(host, { ok, checkedAt: now });
  if (subscriptionEdgeProbeCache.size > 32) {
    for (const [key, value] of subscriptionEdgeProbeCache) {
      if (now - value.checkedAt > SUBSCRIPTION_EDGE_PROBE_CACHE_MS * 2) subscriptionEdgeProbeCache.delete(key);
    }
  }
  return ok;
}

async function getSubscriptionHealthyHosts(request: Request, env: Env, route: string): Promise<string[]> {
  const candidates = await getEdgeWorkerHosts(request, env, route);
  if (!candidates.length) return [];
  const checks = await Promise.all(candidates.map(async (host) => ({
    host,
    ok: await probeSubscriptionEdge(host)
  })));
  const healthy = checks.filter((item) => item.ok).map((item) => item.host);
  if (healthy.length) {
    console.log("ZERYNX_SUBSCRIPTION_EDGE_POOL", JSON.stringify({
      route,
      healthy: healthy.length,
      checked: checks.length,
      replaced: checks.length - healthy.length
    }));
    return healthy;
  }
  console.warn("ZERYNX_SUBSCRIPTION_EDGE_PROBE_ALL_FAILED", route);
  return candidates;
}

async function latestSubscriptionProfiles(
  request: Request,
  env: Env,
  subscriptionId: string,
  serverCode: string,
  shadowsocksPassword?: string
): Promise<Array<{ id: string; protocol: string; name: string; uri: string }>> {
  const stored = await env.DB!.prepare(
    "SELECT id, protocol, display_name, config_uri, enabled FROM config_profiles WHERE subscription_id = ? ORDER BY enabled DESC, created_at, id LIMIT 32"
  ).bind(subscriptionId).all<Record<string, unknown>>();
  const rows = stored.results || [];
  const fallback = rows.map((row) => ({
    id: String(row.id),
    protocol: String(row.protocol),
    name: String(row.display_name),
    uri: String(row.config_uri)
  })).filter((profile, index) => Number(rows[index]?.enabled) === 1 && profile.uri);
  // Rebuild feeds with the current generator so improvements automatically
  // reach existing subscription links without asking users to recreate them.
  // Older subscriptions may have only a Trojan profile or disabled legacy rows.
  // Read every retained profile to recover the shared credential, but only expose
  // enabled legacy rows when the current generator cannot rebuild the feed.
  const clientUuid = extractClientUuidFromStoredProfiles(rows);
  if (!clientUuid || !shadowsocksPassword) return fallback;
  try {
    const route = String(serverCode || "global").toLowerCase();
    const hosts = await getSubscriptionHealthyHosts(request, env, serverCode);
    const generated = await generateEdgeTransportProfiles(clientUuid, hosts, route, env.RADAR_DB, 0, shadowsocksPassword);
    return [...generated.map((profile) => ({
      id: profile.profile_id,
      protocol: profile.protocol,
      name: profile.display_name,
      uri: profile.uri
    })), ...fallback.filter(profile => profile.protocol === "shadowsocks-ws-tls")];
  } catch (error) {
    console.error("ZERYNX_LATEST_PROFILE_REBUILD_FAILURE", error instanceof Error ? error.message : "unknown");
    return fallback;
  }
}

async function subscriptionFeed(request: Request, env: Env, token: string): Promise<Response> {
  const db=dbUnavailable(env);if(db)return db;
  if(!/^[A-Za-z0-9_-]{24,160}$/.test(token))return new Response("not found",{status:404});
  try{
    const hash=await sha256(token);
    const row=await env.DB!.prepare("SELECT id,status,expires_at,created_at,unlimited_expiry,quota_bytes,used_bytes,upload_bytes,download_bytes,server_code FROM subscriptions WHERE token_hash=? LIMIT 1").bind(hash).first<Record<string,unknown>>();
    if(!row)return new Response("not found",{status:404});
    const storedExpiry=Date.parse(String(row.expires_at));const createdMs=Date.parse(String(row.created_at||""));const legacyExpiry=Number(row.unlimited_expiry||0)===1?storedExpiry:(Number.isFinite(createdMs)?Math.min(storedExpiry,createdMs+7*86400000):storedExpiry);const active=row.status==="active"&&legacyExpiry>Date.now()&&(row.quota_bytes===null||Number(row.used_bytes||0)<Number(row.quota_bytes));
    if(!active)return new Response("subscription inactive",{status:410,headers:{"Cache-Control":"no-store"}});
    const profiles=await latestSubscriptionProfiles(request,env,String(row.id),String(row.server_code||"global"),token);
    const uris=profiles.map(profile=>profile.uri).filter(Boolean);
    if(!uris.length)return new Response("no profiles",{status:404});
    return new Response(btoa(uris.join("\n")+"\n"),{status:200,headers:{"Content-Type":"text/plain; charset=utf-8","Cache-Control":"no-store, no-cache, must-revalidate","Profile-Title":"base64:WkVSWU5Y","Subscription-Userinfo":"upload="+Number(row.upload_bytes||0)+"; download="+Number(row.download_bytes||0)+"; total="+(row.quota_bytes===null?"0":Number(row.quota_bytes))+"; expire="+(Number(row.unlimited_expiry||0)===1?"0":Math.floor(legacyExpiry/1000))}});
  }catch{return new Response("subscription unavailable",{status:503,headers:{"Cache-Control":"no-store"}});}
}

function profileFromUri(uri: string, index: number) {
  const parsed = new URL(uri);
  const protocol = parsed.protocol === "vless:" ? "vless" : parsed.protocol === "trojan:" ? "trojan" : parsed.protocol === "ss:" ? "shadowsocks" : "";
  const name = parsed.hash ? decodeURIComponent(parsed.hash.slice(1)) : "ZERYNX-" + (index + 1);
  if (protocol === "shadowsocks") {
    const decoded = atob(decodeURIComponent(parsed.username));
    const split = decoded.indexOf(":");
    if (split < 1 || decoded.slice(0, split) !== "aes-256-gcm") throw new Error("SHADOWSOCKS_CIPHER_UNSUPPORTED");
    const plugin = parsed.searchParams.get("plugin") || "";
    const parts = plugin.split(";");
    if (parts[0] !== "v2ray-plugin" || !parts.includes("tls")) throw new Error("SHADOWSOCKS_PLUGIN_UNSUPPORTED");
    const options = Object.fromEntries(parts.slice(1).map(part => { const i=part.indexOf("="); return i<0?[part,"true"]:[part.slice(0,i),part.slice(i+1)]; }));
    return { id:"zerynx-"+(index+1), name, protocol:"shadowsocks" as const, transport:"websocket" as const,
      server:parsed.hostname, port:Number(parsed.port||443), password:decoded.slice(split+1), method:"aes-256-gcm",
      tls:true, sni:String(options.host||parsed.hostname), path:String(options.path||"/"), enabled:true };
  }
  if (!protocol || parsed.searchParams.get("type") !== "ws") throw new Error("SUBSCRIPTION_TRANSPORT_UNSUPPORTED");
  const credential = decodeURIComponent(parsed.username);
  return {
    id: "zerynx-" + (index + 1), name, protocol: protocol as "vless" | "trojan",
    transport: "websocket" as const, server: parsed.hostname, port: Number(parsed.port || 443),
    ...(protocol === "vless" ? { uuid: credential } : { password: credential }),
    tls: parsed.searchParams.get("security") === "tls", sni: parsed.searchParams.get("sni") || parsed.hostname,
    path: parsed.searchParams.get("path") || "/", enabled: true
  };
}

async function subscriptionClientExport(request: Request, env: Env, token: string, format: "clash" | "sing-box"): Promise<Response> {
  const feed = await subscriptionFeed(request, env, token);
  if (!feed.ok) return feed;
  try {
    const encoded = await feed.text();
    const decoded = atob(encoded.trim());
    const uris = decoded.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
    if (!uris.length || uris.length > 32) return new Response("invalid subscription profile set", { status: 422, headers: { "cache-control": "no-store" } });
    const profiles = uris.map(profileFromUri);
    if (format === "sing-box") {
      const { toSingBox } = await import("./zerynx-services.ts");
      const outbounds = profiles.map(profile => toSingBox(profile));
      outbounds.push({ type: "direct", tag: "direct" });
      outbounds.push({ type: "block", tag: "block" });
      return new Response(JSON.stringify({ log: { level: "warn" }, outbounds, route: { final: outbounds[0].tag } }, null, 2), {
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "profile-title": "ZERYNX Sing-box" }
      });
    }
    const { toClashProxy } = await import("./zerynx-services.ts");
    const proxies = profiles.map(profile => toClashProxy(profile));
    const names = proxies.map(proxy => String(proxy.name));
    const document = { "mixed-port": 7890, "allow-lan": false, mode: "rule", "log-level": "info", proxies,
      "proxy-groups": [{ name: "ZERYNX", type: "select", proxies: [...names, "DIRECT"] }] };
    return new Response(JSON.stringify(document, null, 2), {
      headers: { "content-type": "application/yaml; charset=utf-8", "cache-control": "no-store", "profile-title": "ZERYNX Clash" }
    });
  } catch (error) {
    console.error("ZERYNX_SUBSCRIPTION_EXPORT_FAILURE", error instanceof Error ? error.message : "unknown");
    return new Response("subscription export unavailable", { status: 503, headers: { "cache-control": "no-store" } });
  }
}

async function subscription(request: Request, env: Env, token: string): Promise<Response> {
  const db = dbUnavailable(env);
  if (db) return db;
  if (!/^[A-Za-z0-9_-]{24,160}$/.test(token)) return json({ ok: false, error: "NOT_FOUND" }, 404);
  try {
    const tokenHash = await sha256(token);
    const row = await env.DB!.prepare(
      "SELECT s.id, s.status, s.expires_at, s.created_at, s.quota_bytes, s.used_bytes, s.upload_bytes, s.download_bytes, s.last_usage_at, s.country_code, s.server_code, s.unlimited_expiry FROM subscriptions s WHERE s.token_hash = ? LIMIT 1"
    ).bind(tokenHash).first<Record<string, unknown>>();
    if (!row) return json({ ok: false, error: "NOT_FOUND" }, 404);
    const storedExpiryMs = Date.parse(String(row.expires_at));
    if (!Number.isFinite(storedExpiryMs)) return json({ ok: false, error: "INVALID_SUBSCRIPTION_EXPIRY" }, 503);
    const createdMs = Date.parse(String(row.created_at || ""));
    const expiryMs = Number(row.unlimited_expiry || 0) === 1 || !Number.isFinite(createdMs)
      ? storedExpiryMs
      : Math.min(storedExpiryMs, createdMs + 7 * 86400000);
    const expired = expiryMs <= Date.now();
    const status = expired && row.status === "active" ? "expired" : row.status;
    if (status !== row.status) {
      await env.DB!.prepare("UPDATE subscriptions SET status = 'expired', updated_at = ? WHERE id = ?")
        .bind(new Date().toISOString(), row.id).run();
    }
    const used = Number(row.used_bytes || 0);
    const quota = row.quota_bytes === null ? null : Number(row.quota_bytes);
    const quotaExhausted = quota !== null && used >= quota;
    const accessEnabled = status === "active" && !quotaExhausted;
    const profiles = accessEnabled
      ? await latestSubscriptionProfiles(request, env, String(row.id), String(row.server_code || "global"), token)
      : [];
    const activeSessionCutoff = new Date(Date.now() - 90_000).toISOString();
    await env.DB!.prepare("DELETE FROM active_sessions WHERE subscription_id = ? AND last_seen_at < ?")
      .bind(row.id, activeSessionCutoff).run();
    const activeSessionCount = await env.DB!.prepare(
      "SELECT COUNT(*) AS active_connections FROM active_sessions WHERE subscription_id = ? AND last_seen_at >= ?"
    ).bind(row.id, activeSessionCutoff).first<{ active_connections: number }>();
    const unlimitedConnections = row.quota_bytes === null && Number(row.unlimited_expiry || 0) === 1;
    return json({
      ok: true,
      subscription: {
        status: quotaExhausted && status === "active" ? "quota_exhausted" : status,
        access_enabled: accessEnabled,
        expires_at: Number(row.unlimited_expiry || 0) === 1 ? null : row.expires_at,
        seconds_remaining: Number(row.unlimited_expiry || 0) === 1 ? null : Math.max(0, Math.floor((Date.parse(String(row.expires_at)) - Date.now()) / 1000)),
        unlimited_expiry: Number(row.unlimited_expiry || 0) === 1,
        usage_bytes: used,
        upload_bytes: Number(row.upload_bytes || 0),
        download_bytes: Number(row.download_bytes || 0),
        quota_bytes: quota,
        remaining_bytes: quota === null ? null : Math.max(0, quota - used),
        usage_percent: quota && quota > 0 ? Math.min(100, Math.round((used / quota) * 10000) / 100) : null,
        last_usage_at: row.last_usage_at,
        active_connections: Number(activeSessionCount?.active_connections || 0),
        connection_limit: unlimitedConnections ? null : 5,
        unlimited_connections: unlimitedConnections,
        country_code: row.country_code,
        server_code: row.server_code,
        plan_name: "ZERYNX " + (({ DE: "Route 01", GB: "Route 02", US: "Route 03", TR: "Route 04" } as Record<string,string>)[String(row.server_code || row.country_code)] || "Global") + " " + (quota === null ? "Unlimited" : Math.round(quota / 1024**3) + "GB"),
        configs: profiles
      }
    }, 200, { "X-Zerynx-Subscription-Mode": "status" });
  } catch {
    return json({ ok: false, error: "SUBSCRIPTION_LOOKUP_FAILED" }, 503);
  }
}

async function ingestUsage(request: Request, env: Env): Promise<Response> {
  if (!authorized(request, internalToken(env, "usage"))) return json({ ok: false, error: "UNAUTHORIZED" }, 401);
  const db = dbUnavailable(env);
  if (db) return db;
  const body = await readJson(request, env);
  if (!body) return json({ ok: false, error: "INVALID_JSON_OR_BODY_TOO_LARGE" }, 400);
  const subscriptionId = typeof body.subscription_id === "string" ? body.subscription_id : "";
  const eventId = typeof body.event_id === "string" ? body.event_id : "";
  const rawOccurredAt = typeof body.occurred_at === "string" ? body.occurred_at : new Date().toISOString();
  const occurredMs = Date.parse(rawOccurredAt);
  const occurredAt = Number.isFinite(occurredMs) && occurredMs <= Date.now() + 300_000
    ? new Date(occurredMs).toISOString()
    : "";
  const upload = Number(body.upload_bytes);
  const download = Number(body.download_bytes);
  const nodeId = typeof body.node_id === "string" ? body.node_id : null;
  if (!subscriptionId || subscriptionId.length > 128 || !eventId || eventId.length > 160 || !occurredAt || !Number.isSafeInteger(upload) || !Number.isSafeInteger(download) || upload < 0 || download < 0 || upload + download > Number.MAX_SAFE_INTEGER) {
    return json({ ok: false, error: "INVALID_USAGE_EVENT" }, 400);
  }
  try {
    await env.DB!.prepare(
      "INSERT OR IGNORE INTO usage_events (id, subscription_id, node_id, upload_bytes, download_bytes, source_event_id, occurred_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).bind(crypto.randomUUID(), subscriptionId, nodeId, upload, download, eventId, occurredAt).run();
    // The D1 insert trigger updates the subscription counter exactly once per event.
    const totals = await env.DB!.prepare(
      "SELECT used_bytes, last_usage_at FROM subscriptions WHERE id = ? LIMIT 1"
    ).bind(subscriptionId).first<{ used_bytes: number; last_usage_at: string | null }>();
    if (!totals) return json({ ok: false, error: "SUBSCRIPTION_NOT_FOUND" }, 404);
    return json({ ok: true, usage_bytes: Number(totals.used_bytes || 0), last_usage_at: totals.last_usage_at });
  } catch {
    return json({ ok: false, error: "USAGE_INGEST_FAILED" }, 503);
  }
}

async function validateVip(request: Request, env: Env): Promise<Response> {
  const body=await readJson(request,env);if(!body)return json({ok:false,error:"INVALID_JSON_OR_BODY_TOO_LARGE"},400);
  const code=typeof body.code==="string"?body.code.trim():"";
  if(!code||code.length>128)return json({ok:false,error:"INVALID_VIP_CODE"},400);
  const digest=await sha256(code);
  if(digest==="a1a90343c964f4c58555d5ea78cf5e863d27e989646af0ce5b797904a2c2e8f9")return json({ok:true,type:"unlimited"});
  if(digest==="1f6a138f8629fe94feff829a4f3037c850b0260b2dbc13262816bf37926caf9e")return json({ok:true,type:"expiry_only"});
  return json({ok:false,error:"INVALID_VIP_CODE"},400);
}
async function adminCoreI7(request: Request, env: Env): Promise<Response> {
  if (!authorized(request, internalToken(env, "admin"))) return json({ ok: false, error: "UNAUTHORIZED" }, 401);
  try {
    validateWorkerLayout();
    return json({
      ok: true,
      system: "ZERYNX CORE QUAD",
      status: "design_ready_not_deployed",
      worker_count: TOTAL_WORKER_COUNT,
      main_worker_count: MAIN_WORKER_COUNT,
      recovery_worker_count: RECOVERY_WORKER_COUNT,
      logical_core_count: CORE_COUNT,
      radar_tasks: { total: CORE_COUNT * 10, ip: CORE_COUNT * 5, dns: CORE_COUNT * 5, radar_workers: WORKER_LAYOUT.filter(worker => worker.role === "radar").length },
      logical_components_per_core: { repositories: 6, engines: 4, gateway_paths: 4, d1_partitions: 3, kv_partitions: 2, optimizers: 2 },
      physical_storage: { d1_databases: 3, kv_namespaces: 2 },
      subscription_profiles: { total: 24, vless: 8, trojan: 8, shadowsocks: 8 },
      tester_worker_count: WORKER_LAYOUT.filter(worker => worker.role === "tester").length,
      worker_layout: WORKER_LAYOUT,
      cores: Array.from({ length: CORE_COUNT }, (_, index) => getCoreTopology(index + 1)),
      storage_note: "Four server-bound logical cores share exactly three physical D1 databases and two physical KV namespaces; logical partitions are not extra Cloudflare resources.",
      production_mutation: false
    });
  } catch (error) {
    console.error("ZERYNX_CORE_I7_MANIFEST_FAILURE", error instanceof Error ? error.message : "unknown");
    return json({ ok: false, error: "CORE_I7_MANIFEST_UNAVAILABLE" }, 503);
  }
}

async function handle(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (request.method === "OPTIONS") {
    const origin = request.headers.get("Origin") || "";
    if (origin && !getAllowedOrigins(env).includes(origin)) return json({ ok: false, error: "ORIGIN_NOT_ALLOWED" }, 403);
    return new Response(null, { status: 204, headers: corsHeaders(request, env) });
  }
  if (path === "/" && request.method === "GET") return coreHealth(env);
  if ((path === "/health" || path === "/api/v1/health") && request.method === "GET") return coreHealth(env);
  if (path === "/api/v1/radar" && request.method === "GET") return radar(env, ctx);
  if (path === "/api/v1/admin/overview" && request.method === "GET") return adminOverview(request, env);
  if (path === "/api/v1/admin/core-i7" && request.method === "GET") return adminCoreI7(request, env);
  if (path === "/api/v1/admin/subscriptions" && request.method === "GET") return adminSubscriptions(request, env);
  if (path === "/api/v1/admin/nodes" && request.method === "GET") return adminNodes(request, env);
  if (path === "/api/v1/admin/events" && request.method === "GET") return adminEvents(request, env);
  const statusMatch = path.match(/^\/api\/v1\/admin\/subscriptions\/([A-Za-z0-9_-]+)\/status$/);
  if (statusMatch && request.method === "POST") return setAdminSubscriptionStatus(request, env, statusMatch[1]);
  const revokeMatch = path.match(/^\/api\/v1\/admin\/subscriptions\/([A-Za-z0-9_-]+)\/revoke$/);
  if (revokeMatch && request.method === "POST") return revokeAdminSubscription(request, env, revokeMatch[1]);
  if (path === "/api/v1/capacity" && request.method === "GET") return capacity(env, ctx);
  if (path === "/api/v1/admin/radar/probe" && request.method === "POST") return runAdminRadarProbe(request, env);
  if (path === "/api/v1/admin/nodes" && request.method === "POST") return upsertNode(request, env);
  if (path === "/api/v1/admin/connectivity" && request.method === "GET") {
    if (!authorized(request, internalToken(env, "admin"))) return json({ ok: false, error: "UNAUTHORIZED" }, 401);
    const limited = await enforceRateLimit(request, env, "admin-connectivity-probe", 3, 60);
    if (limited) return limited;
    const { connect } = await import("cloudflare:sockets");
    const { probeCriticalServices } = await import("./connectivity-diagnostics");
    const connector = (hostname: string, port: number) => connect({ hostname, port });
    const result = await probeCriticalServices(connector);
    return json({ ok: true, ...result });
  }
  if (path === "/api/v1/admin/subscriptions" && request.method === "POST") {
    if (!authorized(request, internalToken(env, "admin"))) return json({ ok: false, error: "UNAUTHORIZED" }, 401);
    return createSubscription(request, env, false, ctx);
  }
  if (path === "/api/v1/usage/report" && request.method === "POST") return ingestUsage(request, env);
  if (path === "/api/v1/vip/validate" && request.method === "POST") {
    const limited = await enforceRateLimit(request, env, "vip-validate", 5, 600);
    if (limited) return limited;
    return validateVip(request, env);
  }
  if (path === "/api/v1/configs/create" && request.method === "POST") {
    const limited = await enforceRateLimit(request, env, "public-config-create", 5, 600);
    if (limited) return limited;
    return createSubscription(request, env, true, ctx);
  }
  const singBoxMatch = path.match(/^\/api\/v1\/subscriptions\/([A-Za-z0-9_-]+)\/sing-box$/);
  if (singBoxMatch && request.method === "GET") return subscriptionClientExport(request, env, singBoxMatch[1], "sing-box");
  const clashMatch = path.match(/^\/api\/v1\/subscriptions\/([A-Za-z0-9_-]+)\/clash$/);
  if (clashMatch && request.method === "GET") return subscriptionClientExport(request, env, clashMatch[1], "clash");
  const feedMatch = path.match(/^\/api\/v1\/subscriptions\/([A-Za-z0-9_-]+)\/feed$/);
  if (feedMatch && request.method === "GET") return subscriptionFeed(request, env, feedMatch[1]);
  const match = path.match(/^\/api\/v1\/subscriptions\/([A-Za-z0-9_-]+)$/);
  if (match && request.method === "GET") {
    // One canonical URL: browser navigation opens the status dashboard; client imports receive a base64 feed.
    const mode = request.headers.get("X-Zerynx-Subscription-Mode") || "";
    const accept = request.headers.get("Accept") || "";
    const userAgent = request.headers.get("User-Agent") || "";
    const knownClient = /v2ray|clash|mihomo|sing[- ]?box|hiddify|nekobox|shadowrocket|stash|surge|quantumult|karing|streisand/i.test(userAgent);
    const browserNavigation = request.headers.get("Sec-Fetch-Dest") === "document" || (accept.includes("text/html") && !knownClient);
    if (browserNavigation) {
      const dashboard = "https://zerynxitc.github.io/subscription.html?token=" + encodeURIComponent(match[1]);
      return Response.redirect(dashboard, 302);
    }
    if (mode === "status") return subscription(request, env, match[1]);
    return subscriptionFeed(request, env, match[1]);
  }
  return json({ ok: false, error: "NOT_FOUND" }, 404);
}

// Keep the production Worker entrypoint static; do not wrap this module in a runtime dynamic import.
// The deployed script name is the canonical zerynx-engine-prod service bound by Cloudflare Pages.
export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      const url = new URL(request.url);
      const normalizedPath = url.pathname.replace(/\/+$/, "") || "/";
      if (normalizedPath === "/api/v1/ping" && request.method === "GET") {
        return json({ ok: true, probe: "edge-rtt", timestamp: Date.now() }, 200, corsHeaders(request, env));
      }
      if ((normalizedPath === "/panel/admin" || normalizedPath === "/panel/admin/") && request.method === "GET") {
        const { adminDashboard } = await import("./admin-dashboard.ts");
        return adminDashboard();
      }
      // Internal auth credentials are uploaded atomically with the Worker code by the release workflow.
      if (normalizedPath.startsWith("/panel/api/") || normalizedPath.startsWith("/panel/sub/") ||
          normalizedPath === "/panel/vless" || normalizedPath.startsWith("/panel/vless/")) {
        // The VPN panel is isolated from the core module graph to prevent a
        // Cloudflare runtime 1101. A separate Worker service binding will own these routes.
        return json({ ok: false, error: "PANEL_WORKER_NOT_BOUND" }, 503);
      }
      if (normalizedPath === "/api/v1/connect" || /^\/api\/v1\/connect\/[a-z0-9-]+$/.test(normalizedPath)) {
        const { handleVlessWebSocket } = await import("./vless");
        return await handleVlessWebSocket(request, env);
      }
      if (/^\/api\/v1\/trojan\/[a-z0-9-]+$/.test(normalizedPath)) {
        const { handleVlessWebSocket } = await import("./vless");
        return await handleVlessWebSocket(request, env, "trojan");
      }
      if (/^\/api\/v1\/shadowsocks\/[A-Za-z0-9_-]{24,160}\/[a-z0-9-]+$/.test(normalizedPath)) {
        const { handleVlessWebSocket } = await import("./vless");
        return await handleVlessWebSocket(request, env, "shadowsocks");
      }
      const response = await handle(request, env, ctx);
      try {
        for (const [key, value] of Object.entries(corsHeaders(request, env))) {
          response.headers.set(key, value);
        }
        response.headers.set("x-content-type-options", "nosniff");
        response.headers.set("referrer-policy", "no-referrer");
        response.headers.set("x-frame-options", "DENY");
        response.headers.set("content-security-policy", "default-src 'none'; frame-ancestors 'none'");
      } catch (headerError) {
        console.error("ZERYNX_RESPONSE_HEADER_FAILURE", headerError instanceof Error ? headerError.message : String(headerError));
      }
      return response;
    } catch (error) {
      console.error("ZERYNX_REQUEST_FAILURE", error instanceof Error ? error.stack : String(error));
      return new Response(JSON.stringify({ ok: false, error: "INTERNAL_ERROR" }), {
        status: 500,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store"
        }
      });
    }
  }
};

// Recovery note: the four logical routes are reconciled by the safe deployment workflow.
