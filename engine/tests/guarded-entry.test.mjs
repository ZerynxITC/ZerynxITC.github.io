import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const entry = readFileSync(new URL("../src/guarded-entry.ts", import.meta.url), "utf8");
const config = readFileSync(new URL("../wrangler.template.toml", import.meta.url), "utf8");

test("production Worker uses the app module as its static entrypoint", () => {
  const app = readFileSync(new URL("../src/app.ts", import.meta.url), "utf8");
  assert.ok(config.includes('main = "src/app.ts"'));
  assert.doesNotMatch(config, /guarded-entry/);
  assert.match(app, /Keep the production Worker entrypoint static/);
});

test("guarded boot does not expose stack traces to public callers", () => {
  assert.match(entry, /ENGINE_BOOT_FAILURE/);
  assert.match(entry, /The application module could not start/);
  assert.doesNotMatch(entry, /"stack"\s*:/);
  assert.match(entry, /console\.error\("ZERYNX_GUARDED_BOOT_FAILURE", JSON\.stringify\(detail\)\)/);
  assert.doesNotMatch(entry, /url\.pathname === "\/"/);
});


test("CORE i7 generated Workers use guarded boot so app module failures are captured", () => {
  const generator = readFileSync(new URL("../cluster/generate-configs.mjs", import.meta.url), "utf8");
  assert.match(generator, /common\(worker\.name, "\.\.\/\.\.\/src\/guarded-entry\.ts", vars, extras, true\)/);
  assert.match(entry, /await import\("\.\/app"\)/);
  assert.match(entry, /ZERYNX_GUARDED_BOOT_FAILURE/);
});
