import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../src/core-entry.ts", import.meta.url), "utf8");

test("Core health and binding routes avoid runtime and application module imports", () => {
  assert.match(source, /^import type \{ CoreEnv \} from ["']\.\/core-runtime["'];?$/m);
  assert.doesNotMatch(source, /^import \{[^}]*dispatchCoreRequest[^}]*\} from ["']\.\/core-runtime["'];?$/m);
  const runtimeGate = source.indexOf('if(isGet&&pathname==="/__runtime")');
  const dynamicImport = source.indexOf('await import("./app")');
  assert.ok(runtimeGate >= 0 && dynamicImport > runtimeGate);
});

test("application module load failures are logged and returned as 503, not uncaught 1101", () => {
  assert.match(source, /ZERYNX_CORE_APP_LOAD_FAILED/);
  assert.match(source, /CORE_APP_LOAD_FAILED/);
  assert.match(source, /ZERYNX_CORE_ENTRYPOINT_FAILURE/);
  assert.match(source, /CORE_ENTRYPOINT_FAILURE/);
  assert.match(source, /json\(\{ok:false,[\s\S]*?\},503\)/);
});
