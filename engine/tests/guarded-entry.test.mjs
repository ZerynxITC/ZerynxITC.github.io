import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import worker from "../src/guarded-entry.ts";

const entry = readFileSync(new URL("../src/guarded-entry.ts", import.meta.url), "utf8");
const config = readFileSync(new URL("../wrangler.template.toml", import.meta.url), "utf8");
const isolationWorkflow = readFileSync(new URL("../../.github/workflows/worker-1101-isolation.yml", import.meta.url), "utf8");

test("legacy production Worker keeps the application as its static entrypoint", () => {
  const app = readFileSync(new URL("../src/app.ts", import.meta.url), "utf8");
  assert.ok(config.includes('main = "src/app.ts"'));
  assert.doesNotMatch(config, /guarded-entry/);
  assert.match(app, /Keep the production Worker entrypoint static/);
});

test("guarded boot does not expose stack traces to public callers", () => {
  assert.match(entry, /ENGINE_BOOT_FAILURE/);
  assert.match(entry, /The application module could not start/);
  assert.match(entry, /stack: error\.stack/);
  assert.doesNotMatch(entry, /JSON\.stringify\(\{\s*ok:\s*false,[\s\S]*?stack:/);
});

test("CORE i7 generated Workers use the static application entrypoint", () => {
  const generator = readFileSync(new URL("../cluster/generate-configs.mjs", import.meta.url), "utf8");
  assert.match(generator, /common\(worker\.name, "\.\.\/\.\.\/src\/app\.ts", vars, extras, true\)/);
  assert.doesNotMatch(generator, /guarded-entry\.ts/);
  const app = readFileSync(new URL("../src/app.ts", import.meta.url), "utf8");
  assert.match(app, /Keep the production Worker entrypoint static/);
});

test("root and __boot identify shell liveness without claiming the app is ready", async () => {
  for (const path of ["/", "/__boot"]) {
    const response = await worker.fetch(new Request("https://core.example" + path), {}, {});
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, "shell_ready");
    assert.equal(body.app_module_loaded, false);
  }
});

test("__app-boot imports the complete application module before reporting readiness", async () => {
  const response = await worker.fetch(new Request("https://core.example/__app-boot"), {}, {});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    status: "application_ready",
    app_module_loaded: true,
    fetch_handler: "available"
  });
});

test("staged isolation diagnostics distinguish shell liveness from real app readiness", () => {
  const shell = isolationWorkflow.indexOf("guarded-entry-shell-liveness");
  const shellStatus = isolationWorkflow.indexOf('"status":"shell_ready"', shell);
  const appBoot = isolationWorkflow.indexOf("guarded-entry-app-boot");
  const appStatus = isolationWorkflow.indexOf('"status":"application_ready"', appBoot);
  const appPing = isolationWorkflow.indexOf("guarded-entry-app-ping");
  const pingSignature = isolationWorkflow.indexOf('"probe":"edge-rtt"', appPing);
  const health = isolationWorkflow.indexOf("guarded-entry-health");
  const healthStatus = isolationWorkflow.indexOf('"status":"ready"', health);
  assert.ok(shell >= 0 && shellStatus > shell);
  assert.ok(appBoot > shell && appStatus > appBoot);
  assert.ok(appPing > appBoot && pingSignature > appPing);
  assert.ok(health > appPing && healthStatus > health);
});

test("the real application ping route works through the guarded entrypoint", async () => {
  const response = await worker.fetch(
    new Request("https://core.example/api/v1/ping"),
    { ALLOWED_ORIGINS: "https://zerynxitc.github.io" },
    { waitUntil() {} }
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.probe, "edge-rtt");
});
