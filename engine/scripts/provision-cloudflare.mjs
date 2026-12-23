import { readFile, writeFile } from "node:fs/promises";

const accountId = process.env.CF_ACCOUNT_ID;
const apiToken = process.env.CF_API_TOKEN;
const workersSubdomain = process.env.CF_WORKERS_SUBDOMAIN;
const allowResourceCreate = process.env.CF_ALLOW_RESOURCE_CREATE === "true";
if (!accountId || !apiToken || !workersSubdomain || !/^[a-zA-Z0-9-]+$/.test(workersSubdomain)) {
  throw new Error("Missing CF_ACCOUNT_ID, CF_API_TOKEN, or valid CF_WORKERS_SUBDOMAIN from Cloudflare account metadata.");
}

const base = "https://api.cloudflare.com/client/v4";
async function cf(path, options = {}) {
  const maxAttempts = 5;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let response;
    let payload = {};
    try {
      response = await fetch(base + path, {
        ...options,
        headers: {
          authorization: `Bearer ${apiToken}`,
          "content-type": "application/json",
          ...(options.headers || {})
        },
        signal: AbortSignal.timeout(15000)
      });
      payload = await response.json().catch(() => ({}));
    } catch (error) {
      if (attempt === maxAttempts) throw new Error(`Cloudflare API network failure ${path}: ${String(error?.message || error)}`);
      const waitMs = Math.min(12000, 1000 * (2 ** (attempt - 1)));
      console.warn(`Cloudflare API network retry ${attempt}/${maxAttempts} for ${path}; waiting ${waitMs}ms.`);
      await new Promise(resolve => setTimeout(resolve, waitMs));
      continue;
    }

    if (response.ok && payload.success !== false) return payload.result;

    const errors = (payload.errors || []).map((item) => `${item.code || ""} ${item.message || ""}`.trim()).join("; ");
    const detail = errors || `HTTP ${response.status}`;
    // 9109 means the Cloudflare user behind the token was deactivated. Retrying
    // cannot repair account authorization and would only add avoidable API load.
    if (String(errors).includes("9109") || /user was deactivated/i.test(errors)) {
      throw new Error(`Cloudflare authentication is blocked because the token owner is deactivated (9109) at ${path}. Replace CF_API_TOKEN with a token created by an active member of the intended Cloudflare account; no automatic retry was attempted.`);
    }

    const transient = response.status === 429 || response.status >= 500 ||
      (payload.errors || []).some(item => Number(item.code) === 10429);
    if (!transient || attempt === maxAttempts) {
      throw new Error(`Cloudflare API ${response.status} ${path}: ${detail}`);
    }
    const retryAfter = Number(response.headers.get("retry-after") || 0);
    const waitMs = retryAfter > 0 ? Math.min(30000, retryAfter * 1000) : Math.min(20000, 1500 * (2 ** (attempt - 1)));
    console.warn(`Cloudflare API throttled/transient response for ${path}; retry ${attempt}/${maxAttempts} in ${waitMs}ms.`);
    await new Promise(resolve => setTimeout(resolve, waitMs));
  }
  throw new Error(`Cloudflare API retry budget exhausted for ${path}`);
}

async function listAll(path) {
  const all = [];
  for (let page = 1; page <= 20; page++) {
    const batch = await cf(path + (path.includes("?") ? "&" : "?") + "per_page=100&page=" + page);
    if (!Array.isArray(batch)) throw new Error("Cloudflare returned an invalid resource list for " + path);
    all.push(...batch);
    if (batch.length < 100) return all;
  }
  throw new Error("Cloudflare resource listing exceeded the safe 2000-item pagination limit: " + path);
}

async function ensureD1(name) {
  const existing = await listAll(`/accounts/${accountId}/d1/database`);
  const found = (existing || []).find((item) => item.name === name);
  if (found) return found.uuid;
  if (!allowResourceCreate) throw new Error(`Existing D1 database ${name} was not found. Refusing to create or rebind storage during a repair deployment.`);
  const created = await cf(`/accounts/${accountId}/d1/database`, {
    method: "POST",
    body: JSON.stringify({ name })
  });
  if (!created?.uuid) throw new Error(`Cloudflare did not return a D1 UUID for ${name}`);
  return created.uuid;
}

async function ensureKv(title) {
  const existing = await listAll(`/accounts/${accountId}/storage/kv/namespaces`);
  const found = (existing || []).find((item) => item.title === title);
  if (found) return found.id;
  if (!allowResourceCreate) throw new Error(`Existing KV namespace ${title} was not found. Refusing to create or rebind storage during a repair deployment.`);
  const created = await cf(`/accounts/${accountId}/storage/kv/namespaces`, {
    method: "POST",
    body: JSON.stringify({ title })
  });
  if (!created?.id) throw new Error(`Cloudflare did not return a KV namespace ID for ${title}`);
  return created.id;
}

// Provision sequentially to avoid bursts that trigger Cloudflare account rate limits.
const d1Id = await ensureD1("zerynx-config-engine");
const radarD1Id = await ensureD1("zerynx-config-radar");
const telemetryD1Id = await ensureD1("zerynx-config-telemetry");
const rateLimitId = await ensureKv("zerynx-config-engine-rate-limit");
const botStateId = await ensureKv("zerynx-config-engine-state");

const validD1 = value =>
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value) ||
  /^[a-f0-9]{32}$/i.test(value);
const validKv = value => /^[a-f0-9]{32}$/i.test(value);
for (const [name, id] of [
  ["zerynx-config-engine", d1Id],
  ["zerynx-config-radar", radarD1Id],
  ["zerynx-config-telemetry", telemetryD1Id]
]) {
  if (!validD1(id)) throw new Error(`Cloudflare returned an invalid D1 identifier for ${name}`);
}
for (const [name, id] of [
  ["zerynx-config-engine-rate-limit", rateLimitId],
  ["zerynx-config-engine-state", botStateId]
]) {
  if (!validKv(id)) throw new Error(`Cloudflare returned an invalid KV namespace identifier for ${name}`);
}

const template = await readFile("wrangler.template.toml", "utf8");
const config = template
  .replaceAll("__D1_DATABASE_ID__", d1Id)
  .replaceAll("__RADAR_D1_DATABASE_ID__", radarD1Id)
  .replaceAll("__TELEMETRY_D1_DATABASE_ID__", telemetryD1Id)
  .replaceAll("__RATE_LIMIT_KV_ID__", rateLimitId)
  .replaceAll("__BOT_STATE_KV_ID__", botStateId)
   .replaceAll("__WORKERS_SUBDOMAIN__", workersSubdomain)
  .replaceAll("__NODE_HOST_ALLOWLIST__", ["zerynx-engine-prod-v2", "zerynx-edge-canary-01", "zerynx-edge-replacement-02", "zerynx-edge-replacement-03", "zerynx-edge-replacement-04"].map((name) => `${name}.${workersSubdomain}.workers.dev`).join(","))
  .replaceAll("__EDGE_WORKER_HOSTS__", ["zerynx-edge-canary-01", "zerynx-edge-replacement-02", "zerynx-edge-replacement-03", "zerynx-edge-replacement-04"].map((name) => `${name}.${workersSubdomain}.workers.dev`).join(","));

if (config.includes("__D1_DATABASE_ID__") || config.includes("__RADAR_D1_DATABASE_ID__") || config.includes("__TELEMETRY_D1_DATABASE_ID__") || config.includes("__RATE_LIMIT_KV_ID__") || config.includes("__BOT_STATE_KV_ID__") || config.includes("__WORKERS_SUBDOMAIN__") || config.includes("__NODE_HOST_ALLOWLIST__") || config.includes("__EDGE_WORKER_HOSTS__")) {
  throw new Error("Cloudflare resource placeholders were not fully resolved.");
}
await writeFile("wrangler.toml.tmp", config, { mode: 0o600 });
const { rename } = await import("node:fs/promises");
await rename("wrangler.toml.tmp", "wrangler.toml");
console.log("Cloudflare resource bootstrap verified: 3 D1 databases + 2 KV namespaces.");
console.log("Resolved all five real Cloudflare IDs into the runner-local wrangler.toml; no IDs or secrets were committed.");
