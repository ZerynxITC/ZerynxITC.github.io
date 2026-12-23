import { spawnSync } from "node:child_process";
import { readFile, writeFile, unlink } from "node:fs/promises";
import { bindingSignature } from "./worker-binding-signature.mjs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const one = (key, fallback = "") => {
  const i = args.indexOf(key);
  return i < 0 ? fallback : args[i + 1] || fallback;
};
const many = (key) => {
  const out = [];
  for (let i = 0; i < args.length; i++) if (args[i] === key && args[i + 1]) out.push(args[++i]);
  return out;
};
const configPath = one("--config");
const secretFile = one("--secrets-file");
const paths = many("--probe-path");
const subdomain = one("--subdomain", process.env.CF_WORKERS_SUBDOMAIN || "");
const token = process.env.CF_API_TOKEN || process.env.CLOUDFLARE_API_TOKEN || "";
const account = process.env.CF_ACCOUNT_ID || process.env.CLOUDFLARE_ACCOUNT_ID || "";
const api = "https://api.cloudflare.com/client/v4/accounts/" + account;

function is1101(status, body) {
  return status === 1101 || /error code:\s*1101|error\s+1101|worker threw exception/i.test(body || "");
}
async function apiCall(url, init = {}) {
  const response = await fetch(url, {
    ...init,
    headers: { authorization: "Bearer " + token, "content-type": "application/json", ...(init.headers || {}) },
    signal: AbortSignal.timeout(20000)
  });
  return { response, payload: await response.json().catch(() => null) };
}
async function settings(worker) {
  return apiCall(api + "/workers/scripts/" + encodeURIComponent(worker) + "/settings");
}
async function probe(url) {
  try {
    const response = await fetch(url, { headers: { accept: "application/json", "cache-control": "no-store" }, redirect: "error", signal: AbortSignal.timeout(12000) });
    return { status: response.status, body: (await response.text()).slice(0, 2500) };
  } catch (error) {
    return { status: 0, body: String(error).slice(0, 400) };
  }
}
function wrangler(config, secret, dryRun, worker) {
  const a = ["wrangler", "deploy"];
  if (dryRun) a.push("--dry-run", "--outdir", join(tmpdir(), "zerynx-1101-" + worker));
  a.push("--config", config);
  if (secret) a.push("--secrets-file", secret);
  const result = spawnSync("npx", a, { stdio: "inherit", env: process.env });
  if (result.error) throw result.error;
  return result.status === 0;
}
async function waitSettings(worker, present) {
  for (let i = 0; i < 15; i++) {
    const result = await settings(worker);
    const exists = result.response.ok && result.payload?.success === true && Array.isArray(result.payload?.result?.bindings);
    if (present && exists) return result;
    if (!present && result.response.status === 404) return result;
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  throw new Error(present ? "Worker did not reappear after recreation." : "Cloudflare did not confirm script deletion.");
}
async function deleteIfPresent(worker) {
  const current = await settings(worker);
  if (current.response.status === 404) return;
  if (!current.response.ok || current.payload?.success !== true) {
    throw new Error("Cannot verify temporary Worker state for " + worker + " (HTTP " + current.response.status + ").");
  }
  const deleted = await apiCall(api + "/workers/scripts/" + encodeURIComponent(worker), { method: "DELETE" });
  if (deleted.response.status !== 404 && (!deleted.response.ok || deleted.payload?.success !== true)) {
    throw new Error("Could not clean up temporary Worker " + worker + " (HTTP " + deleted.response.status + ").");
  }
  await waitSettings(worker, false);
}

async function validateReplacementCandidate(configPath, config, secretFile, worker, expectedBindings, paths, subdomain) {
  const suffix = Date.now().toString(36);
  const candidate = "zerynx-1101-candidate-" + worker.replace(/^zerynx-/, "") + "-" + suffix;
  const candidateConfig = configPath + ".candidate-" + suffix + ".toml";
  const renamed = config.replace(/^name\\s*=\\s*"[^"]+"/m, 'name = "' + candidate + '"');
  if (renamed === config) throw new Error("Cannot create isolated replacement candidate config.");
  await writeFile(candidateConfig, renamed, { mode: 0o600 });
  try {
    console.log("CANDIDATE_PRECHECK " + candidate + " before any production DELETE");
    if (!wrangler(candidateConfig, secretFile, false, candidate)) {
      throw new Error("Candidate Worker deployment failed; original Worker remains untouched.");
    }
    const candidateSettings = await waitSettings(candidate, true);
    const candidateBindings = bindingSignature(candidateSettings.payload.result.bindings);
    if (JSON.stringify(candidateBindings) !== JSON.stringify(expectedBindings)) {
      throw new Error("Candidate binding fingerprint does not match the production Worker; original Worker remains untouched.");
    }
    await new Promise(resolve => setTimeout(resolve, 3000));
    let healthy = false;
    for (let attempt = 1; attempt <= 8; attempt++) {
      healthy = true;
      for (const path of paths) {
        const result = await probe("https://" + candidate + "." + subdomain + ".workers.dev" + path);
        let body = null;
        try { body = JSON.parse(result.body); } catch {}
        const ready = body?.ok === true || (body?.ok === undefined && (body?.status === "ready" || body?.ready === true));
        console.log("CANDIDATE_PROBE " + candidate + path + " HTTP " + result.status + " " + result.body.slice(0, 250));
        if (result.status !== 200 || !ready || is1101(result.status, result.body)) healthy = false;
      }
      if (healthy) break;
      await new Promise(resolve => setTimeout(resolve, 3000));
    }
    if (!healthy) {
      throw new Error("Candidate runtime checks failed; production Worker was not deleted.");
    }
    console.log("CANDIDATE_PASS " + candidate + " passed binding and runtime checks.");
  } finally {
    await deleteIfPresent(candidate);
    await unlink(candidateConfig).catch(() => {});
  }
}

async function main() {
  if (!configPath || !paths.length) throw new Error("Missing --config or --probe-path.");
  if (!/^[a-f0-9]{32}$/i.test(account) || token.length < 32) throw new Error("Cloudflare account ID/API token missing or invalid.");
  if (!/^[a-z0-9-]{3,63}$/i.test(subdomain)) throw new Error("Workers subdomain missing or invalid.");
  const config = await readFile(configPath, "utf8");
  const match = /^name\s*=\s*"([a-z0-9-]+)"/im.exec(config);
  if (!match) throw new Error("Cannot identify Worker name from Wrangler config.");
  const worker = match[1];
  const base = "https://" + worker + "." + subdomain + ".workers.dev";
  let incident = null;
  for (const path of paths) {
    const result = await probe(base + path);
    console.log("PRECHECK " + worker + path + " HTTP " + result.status + " " + result.body.slice(0, 350));
    if (is1101(result.status, result.body)) incident = { path, ...result };
  }
  if (!incident) {
    console.log("PASS: " + worker + " has no 1101 signature; no DELETE performed.");
    return;
  }
  console.warn("::warning::Confirmed 1101 on " + worker + incident.path + "; preparing same-name replacement.");
  const before = await settings(worker);
  if (!before.response.ok || before.payload?.success !== true || !Array.isArray(before.payload?.result?.bindings)) {
    throw new Error("Refusing deletion: current settings/bindings cannot be captured (HTTP " + before.response.status + ").");
  }
  const expected = bindingSignature(before.payload.result.bindings);
  console.log("BINDING_SNAPSHOT " + JSON.stringify(expected));
  if (!wrangler(configPath, secretFile, true, worker)) throw new Error("Refusing deletion: Wrangler dry-run failed.");
  // A candidate with the same bundle, resource IDs, bindings and secrets must
  // pass real Workers.dev probes before the production script can be deleted.
  await validateReplacementCandidate(configPath, config, secretFile, worker, expected, paths, subdomain);
  const deleted = await apiCall(api + "/workers/scripts/" + encodeURIComponent(worker), { method: "DELETE" });
  if (!deleted.response.ok || deleted.payload?.success !== true) {
    throw new Error("DELETE failed for " + worker + " (HTTP " + deleted.response.status + "): " + JSON.stringify(deleted.payload?.errors || []));
  }
  console.log("DELETE_ACCEPTED " + worker);
  await waitSettings(worker, false);
  console.log("DELETE_VERIFIED " + worker);
  let recreated = false;
  let lastError = "";
  for (let attempt = 1; attempt <= 3; attempt++) {
    console.log("RECREATE " + worker + " attempt " + attempt + "/3");
    try {
      if (wrangler(configPath, secretFile, false, worker)) { recreated = true; break; }
      lastError = "Wrangler exited non-zero";
    } catch (error) { lastError = String(error); }
    if (attempt < 3) await new Promise(resolve => setTimeout(resolve, attempt * 5000));
  }
  if (!recreated) throw new Error(worker + " was deleted, but same-name recreation failed: " + lastError);
  const after = await waitSettings(worker, true);
  const actual = bindingSignature(after.payload.result.bindings);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error("Binding signature mismatch after recreation. Expected " + JSON.stringify(expected) + "; got " + JSON.stringify(actual));
  }
  const route = await apiCall(api + "/workers/scripts/" + encodeURIComponent(worker) + "/subdomain", {
    method: "POST", body: JSON.stringify({ enabled: true })
  });
  if (!route.response.ok || route.payload?.success !== true || route.payload?.result?.enabled !== true) {
    throw new Error("Recreated Worker workers.dev route could not be enabled: " + JSON.stringify(route.payload?.errors || route.payload || {}));
  }
  let healthy = false;
  for (let attempt = 1; attempt <= 8; attempt++) {
    healthy = true;
    for (const path of paths) {
      const result = await probe(base + path);
      let body = null;
      try { body = JSON.parse(result.body); } catch {}
      const ready = body?.ok === true || (body?.ok === undefined && (body?.status === "ready" || body?.ready === true));
      console.log("POSTCHECK " + worker + path + " HTTP " + result.status + " " + result.body.slice(0, 350));
      if (result.status !== 200 || !ready || is1101(result.status, result.body)) healthy = false;
    }
    if (healthy) break;
    await new Promise(resolve => setTimeout(resolve, 3000));
  }
  if (!healthy) throw new Error(worker + " was recreated with matching bindings, but runtime checks still fail; 1101 root cause remains unresolved.");
  console.log("PASS: " + worker + " deleted/recreated with same name; bindings preserved; workers.dev enabled; probes healthy.");
}
main().catch(error => {
  console.error("::error::" + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
});
