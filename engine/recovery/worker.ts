import { WORKER_LAYOUT, classifyWorkerFailure, canStartRecovery } from "../src/core-i7.ts";
import type { RecoveryBudgetState } from "../src/core-i7.ts";

interface RecoveryKV {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}
interface Fetcher { fetch(request: Request): Promise<Response>; }
interface Env {
  RECOVERY_ROLE?: string;
  WORKER_NAME?: string;
  RECOVERY_TOKEN?: string;
  AUTO_REPAIR_ENABLED?: string;
  TARGET_WORKERS_JSON?: string;
  KNOWN_GOOD_VERSIONS_JSON?: string;
  GITHUB_TOKEN?: string;
  GITHUB_REPOSITORY?: string;
  RECOVERY_STATE?: RecoveryKV;
  DIAGNOSTIC?: Fetcher;
  REPAIR?: Fetcher;
  DEPLOYMENT?: Fetcher;
}

type Target = { name: string; url: string };
type Incident = { id: string; worker: string; url: string; failure: string; status: number; observed_at: number; excerpt: string };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" }
});

function equalSecret(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  if (!x.length || x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

function authorized(request: Request, env: Env): boolean {
  const expected = String(env.RECOVERY_TOKEN || "");
  const header = request.headers.get("Authorization") || "";
  return expected.length >= 32 && header.startsWith("Bearer ") && equalSecret(header.slice(7).trim(), expected);
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  const reader = request.body?.getReader();
  if (!reader) return {};
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 8192) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  try {
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch { return null; }
}

function parseTargets(raw: string | undefined): Target[] {
  let value: unknown;
  try { value = JSON.parse(raw || "[]"); } catch { return []; }
  if (!Array.isArray(value)) return [];
  return value.slice(0, 25).flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const name = String((item as Record<string, unknown>).name || "");
    const rawUrl = String((item as Record<string, unknown>).url || "");
    if (!WORKER_LAYOUT.some((worker) => worker.name === name)) return [];
    try {
      const url = new URL(rawUrl);
      if (url.protocol !== "https:" || !url.hostname.endsWith(".workers.dev") || url.username || url.password || url.port || url.search || url.hash || url.pathname !== "/") return [];
      return [{ name, url: url.origin }];
    } catch { return []; }
  });
}

async function probeTarget(target: Target): Promise<{ failure: string; status: number; excerpt: string }> {
  let lastStatus = 0, lastBody = "";
  for (const path of ["/", "/api/v1/health"]) {
    try {
      const response = await fetch(target.url + path, {
        method: "GET",
        headers: { accept: "application/json", "cache-control": "no-store" },
        redirect: "error",
        signal: AbortSignal.timeout(6500)
      });
      const body = (await response.text()).slice(0, 1200);
      lastStatus = response.status;
      lastBody = body;
      const failure = classifyWorkerFailure(response.status, body);
      if (failure !== "healthy") return { failure, status: response.status, excerpt: body.slice(0, 500) };
      if (path === "/api/v1/health") {
        try {
          const parsed = JSON.parse(body) as Record<string, unknown>;
          if (parsed.ok === false || parsed.status === "temporarily_unavailable") {
            return { failure: "http_5xx", status: response.status, excerpt: body.slice(0, 500) };
          }
        } catch { return { failure: "unavailable", status: response.status, excerpt: "INVALID_HEALTH_JSON" }; }
      }
    } catch (error) {
      lastStatus = 0;
      lastBody = error instanceof Error ? error.message.slice(0, 300) : "FETCH_FAILED";
      return { failure: "unavailable", status: 0, excerpt: lastBody };
    }
  }
  return { failure: classifyWorkerFailure(lastStatus, lastBody), status: lastStatus, excerpt: lastBody.slice(0, 500) };
}

async function callService(service: Fetcher | undefined, path: string, token: string, payload: unknown): Promise<Response> {
  if (!service) return json({ ok: false, error: "SERVICE_BINDING_NOT_CONFIGURED" }, 503);
  return service.fetch(new Request("https://internal" + path, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + token },
    body: JSON.stringify(payload)
  }));
}

async function watchdog(request: Request, env: Env): Promise<Response> {
  if (!authorized(request, env)) return json({ ok: false, error: "UNAUTHORIZED" }, 401);
  const targets = parseTargets(env.TARGET_WORKERS_JSON);
  if (!targets.length) return json({ ok: false, error: "NO_VALID_TARGETS_CONFIGURED" }, 503);
  const incidents: Incident[] = [];
  const token = String(env.RECOVERY_TOKEN);
  for (const target of targets) {
    const result = await probeTarget(target);
    if (result.failure === "healthy") continue;
    const incident: Incident = {
      id: crypto.randomUUID(), worker: target.name, url: target.url,
      failure: result.failure, status: result.status, observed_at: Date.now(), excerpt: result.excerpt
    };
    incidents.push(incident);
    if (env.RECOVERY_STATE) {
      await env.RECOVERY_STATE.put("zerynx-core-i7:recovery:incident:" + incident.id, JSON.stringify(incident), { expirationTtl: 7 * 86400 });
    }
    const diagnosis = await callService(env.DIAGNOSTIC, "/internal/diagnose", token, incident);
    if (diagnosis.ok) {
      const evidence = await diagnosis.json().catch(() => null);
      if (evidence && (evidence as Record<string, unknown>).failure === "runtime_1101") {
        await callService(env.REPAIR, "/internal/repair", token, { incident, evidence });
      }
    }
  }
  return json({ ok: true, checked: targets.length, incidents });
}

async function diagnostician(request: Request, env: Env): Promise<Response> {
  if (!authorized(request, env)) return json({ ok: false, error: "UNAUTHORIZED" }, 401);
  const body = await readBody(request);
  if (!body) return json({ ok: false, error: "INVALID_OR_OVERSIZED_JSON" }, 400);
  const name = String(body.worker || "");
  const target = parseTargets(env.TARGET_WORKERS_JSON).find((item) => item.name === name);
  if (!target) return json({ ok: false, error: "TARGET_NOT_ALLOWLISTED" }, 400);
  const probe = await probeTarget(target);
  const evidence = {
    ok: true, worker: name, url: target.url, failure: probe.failure,
    response_status: probe.status, response_excerpt: probe.excerpt,
    checks: { runtime: probe.failure !== "runtime_1101", bindings: probe.failure !== "http_5xx", database: probe.failure !== "http_5xx", gateway: probe.failure === "healthy" },
    diagnosed_at: new Date().toISOString()
  };
  if (env.RECOVERY_STATE && typeof body.id === "string") {
    await env.RECOVERY_STATE.put("zerynx-core-i7:recovery:diagnosis: + body.id, JSON.stringify(evidence), { expirationTtl: 7 * 86400 });
  }
  return json(evidence);
}

async function repair(request: Request, env: Env): Promise<Response> {
  if (!authorized(request, env)) return json({ ok: false, error: "UNAUTHORIZED" }, 401);
  if (env.AUTO_REPAIR_ENABLED !== "true") return json({ ok: false, error: "AUTO_REPAIR_DISABLED" }, 423);
  if (!env.RECOVERY_STATE) return json({ ok: false, error: "RECOVERY_STATE_NOT_CONFIGURED" }, 503);
  const body = await readBody(request);
  if (!body) return json({ ok: false, error: "INVALID_OR_OVERSIZED_JSON" }, 400);
  const incident = body.incident as Record<string, unknown> | undefined;
  const evidence = body.evidence as Record<string, unknown> | undefined;
  if (!incident || !evidence || evidence.failure !== "runtime_1101") return json({ ok: false, error: "1101_EVIDENCE_REQUIRED" }, 400);
  const worker = String(incident.worker || "");
  const target = parseTargets(env.TARGET_WORKERS_JSON).find((item) => item.name === worker);
  if (!target) return json({ ok: false, error: "TARGET_NOT_ALLOWLISTED" }, 400);
  let versions: Record<string, string>;
  try { versions = JSON.parse(env.KNOWN_GOOD_VERSIONS_JSON || "{}") as Record<string, string>; }
  catch { return json({ ok: false, error: "KNOWN_GOOD_VERSION_MAP_INVALID" }, 503); }
  const versionId = String(versions[worker] || "");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(versionId)) {
    return json({ ok: false, error: "KNOWN_GOOD_VERSION_MISSING" }, 409);
  }
  const key = "zerynx-core-i7:recovery:budget: + worker;
  let budget: RecoveryBudgetState = { attempts: [] };
  try { budget = JSON.parse((await env.RECOVERY_STATE.get(key)) || '{"attempts":[]}') as RecoveryBudgetState; }
  catch { return json({ ok: false, error: "RECOVERY_BUDGET_STATE_INVALID" }, 503); }
  const now = Date.now();
  if (!canStartRecovery(budget, now)) return json({ ok: false, error: "RECOVERY_BUDGET_OR_COOLDOWN" }, 429);
  const attempts = [...budget.attempts.filter(ts => ts > now - 2 * 60 * 60 * 1000), now];
  await env.RECOVERY_STATE.put(key, JSON.stringify({ attempts, lastAttemptAt: now }), { expirationTtl: 2 * 60 * 60 });
  const dispatch = await callService(env.DEPLOYMENT, "/internal/dispatch", String(env.RECOVERY_TOKEN), {
    worker, version_id: versionId, incident_id: String(incident.id || crypto.randomUUID())
  });
  const result = await dispatch.json().catch(() => ({}));
  return json({ ok: dispatch.ok, stage: "rollback_dispatch", worker, ...result as Record<string, unknown> }, dispatch.status);
}

async function deployment(request: Request, env: Env): Promise<Response> {
  if (!authorized(request, env)) return json({ ok: false, error: "UNAUTHORIZED" }, 401);
  const body = await readBody(request);
  if (!body) return json({ ok: false, error: "INVALID_OR_OVERSIZED_JSON" }, 400);
  const worker = String(body.worker || "");
  const versionId = String(body.version_id || "");
  const incidentId = String(body.incident_id || "");
  if (!WORKER_LAYOUT.some((item) => item.name === worker) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(versionId) ||
      !/^[A-Za-z0-9_-]{8,80}$/.test(incidentId)) return json({ ok: false, error: "INVALID_ROLLBACK_REQUEST" }, 400);
  const token = String(env.GITHUB_TOKEN || "");
  const repository = String(env.GITHUB_REPOSITORY || "");
  if (token.length < 32 || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
    return json({ ok: false, error: "GITHUB_DEPLOYMENT_CREDENTIALS_NOT_CONFIGURED" }, 503);
  }
  const url = "https://api.github.com/repos/" + repository + "/actions/workflows/core-i7-recovery-rollback.yml/dispatches";
  const response = await fetch(url, {
    method: "POST",
    headers: {
      authorization: "Bearer " + token,
      accept: "application/vnd.github+json",
      "content-type": "application/json",
      "x-github-api-version": "2022-11-28"
    },
    body: JSON.stringify({
      ref: "feature/zerynx-core-i7-multi-ultra-v2",
      inputs: { worker_name: worker, version_id: versionId, incident_id: incidentId }
    }),
    signal: AbortSignal.timeout(8000)
  });
  if (response.status !== 204) {
    const detail = (await response.text()).slice(0, 500);
    return json({ ok: false, error: "GITHUB_WORKFLOW_DISPATCH_FAILED", status: response.status, detail }, 502);
  }
  return json({ ok: true, dispatched: true, workflow: "core-i7-recovery-rollback.yml", ref: "feature/zerynx-core-i7-multi-ultra-v2", worker, incident_id: incidentId }, 202);
}

async function validator(request: Request, env: Env): Promise<Response> {
  if (!authorized(request, env)) return json({ ok: false, error: "UNAUTHORIZED" }, 401);
  const body = await readBody(request);
  if (!body) return json({ ok: false, error: "INVALID_OR_OVERSIZED_JSON" }, 400);
  const worker = String(body.worker || "");
  const target = parseTargets(env.TARGET_WORKERS_JSON).find((item) => item.name === worker);
  if (!target) return json({ ok: false, error: "TARGET_NOT_ALLOWLISTED" }, 400);
  const result = await probeTarget(target);
  return json({ ok: result.failure === "healthy", worker, failure: result.failure, status: result.status, excerpt: result.excerpt, verified_at: new Date().toISOString() }, result.failure === "healthy" ? 200 : 503);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const role = String(env.RECOVERY_ROLE || "");
    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true, worker: env.WORKER_NAME || "zerynx-recovery", role, status: "ready" });
    }
    if (request.method !== "POST") return json({ ok: false, error: "METHOD_NOT_ALLOWED" }, 405);
    if (role === "watchdog" && url.pathname === "/internal/scan") return watchdog(request, env);
    if (role === "diagnostician" && url.pathname === "/internal/diagnose") return diagnostician(request, env);
    if (role === "repair" && url.pathname === "/internal/repair") return repair(request, env);
    if (role === "deployment" && url.pathname === "/internal/dispatch") return deployment(request, env);
    if (role === "validator" && url.pathname === "/internal/verify") return validator(request, env);
    return json({ ok: false, error: "NOT_FOUND" }, 404);
  }
};
