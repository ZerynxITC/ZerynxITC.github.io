import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const generator = await readFile(new URL("../cluster/generate-configs.mjs", import.meta.url), "utf8");
const app = await readFile(new URL("../src/app.ts", import.meta.url), "utf8");

test("all generated production Workers enable Cloudflare runtime observability", () => {
  const common = generator.slice(generator.indexOf("const common ="), generator.indexOf("const generatedCluster"));
  assert.match(common, /\[observability\]/);
  assert.match(common, /enabled = true/);
  assert.match(common, /head_sampling_rate = 1\.0/);
  assert.ok(common.indexOf("[observability]") < common.indexOf("[vars]"));
});

test("generated Core Workers use the guarded Core entrypoint and retain required runtime bindings", () => {
  assert.ok(generator.includes('config = common(coreNameFor(worker), "../../src/core-entry.ts", vars, extras, true);'));
  assert.match(generator, /const targetList = WORKER_LAYOUT\.map\(worker => \{/);
  assert.match(generator, /worker\.role === "core" \? coreNameFor\(worker\) : worker\.name/);
  assert.ok(!generator.includes('config = common(worker.name, "../../src/app.ts"'));
  assert.match(generator, /dependencyServiceName\("zerynx-config-tester-0" \+ i\)/);
  assert.match(generator, /config = common\(optimizerServiceName\(worker\.name\), "\.\.\/optimizer-worker\.ts"/);
  assert.match(generator, /service\("OPTIMIZER",coordinatorDependencyServiceName\("zerynx-optimizer-01"\)\)/);
  assert.match(generator, /\[1,2,3\]\.map\(i => service\("TESTER_0" \+ i, dependencyServiceName/);
  assert.match(generator, /service\("TESTER_0"\+\(i\+1\),coordinatorDependencyServiceName/);
  assert.match(generator, /service\("RADAR_0"\+\(i\+1\),coordinatorDependencyServiceName/);
  assert.match(generator, /'APP_ENV = "production"'/);
  assert.match(generator, /'CONFIG_TESTING_REQUIRED = "true"'/);
});

test("generated Worker definitions retain the shared D1/KV and service bindings", () => {
  assert.match(generator, /const d1 =/);
  assert.match(generator, /const radarD1 =/);
  assert.match(generator, /const telemetryD1 =/);
  assert.match(generator, /kv\("RATE_LIMIT", realRate\)/);
  assert.match(generator, /kv\("BOT_STATE", realState\)/);
  assert.match(generator, /const gatewayServiceBindings = gatewayHosts\.map/);
  assert.ok(generator.includes("gatewayServiceBindings + [1,2,3].map"));
  assert.match(app, /GATEWAY_01\?: InternalWorkerBinding/);
  assert.match(app, /group\.binding\.fetch\(probeRequest\)/);
});

test("all five recovery Worker templates enable runtime observability", async () => {
  for (const role of ["watchdog", "diagnostician", "repair", "deployment", "validator"]) {
    const template = await readFile(new URL("../recovery/wrangler." + role + ".toml", import.meta.url), "utf8");
    assert.match(template, /\[observability\]/, role);
    assert.match(template, /enabled = true/, role);
    assert.match(template, /head_sampling_rate = 1\.0/, role);
  }
});
