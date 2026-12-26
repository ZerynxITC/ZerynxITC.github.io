interface Fetcher { fetch(request: Request): Promise<Response>; }
interface Env {
  CORE_01?: Fetcher;
  CORE_02?: Fetcher;
  CORE_03?: Fetcher;
  CORE_04?: Fetcher;
}
type CoreSlot = { coreId: string; binding: Fetcher };
const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });
const QUARANTINE_MS = 30_000;
const quarantineUntil = new Map<string, number>();
function coreBindings(env: Env): CoreSlot[] {
  return [
    { coreId: "01", binding: env.CORE_01 },
    { coreId: "02", binding: env.CORE_02 },
    { coreId: "03", binding: env.CORE_03 },
    { coreId: "04", binding: env.CORE_04 }
  ].filter((slot): slot is CoreSlot => !!slot.binding);
}
function hash(value: string): number {
  let h = 2166136261;
  for (const c of value) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}
let healthCacheUntil = 0;
let healthyCache: CoreSlot[] = [];
let bindingCache: CoreSlot[] = [];
let healthPromise: Promise<CoreSlot[]> | null = null;
async function getHealthyCoreBindings(env: Env): Promise<CoreSlot[]> {
  const bindings = coreBindings(env);
  const same = bindings.length === bindingCache.length &&
    bindings.every((slot, index) => slot.coreId === bindingCache[index]?.coreId && slot.binding === bindingCache[index]?.binding);
  if (!same) {
    bindingCache = bindings;
    healthCacheUntil = 0;
    healthyCache = [];
    healthPromise = null;
  }
  if (Date.now() < healthCacheUntil) return healthyCache;
  if (!healthPromise) {
    let pending: Promise<CoreSlot[]>;
    pending = Promise.all(bindings.map(async slot => {
      if ((quarantineUntil.get(slot.coreId) || 0) > Date.now()) return null;
      try {
        const response = await slot.binding.fetch(new Request("https://internal/health"));
        const body = await response.json().catch(() => null) as Record<string, unknown> | null;
        return response.ok && body?.ok === true && body?.role === "core" && body?.core_id === slot.coreId ? slot : null;
      } catch {
        return null;
      }
    })).then(results => {
      const healthy = results.filter((item): item is CoreSlot => !!item);
      const current = bindings.length === bindingCache.length &&
        bindings.every((slot, index) => slot.coreId === bindingCache[index]?.coreId && slot.binding === bindingCache[index]?.binding);
      if (current) {
        healthyCache = healthy;
        healthCacheUntil = Date.now() + 5_000;
      }
      return healthy;
    }).finally(() => {
      if (healthPromise === pending) healthPromise = null;
    });
    healthPromise = pending;
  }
  return healthPromise;
}
async function resolveServerCode(request: Request): Promise<string | null> {
  const url = new URL(request.url);
  const path = url.pathname.match(/\/(DE|GB|US|TR)(?:\/|$)/i);
  if (path) return path[1].toUpperCase();
  if (request.method !== "POST") return null;
  try {
    const body = await request.clone().json() as Record<string, unknown>;
    const value = String(body.server_code ?? body.plan_code ?? "").trim().toUpperCase();
    const aliases: Record<string, string> = {
      DE: "DE", GERMANY: "DE", "100GB": "DE",
      GB: "GB", UK: "GB", "50GB": "GB",
      US: "US", USA: "US", "10GB": "US",
      TR: "TR", TURKEY: "TR", "20GB": "TR"
    };
    return aliases[value] || null;
  } catch {
    return null;
  }
}
function primaryCoreId(serverCode: string | null): string | null {
  return ({ DE: "01", GB: "02", US: "03", TR: "04" } as Record<string, string>)[String(serverCode || "")] || null;
}
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const configured = coreBindings(env);
    if (request.method === "GET" && (url.pathname === "/health" || url.pathname === "/")) {
      const healthy = await getHealthyCoreBindings(env);
      const routable = healthy.length > 0;
      const ready = configured.length === 4 && healthy.length === 4;
      return json({
        ok: routable, role: "gateway", configured_cores: configured.length,
        healthy_cores: healthy.length, total_cores: 4,
        degraded: routable && !ready,
        status: ready ? "ready" : routable ? "degraded" : "upstream_unavailable"
      }, routable ? 200 : 503);
    }
    const cores = await getHealthyCoreBindings(env);
    if (!cores.length) return json({ ok: false, error: "ALL_FOUR_CORES_UNAVAILABLE", degraded: true }, 503);
    const serverCode = await resolveServerCode(request);
    const preferred = primaryCoreId(serverCode);
    const start = hash((serverCode || request.headers.get("cf-connecting-ip") || "anonymous") + url.pathname + url.search) % cores.length;
    const ordered = preferred
      ? [...cores.filter(slot => slot.coreId === preferred), ...cores.filter(slot => slot.coreId !== preferred)]
      : cores.map((_, index) => cores[(start + index) % cores.length]);
    const safeRetry = request.method === "GET" || request.method === "HEAD";
    let last: Response | undefined;
    for (const slot of ordered) {
      try {
        const response = await slot.binding.fetch(request.clone());
        if (response.status >= 500) {
          const errorBody = await response.clone().text().catch(() => "");
          const runtime1101 = /1101|worker threw exception/i.test(errorBody);
          if (runtime1101) {
            quarantineUntil.set(slot.coreId, Date.now() + QUARANTINE_MS);
            healthyCache = healthyCache.filter(item => item.coreId !== slot.coreId);
            healthCacheUntil = 0;
            console.error("ZERYNX_GATEWAY_CORE_QUARANTINED", JSON.stringify({
              core_id: slot.coreId, status: response.status, server_code: serverCode, quarantine_ms: QUARANTINE_MS
            }));
          }
          if (safeRetry || (request.method === "POST" && url.pathname === "/api/v1/configs/create" && runtime1101)) { last = response; continue; }
          return response;
        }
        quarantineUntil.delete(slot.coreId);
        return response;
      } catch (error) {
        quarantineUntil.set(slot.coreId, Date.now() + QUARANTINE_MS);
        healthyCache = healthyCache.filter(item => item.coreId !== slot.coreId);
        healthCacheUntil = 0;
        console.error("ZERYNX_GATEWAY_CORE_QUARANTINED", JSON.stringify({
          core_id: slot.coreId, error_name: error instanceof Error ? error.name : "UnknownError",
          server_code: serverCode, quarantine_ms: QUARANTINE_MS
        }));
        last = json({ ok: false, error: "GATEWAY_UPSTREAM_FAILURE", core_id: slot.coreId }, 502);
        const retryableCreate = request.method === "POST" && url.pathname === "/api/v1/configs/create" && /1101|exception|fetch/i.test(error instanceof Error ? error.message : "");
        if (!safeRetry && !retryableCreate) return last;
      }
    }
    return last || json({ ok: false, error: "ALL_HEALTHY_CORE_UPSTREAMS_FAILED" }, 503);
  }
};
