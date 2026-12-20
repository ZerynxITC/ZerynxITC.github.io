import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const entry = readFileSync(new URL("../src/guarded-entry.ts", import.meta.url), "utf8");
const config = readFileSync(new URL("../wrangler.template.toml", import.meta.url), "utf8");

test("production Worker uses guarded lazy application boot", () => {
  assert.match(config, /^main = "src\/guarded-entry\.ts"$/m);
  assert.match(entry, /await import\("\.\/app"\)/);
  assert.match(entry, /ZERYNX_GUARDED_BOOT_FAILURE/);
  assert.match(entry, /ENGINE_BOOT_FAILURE/);
  assert.ok(entry.includes('"guarded_entry_ready":true'));
  assert.ok(entry.includes('"app_module_loaded":false'));
});

test("guarded boot does not expose stack traces to public callers", () => {
  assert.match(entry, /ENGINE_BOOT_FAILURE/);
  assert.match(entry, /The application module could not start/);
  assert.doesNotMatch(entry, /stack:/);
});
