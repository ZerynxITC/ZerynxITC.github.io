import { WORKER_LAYOUT, classifyWorkerFailure } from "../src/core-i7.ts";

interface RecoveryKV {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}
interface Fetcher { fetch(request: Request): Promise<Response>; }
interface RecoveryDb { prepare(sql: string): { bind(...values: unknown[]): { first<T = Record<string, unknown>>(): Promise<T | null>; run(): Promise<unknown> } }; }
interface Env {
  DB?: RecoveryDb;
  CLOUDFLARE_API_TOKEN?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
  VALIDATOR?: Fetcher;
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

export function getRequiredBindingNames(worker: string): string[] {
  const role = WORKER_LAYOUT.find(item => item.name === worker)?.role;
  if (role === "core") return ["DB","RADAR_DB","TELEMETRY_DB","RATE_LIMIT","BOT_STATE","TESTER_01","TESTER_02","TESTER_03"];
  if (role === "radar") return ["RADAR_DB"];
  if (role === "gateway" || role === "subscription") return ["CORE"];
  if (role === "coordinator") return [
    ...Array.from({length:7},(_,i)=>"CORE_"+String(i+1).padStart(2,"0")),
    ...Array.from({length:4},(_,i)=>"RADAR_"+String(i+1).padStart(2,"0")),
    ...Array.from({length:3},(_,i)=>"TESTER_"+String(i+1).padStart(2,"0")),
    "OPTIMIZER"
  ];
  if (role === "watchdog") return ["RECOVERY_STATE","DIAGNOSTIC","REPAIR"];
  if (role === "diagnostician") return ["RECOVERY_STATE"];
  if (role === "repair") return ["DB","RECOVERY_STATE","DEPLOYMENT"];
  if (role === "deployment") return ["RECOVERY_STATE","VALIDATOR"];
  if (role === "validator") return ["RECOVERY_STATE"];
  return [];
}

export function findMissingBindings(required: string[], bindings: unknown[]): string[] {
  const present = new Set(bindings.filter(item => item && typeof item === "object")
    .map(item => String((item as Record<string,unknown>).name || "")));
  return required.filter(name => !present.has(name));
}

export type Target = { name: string; url: string };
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
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 8192) {
        try { await reader.cancel("REQUEST_BODY_TOO_LARGE"); } catch {}
        return null;
      }
      chunks.push(value);
    }
  } catch (error) {
    console.warn("ZERYNX_RECOVERY_BODY_READ_FAILURE", error instanceof Error ? error.message.slice(0, 160) : "STREAM_READ_FAILED");
    try { await reader.cancel(); } catch {}
    return null;
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  try {
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch { return null; }
}

export function parseTargets(raw: string | undefined): Target[] {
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
      const hostname = url.hostname.toLowerCase();
      const workerPrefix = name.toLowerCase() + ".";
      const accountHost = hostname.startsWith(workerPrefix) ? hostname.slice(workerPrefix.length) : "";
      if (url.protocol !== "https:" || !/^[a-z0-9-]{3,63}\.workers\.dev$/.test(accountHost) ||
          url.username || url.password || url.port || url.search || url.hash || url.pathname !== "/") return [];
      return [{ name, url: url.origin }];
    } catch { return []; }
  });
}

export async function probeTarget(target: Target): Promise<{ failure: string; status: number; excerpt: string }> {
  const role = WORKER_LAYOUT.find((worker) => worker.name === target.name)?.role;

  // Core root and /__boot are deliberately shell-only liveness routes. They
  // must not be used as evidence that the dynamically imported app is alive.
  // /api/v1/ping proves the real app module was imported and its fetch handler ran.
  if (role === "core") {
    let lastStatus = 0;
    let lastBody = "";
    for (const path of ["/api/v1/ping", "/api/v1/health"]) {
      try {
        const response = await fetch(target.url + path, {
          method: "GET",
          headers: { accept: "application/json", "cache-control": "no-store" },
          redirect: "error",
          signal: AbortSignal.timeout(3000)
        });
        lastStatus = response.status;
        lastBody = (await response.text()).slice(0, 1200);
        const failure = classifyWorkerFailure(lastStatus, lastBody);
        if (failure !== "healthy") {
          return { failure, status: lastStatus, excerpt: lastBody.slice(0, 500) };
        }
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(lastBody) as Record<string, unknown>;
        } catch {
          return { failure: "unavailable", status: lastStatus, excerpt: "INVALID_APPLICATION_HEALTH_JSON" };
        }
        if (parsed.ok !== true) {
          return { failure: "unavailable", status: lastStatus, excerpt: lastBody.slice(0, 500) };
        }
        if (path === "/api/v1/ping" && parsed.probe !== "edge-rtt") {
          return { failure: "unavailable", status: lastStatus, excerpt: "APPLICATION_PING_SIGNATURE_MISMATCH" };
        }
        if (path === "/api/v1/health" && parsed.status !== "ready") {
          return { failure: "http_5xx", status: lastStatus, excerpt: lastBody.slice(0, 500) };
        }
      } catch (error) {
        return {
          failure: "unavailable",
          status: 0,
          excerpt: error instanceof Error ? error.message.slice(0, 300) : "FETCH_FAILED"
        };
      }
    }
    return { failure: "healthy", status: lastStatus, excerpt: lastBody.slice(0, 500) };
  }

  let lastStatus = 0, lastBody = "";
  let failure: ReturnType<typeof classifyWorkerFailure> = "unavailable";
  try {
    const root = await fetch(target.url + "/", {
      method: "GET",
      headers: { accept: "application/json", "cache-control": "no-store" },
      redirect: "error",
      signal: AbortSignal.timeout(3000)
    });
    lastStatus = root.status;
    lastBody = (await root.text()).slice(0, 1200);
    failure = classifyWorkerFailure(root.status, lastBody);
    // Several dedicated Workers intentionally expose only /health and return 404 at /.
    // Treat that root response as a routing hint, not as a failed Worker; still surface 1101/5xx.
    if (failure !== "healthy" && !(root.status === 404 && failure === "unavailable")) {
      return { failure, status: lastStatus, excerpt: lastBody.slice(0, 500) };
    }
  } catch (error) {
    return { failure: "unavailable", status: 0, excerpt: error instanceof Error ? error.message.slice(0, 300) : "FETCH_FAILED" };
  }

  let healthPassed = false;
  for (const path of ["/api/v1/health", "/health"]) {
    try {
      const response = await fetch(target.url + path, {
        method: "GET",
        headers: { accept: "application/json", "cache-control": "no-store" },
        redirect: "error",
        signal: AbortSignal.timeout(3000)
      });
      lastStatus = response.status;
      lastBody = (await response.text()).slice(0, 1200);
      if (response.status === 404) continue;
      failure = classifyWorkerFailure(response.status, lastBody);
      if (failure !== "healthy") return { failure, status: lastStatus, excerpt: lastBody.slice(0, 500) };
      try {
        const parsed = JSON.parse(lastBody) as Record<string, unknown>;
        if (parsed.ok === false || parsed.status === "temporarily_unavailable") {
          return { failure: "http_5xx", status: lastStatus, excerpt: lastBody.slice(0, 500) };
        }
      } catch {
        return { failure: "unavailable", status: lastStatus, excerpt: "INVALID_HEALTH_JSON" };
      }
      healthPassed = true;
      break;
    } catch (error) {
      return { failure: "unavailable", status: 0, excerpt: error instanceof Error ? error.message.slice(0, 300) : "FETCH_FAILED" };
    }
  }
  return healthPassed
    ? { failure: "healthy", status: lastStatus, excerpt: lastBody.slice(0, 500) }
    : { failure: "unavailable", status: lastStatus, excerpt: "HEALTH_ENDPOINT_NOT_FOUND" };
}

async function callService(service: Fetcher | undefined, path: string, token: string, payload: unknown): Promise<Response> {
  if (!service) return json({ ok: false, error: "SERVICE_BINDING_NOT_CONFIGURED" }, 503);
  try {
    return await service.fetch(new Request("https://internal" + path, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + token },
      body: JSON.stringify(payload)
    }));
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 200) : "SERVICE_BINDING_FETCH_FAILED";
    console.error("ZERYNX_RECOVERY_SERVICE_BINDING_FAILURE", path, message);
    return json({ ok: false, error: "SERVICE_BINDING_FETCH_FAILED", detail: message }, 502);
  }
}

async function runWatchdog(env: Env, offset = 0): Promise<Response> {
  const targets = parseTargets(env.TARGET_WORKERS_JSON);
  if (!targets.length) return json({ ok: false, error: "NO_VALID_TARGETS_CONFIGURED" }, 503);
  const start = Math.max(0, Math.floor(offset)) % targets.length;
  const batch = targets.slice(start, start + 5);
  const token = String(env.RECOVERY_TOKEN || "");
  const checked = await Promise.all(batch.map(async (target) => {
    let result: { failure: string; status: number; excerpt: string };
    try {
      result = await probeTarget(target);
    } catch (error) {
      result = {
        failure: "unavailable",
        status: 0,
        excerpt: error instanceof Error ? error.message.slice(0, 300) : "PROBE_FAILED"
      };
    }
    if (result.failure === "healthy") return null;

    const incident: Incident = {
      id: crypto.randomUUID(), worker: target.name, url: target.url,
      failure: result.failure, status: result.status, observed_at: Date.now(), excerpt: result.excerpt
    };
    let stateStoreError: string | undefined;
    if (env.RECOVERY_STATE) {
      try {
        await env.RECOVERY_STATE.put(
          "zerynx-core-i7:recovery:incident:" + incident.id,
          JSON.stringify(incident),
          { expirationTtl: 7 * 86400 }
        );
      } catch (error) {
        stateStoreError = error instanceof Error ? error.message.slice(0, 200) : "KV_WRITE_FAILED";
        console.error("ZERYNX_RECOVERY_INCIDENT_STORE_FAILURE", target.name, stateStoreError);
      }
    }

    try {
      const diagnosis = await callService(env.DIAGNOSTIC, "/internal/diagnose", token, incident);
      if (diagnosis.ok) {
        const evidence = await diagnosis.json().catch(() => null);
        if (evidence && (evidence as Record<string, unknown>).failure === "runtime_1101") {
          const repairResponse = await callService(env.REPAIR, "/internal/repair", token, { incident, evidence });
          return {
            ...incident,
            ...(stateStoreError ? { state_store_error: stateStoreError } : {}),
            repair_status: repairResponse.status
          };
        }
      }
      return {
        ...incident,
        ...(stateStoreError ? { state_store_error: stateStoreError } : {}),
        diagnosis_status: diagnosis.status
      };
    } catch (error) {
      const diagnosisError = error instanceof Error ? error.message.slice(0, 300) : "DIAGNOSIS_SERVICE_FAILED";
      console.error("ZERYNX_RECOVERY_DIAGNOSIS_FAILURE", target.name, diagnosisError);
      return {
        ...incident,
        ...(stateStoreError ? { state_store_error: stateStoreError } : {}),
        diagnosis_error: diagnosisError
      };
    }
  }));
  return json({ ok: true, total_targets: targets.length, checked: batch.length, next_offset: (start + batch.length) % targets.length, incidents: checked.filter(Boolean) });
}

async function watchdog(request: Request, env: Env): Promise<Response> {
  if (!authorized(request, env)) return json({ ok: false, error: "UNAUTHORIZED" }, 401);
  const body = await readBody(request);
  if (!body) return json({ ok: false, error: "INVALID_OR_OVERSIZED_JSON" }, 400);
  const offset = Number(body.offset || 0);
  if (!Number.isSafeInteger(offset) || offset < 0) return json({ ok: false, error: "INVALID_SCAN_OFFSET" }, 400);
  return runWatchdog(env, offset);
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
    checks: {
      runtime_probe: probe.failure === "healthy" ? "passed" : probe.failure === "runtime_1101" ? "confirmed_1101" : "not_confirmed",
      binding_configuration: "not_inspected",
      database_queries: "not_independently_probed",
      gateway: probe.failure === "healthy" ? "passed" : "not_confirmed"
    },
    diagnosed_at: new Date().toISOString()
  };
  if (env.RECOVERY_STATE && typeof body.id === "string") {
    try {
      await env.RECOVERY_STATE.put("zerynx-core-i7:recovery:diagnosis:" + body.id, JSON.stringify(evidence), { expirationTtl: 7 * 86400 });
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 200) : "KV_WRITE_FAILED";
      console.error("ZERYNX_RECOVERY_DIAGNOSIS_STORE_FAILURE", name, message);
      return json({ ...evidence, state_store_error: message });
    }
  }
  return json(evidence);
}

async function repair(request: Request, env: Env): Promise<Response> {
  if (!authorized(request, env)) return json({ ok: false, error: "UNAUTHORIZED" }, 401);
  if (env.AUTO_REPAIR_ENABLED !== "true") return json({ ok: false, error: "AUTO_REPAIR_DISABLED" }, 423);
  if (!env.RECOVERY_STATE || !env.DB) return json({ ok: false, error: "RECOVERY_STORAGE_NOT_CONFIGURED" }, 503);
  const body = await readBody(request);
  if (!body) return json({ ok: false, error: "INVALID_OR_OVERSIZED_JSON" }, 400);
  const incident = body.incident as Record<string, unknown> | undefined;
  const evidence = body.evidence as Record<string, unknown> | undefined;
  if (!incident || !evidence || evidence.failure !== "runtime_1101") return json({ ok: false, error: "1101_EVIDENCE_REQUIRED" }, 400);
  const worker = String(incident.worker || "");
  if (!WORKER_LAYOUT.some((item) => item.name === worker)) return json({ ok: false, error: "TARGET_NOT_ALLOWLISTED" }, 400);
  let versions: Record<string, string>;
  try { versions = JSON.parse(env.KNOWN_GOOD_VERSIONS_JSON || "{}") as Record<string, string>; }
  catch { return json({ ok: false, error: "KNOWN_GOOD_VERSION_MAP_INVALID" }, 503); }
  const versionId = String(versions[worker] || "");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(versionId)) {
    return json({ ok: false, error: "KNOWN_GOOD_VERSION_MISSING" }, 409);
  }
  const now = Date.now();
  const incidentId = String(incident.id || crypto.randomUUID());
  try {
    await env.DB.prepare("DELETE FROM recovery_attempts WHERE created_at <= ?").bind(now - 2 * 60 * 60 * 1000).run();
    const attempt = await env.DB.prepare(
      "INSERT INTO recovery_attempts (id, worker_name, incident_id, created_at) " +
      "SELECT ?, ?, ?, ? WHERE " +
      "(SELECT COUNT(*) FROM recovery_attempts WHERE worker_name = ? AND created_at > ?) < 8 " +
      "AND NOT EXISTS (SELECT 1 FROM recovery_attempts WHERE worker_name = ? AND created_at > ?) " +
      "RETURNING id"
    ).bind(crypto.randomUUID(), worker, incidentId, now, worker, now - 2 * 60 * 60 * 1000, worker, now - 15 * 60 * 1000).first<{ id: string }>();
    if (!attempt?.id) return json({ ok: false, error: "RECOVERY_BUDGET_OR_COOLDOWN" }, 429);
  } catch (error) {
    console.error("ZERYNX_RECOVERY_BUDGET_FAILURE", error instanceof Error ? error.message : "unknown");
    return json({ ok: false, error: "RECOVERY_BUDGET_UNAVAILABLE" }, 503);
  }
  try {
    await env.RECOVERY_STATE.put("zerynx-core-i7:recovery:incident:" + incidentId, JSON.stringify({
      ...incident, state: "rollback_authorized", known_good_version: versionId, authorized_at: now
    }), { expirationTtl: 7 * 86400 });
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 200) : "KV_WRITE_FAILED";
    console.error("ZERYNX_RECOVERY_REPAIR_STATE_FAILURE", worker, message);
    return json({ ok: false, error: "RECOVERY_STATE_WRITE_FAILED" }, 503);
  }
  const dispatch = await callService(env.DEPLOYMENT, "/internal/dispatch", String(env.RECOVERY_TOKEN), {
    worker, version_id: versionId, incident_id: incidentId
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
  const accountId = String(env.CLOUDFLARE_ACCOUNT_ID || "");
  const apiToken = String(env.CLOUDFLARE_API_TOKEN || "");
  if (!WORKER_LAYOUT.some((item) => item.name === worker) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(versionId) ||
      !/^[A-Za-z0-9_-]{8,80}$/.test(incidentId)) return json({ ok: false, error: "INVALID_ROLLBACK_REQUEST" }, 400);
  if (!/^[a-f0-9]{32}$/i.test(accountId) || apiToken.length < 32) {
    return json({ ok: false, error: "CLOUDFLARE_DEPLOYMENT_CREDENTIALS_NOT_CONFIGURED" }, 503);
  }
  let settingsResponse: Response;
  try {
    settingsResponse = await fetch("https://api.cloudflare.com/client/v4/accounts/" + accountId +
      "/workers/scripts/" + encodeURIComponent(worker) + "/settings", {
      method: "GET",
      headers: { authorization: "Bearer " + apiToken },
      signal: AbortSignal.timeout(10000)
    });
  } catch (error) {
    return json({ ok: false, error: "WORKER_SETTINGS_UNAVAILABLE", detail: error instanceof Error ? error.message.slice(0,160) : "FETCH_FAILED" }, 502);
  }
  const settingsPayload = await settingsResponse.json().catch(() => null) as { success?: boolean; errors?: unknown[]; result?: { bindings?: unknown[] } } | null;
  if (!settingsResponse.ok || settingsPayload?.success !== true || !Array.isArray(settingsPayload.result?.bindings)) {
    return json({ ok: false, error: "WORKER_SETTINGS_UNAVAILABLE", status: settingsResponse.status, errors: settingsPayload?.errors || [] }, 502);
  }
  const missingBindings = findMissingBindings(getRequiredBindingNames(worker), settingsPayload.result.bindings);
  if (missingBindings.length) {
    return json({ ok: false, error: "WORKER_BINDINGS_INCOMPLETE", worker, missing_bindings: missingBindings, action: "manual_binding_repair_required" }, 409);
  }
  let response: Response;
  try {
    response = await fetch("https://api.cloudflare.com/client/v4/accounts/" + accountId +
      "/workers/scripts/" + encodeURIComponent(worker) + "/deployments", {
      method: "POST",
      headers: { authorization: "Bearer " + apiToken, "content-type": "application/json" },
      body: JSON.stringify({
        strategy: "percentage",
        versions: [{ version_id: versionId, percentage: 100 }],
        annotations: { "workers/message": "ZERYNX CORE i7 guarded 1101 recovery " + incidentId }
      }),
      signal: AbortSignal.timeout(10000)
    });
  } catch (error) {
    return json({ ok: false, error: "CLOUDFLARE_ROLLBACK_API_UNAVAILABLE", detail: error instanceof Error ? error.message.slice(0, 200) : "FETCH_FAILED" }, 502);
  }
  const payload = await response.json().catch(() => null) as { success?: boolean; errors?: unknown[]; result?: { id?: string } } | null;
  if (!response.ok || payload?.success !== true) {
    return json({ ok: false, error: "CLOUDFLARE_ROLLBACK_REJECTED", status: response.status, errors: payload?.errors || [] }, 502);
  }
  const validation = await callService(env.VALIDATOR, "/internal/verify", String(env.RECOVERY_TOKEN), { worker });
  const validationBody = await validation.json().catch(() => ({}));
  return json({
    ok: validation.ok,
    stage: validation.ok ? "rollback_verified" : "rollback_applied_validation_pending",
    worker, incident_id: incidentId, version_id: versionId,
    deployment_id: payload.result?.id || null,
    validation: validationBody
  }, validation.ok ? 200 : 202);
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
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    if (String(env.RECOVERY_ROLE || "") !== "watchdog") return;
    const targets = parseTargets(env.TARGET_WORKERS_JSON);
    if (!targets.length) return;
    const batches = Math.ceil(targets.length / 5);
    const offset = (Math.floor(controller.scheduledTime / 60_000) % batches) * 5;
    ctx.waitUntil(runWatchdog(env, offset).catch((error) => {
      console.error("ZERYNX_RECOVERY_WATCHDOG_FAILURE", error instanceof Error ? error.message : "unknown");
    }));
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    const role = String(env.RECOVERY_ROLE || "");
    try {
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname === "/health") {
        return json({ ok: true, worker: env.WORKER_NAME || "zerynx-recovery", role, status: "ready" });
      }
      if (request.method !== "POST") return json({ ok: false, error: "METHOD_NOT_ALLOWED" }, 405);
      if (role === "watchdog" && url.pathname === "/internal/scan") return await watchdog(request, env);
      if (role === "diagnostician" && url.pathname === "/internal/diagnose") return await diagnostician(request, env);
      if (role === "repair" && url.pathname === "/internal/repair") return await repair(request, env);
      if (role === "deployment" && url.pathname === "/internal/dispatch") return await deployment(request, env);
      if (role === "validator" && url.pathname === "/internal/verify") return await validator(request, env);
      return json({ ok: false, error: "NOT_FOUND" }, 404);
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 200) : "UNEXPECTED_RECOVERY_HANDLER_FAILURE";
      console.error("ZERYNX_RECOVERY_HANDLER_FAILURE", role, request.method, message);
      return json({ ok: false, error: "RECOVERY_HANDLER_FAILURE" }, 503);
    }
  }
};
