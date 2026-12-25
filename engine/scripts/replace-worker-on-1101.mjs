import { spawnSync } from "node:child_process";
import { readFile, writeFile, rm, appendFile } from "node:fs/promises";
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
const candidateSuffix = one("--candidate-suffix");
const reuseCandidate = args.includes("--reuse-candidate");
const token = process.env.CF_API_TOKEN || process.env.CLOUDFLARE_API_TOKEN || "";
const account = process.env.CF_ACCOUNT_ID || process.env.CLOUDFLARE_ACCOUNT_ID || "";
const api = "https://api.cloudflare.com/client/v4/accounts/" + account;

function bindingSignature(bindings) {
  return bindings.map(x => String(x?.name || "") + ":" + String(x?.type || "")).sort();
}

function preserveMissingPlainTextBindings(config, bindings, secretNames = []) {
  const varsMatch = /^\[vars\]\s*$/m.exec(config);
  if (!varsMatch) throw new Error("Candidate config has no [vars] section; cannot preserve original Worker variables safely.");
  const varsStart = varsMatch.index + varsMatch[0].length;
  const nextSection = config.slice(varsStart).search(/^\s*\[[^\]]+\]/m);
  const varsEnd = nextSection < 0 ? config.length : varsStart + nextSection;
  const varsBlock = config.slice(varsStart, varsEnd);
  const additions = [];
  const providedSecrets = new Set(secretNames);
  for (const binding of bindings) {
    const name = String(binding?.name || "");
    if (!name) continue;
    const alreadyPresent = varsBlock.split(/\r?\n/).some(line => line.trim().startsWith(name + " ="));
    const configuredResource = new RegExp("^\\s*binding\\s*=\\s*\"" + name + "\"", "m").test(config);
    if (alreadyPresent || configuredResource) continue;
    if (binding.type === "plain_text") {
      if (typeof binding.text !== "string") throw new Error("Original plain-text binding " + name + " has no readable value; refusing to guess it.");
      additions.push(name + " = " + JSON.stringify(binding.text));
    } else if (binding.type === "secret_text") {
      if (!providedSecrets.has(name)) throw new Error("Candidate config is missing secret binding " + name + "; refusing to invent or replace its value.");
      continue;
    } else {
      throw new Error("Candidate config is missing non-variable binding " + name + " (" + binding.type + ").");
    }
  }
  if (!additions.length) return config;
  console.log("PRESERVED_ORIGINAL_PLAIN_TEXT_BINDINGS " + additions.map(line => line.split(" = ")[0]).join(","));
  return config.slice(0, varsEnd) + "\n" + additions.join("\n") + config.slice(varsEnd);
}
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
    return { status: response.status, body: (await response.text()).slice(0, 2500), ray: response.headers.get("cf-ray") || "" };
  } catch (error) {
    return { status: 0, body: String(error).slice(0, 400), ray: "" };
  }
}
function deploy(config, secret, dryRun) {
  const a = ["wrangler", "deploy"];
  if (dryRun) a.push("--dry-run", "--outdir", join(tmpdir(), "zerynx-candidate-dry-run"));
  a.push("--config", config);
  if (secret) a.push("--secrets-file", secret);
  const result = spawnSync("npx", a, { stdio: "inherit", env: process.env });
  if (result.error) throw result.error;
  return result.status === 0;
}
async function waitSettings(worker) {
  for (let i = 0; i < 15; i++) {
    const result = await settings(worker);
    if (result.response.ok && result.payload?.success === true && Array.isArray(result.payload?.result?.bindings)) return result;
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  throw new Error("Candidate Worker settings/bindings did not become visible.");
}
async function writeCoreOutput(originalWorker, value) {
  const match = /^zerynx-core-(\d{2})-v2$/.exec(originalWorker);
  if (!match || !process.env.GITHUB_OUTPUT) return;
  await appendFile(process.env.GITHUB_OUTPUT, "core_" + match[1] + "=" + value + "\n");
}
async function main() {
  if (!configPath || !paths.length) throw new Error("Missing --config or --probe-path.");
  if (!/^[a-f0-9]{32}$/i.test(account) || token.length < 32) throw new Error("Cloudflare account ID/API token missing or invalid.");
  if (!/^[a-z0-9-]{3,63}$/i.test(subdomain)) throw new Error("Workers subdomain missing or invalid.");

  const original = await readFile(configPath, "utf8");
  const match = /^name\s*=\s*"([a-z0-9-]+)"/im.exec(original);
  if (!match) throw new Error("Cannot identify original Worker name from Wrangler config.");
  const originalWorker = match[1];
  const run = String(process.env.GITHUB_RUN_ID || Date.now()).replace(/[^0-9]/g, "").slice(-12);
  const attempt = String(process.env.GITHUB_RUN_ATTEMPT || "1").replace(/[^0-9]/g, "").slice(-2) || "1";
  if (candidateSuffix && !/^-r[0-9a-z-]{3,30}$/i.test(candidateSuffix)) throw new Error("Invalid --candidate-suffix.");
  const candidate = (originalWorker + (candidateSuffix || ("-r" + run + "a" + attempt))).slice(0, 63).replace(/-+$/g, "");
  const testerSuffix = "-r" + run + "a" + attempt;
  const base = "https://" + candidate + "." + subdomain + ".workers.dev";

  let confirmed1101 = false;
  for (const path of paths) {
    const result = await probe("https://" + originalWorker + "." + subdomain + ".workers.dev" + path);
    console.log("PRECHECK " + originalWorker + path + " HTTP " + result.status + " CF-RAY " + result.ray + " " + result.body.slice(0, 250));
    if (is1101(result.status, result.body)) {
      confirmed1101 = true;
      console.log("CONFIRMED_1101 " + originalWorker + path);
      break;
    }
  }
  if (!confirmed1101) {
    console.log("NO_CONFIRMED_1101: original Worker left untouched; no candidate deployed.");
    await writeCoreOutput(originalWorker, originalWorker);
    return;
  }
  if (args.includes("--check-only")) {
    console.log("CHECK_ONLY: original Worker left untouched; no candidate deployed.");
    return;
  }

  const exists = await settings(candidate);
  const candidateAlreadyExists = exists.response.ok && exists.payload?.success === true;
  if (candidateAlreadyExists && !reuseCandidate) {
    throw new Error("Refusing to overwrite existing candidate " + candidate + "; use a new workflow run/attempt or explicitly pass --reuse-candidate for a verified candidate.");
  }
  if (candidateAlreadyExists && reuseCandidate) console.log("REUSING_EXISTING_CANDIDATE " + candidate + " after original 1101 reconfirmation.");

  const expected = await settings(originalWorker);
  if (!expected.response.ok || expected.payload?.success !== true || !Array.isArray(expected.payload?.result?.bindings)) {
    throw new Error("Cannot capture original Worker binding signature; refusing candidate deployment.");
  }
  const expectedBindings = bindingSignature(expected.payload.result.bindings);
  console.log("ORIGINAL_PRESERVED " + originalWorker);
  console.log("CANDIDATE " + candidate);
  console.log("BINDING_SIGNATURE_CAPTURED " + expectedBindings.length + " bindings");

  const candidateConfig = configPath + ".candidate-" + run + "-" + attempt + ".toml";
  try {
    let renamedBase = original.replace(/^name\s*=\s*"[^"]+"/im, 'name = "' + candidate + '"');
    if (process.env.ZERYNX_TESTER_CANDIDATES === "true") {
      for (const index of ["01", "02", "03"]) {
        renamedBase = renamedBase.replaceAll('service = "zerynx-config-tester-' + index + '"', 'service = "zerynx-config-tester-' + index + testerSuffix + '"' );
      }
    }
    let providedSecretNames = [];
    if (secretFile) {
      const secretPayload = JSON.parse(await readFile(secretFile, "utf8"));
      providedSecretNames = Object.keys(secretPayload || {});
    }
    const renamed = preserveMissingPlainTextBindings(renamedBase, expected.payload.result.bindings, providedSecretNames);
    await writeFile(candidateConfig, renamed, { mode: 0o600 });
    if (!deploy(candidateConfig, secretFile, true)) throw new Error("Candidate Wrangler dry-run failed.");
    if (!deploy(candidateConfig, secretFile, false)) throw new Error("Candidate deployment failed.");
    const after = await waitSettings(candidate);
    const actualBindings = bindingSignature(after.payload.result.bindings);
    if (JSON.stringify(actualBindings) !== JSON.stringify(expectedBindings)) {
      throw new Error("Candidate binding signature mismatch. Expected " + JSON.stringify(expectedBindings) + "; got " + JSON.stringify(actualBindings));
    }
    const route = await apiCall(api + "/workers/scripts/" + encodeURIComponent(candidate) + "/subdomain", {
      method: "POST", body: JSON.stringify({ enabled: true })
    });
    if (!route.response.ok || route.payload?.success !== true || route.payload?.result?.enabled !== true) {
      throw new Error("Candidate workers.dev route could not be enabled: " + JSON.stringify(route.payload?.errors || route.payload || {}));
    }

    let consecutiveHealthy = 0;
    for (let attemptNo = 1; attemptNo <= 20; attemptNo++) {
      let cycleHealthy = true;
      for (const path of paths) {
        const result = await probe(base + path);
        let body = null;
        try { body = JSON.parse(result.body); } catch {}
        const ready = body?.ok === true || body?.status === "ready" || body?.ready === true;
        console.log("CANDIDATE_PROBE " + candidate + path + " HTTP " + result.status + " CF-RAY " + result.ray + " " + result.body.slice(0, 250));
        if (result.status !== 200 || !ready || is1101(result.status, result.body)) cycleHealthy = false;
      }
      consecutiveHealthy = cycleHealthy ? consecutiveHealthy + 1 : 0;
      console.log("CANDIDATE_STABILITY " + candidate + " consecutive_passes=" + consecutiveHealthy + "/3 cycle=" + attemptNo + "/20");
      if (consecutiveHealthy >= 3) break;
      await new Promise(resolve => setTimeout(resolve, 5000));
    }
    if (consecutiveHealthy < 3) throw new Error("Candidate " + candidate + " did not achieve three consecutive full readiness cycles. Original Worker remains untouched; inspect propagation/runtime evidence and deploy another uniquely named candidate.");
    console.log("CANDIDATE_HEALTHY " + candidate);
    await writeCoreOutput(originalWorker, candidate);
    console.log("CUTOVER_NOT_PERFORMED: update dependent Service Bindings only after explicit health and integration validation.");
  } finally {
    await rm(candidateConfig, { force: true });
  }
}
main().catch(error => {
  console.error("::error::" + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
});
