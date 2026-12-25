import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../src/core-entry.ts", import.meta.url), "utf8");

test("Core health and binding probes do not statically load the application module", () => {
  assert.doesNotMatch(source, /^import app from ["']\.\/app["'];?$/m);
  const healthGate = source.indexOf("if (isIndependentHealth)");
  const dynamicImport = source.indexOf('await import("./app")');
  assert.ok(healthGate >= 0 && dynamicImport > healthGate);
});

test("application module load failures are logged and returned as 503, not uncaught 1101", () => {
  assert.match(source, /ZERYNX_CORE_APP_LOAD_FAILED/);
  assert.match(source, /CORE_APP_LOAD_FAILED/);
  assert.match(source, /status: 503/);
});
