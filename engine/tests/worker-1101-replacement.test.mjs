import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const helper = await readFile(new URL("../scripts/replace-worker-on-1101.mjs", import.meta.url), "utf8");

test("1101 candidate creation requires a confirmed Cloudflare runtime 1101 signature", () => {
  assert.match(helper, /function is1101/);
  assert.match(helper, /let confirmed1101 = false/);
  assert.match(helper, /if \(!confirmed1101\)/);
  assert.match(helper, /NO_CONFIRMED_1101/);
  assert.match(helper, /CONFIRMED_1101/);
});

test("an unconfirmed or check-only incident never deploys a candidate", () => {
  const gate = helper.indexOf("if (!confirmed1101)");
  const deploy = helper.indexOf("if (!deploy(candidateConfig, secretFile, false))");
  const checkOnly = helper.indexOf('if (args.includes("--check-only"))');
  assert.ok(gate >= 0 && checkOnly > gate && deploy > checkOnly);
  assert.match(helper, /CHECK_ONLY: original Worker left untouched/);
});

test("candidate uses a distinct name and preserves relative Wrangler entrypoint paths", () => {
  assert.match(helper, /const candidate = \(originalWorker \+ \(candidateSuffix \|\| \("-r" \+ run \+ "a" \+ attempt\)\)\)/);
  assert.match(helper, /candidateAlreadyExists && !reuseCandidate/);
  assert.match(helper, /REUSING_EXISTING_CANDIDATE/);
  assert.match(helper, /const candidateConfig = configPath \+ "\.candidate-/);
  assert.match(helper, /original\.replace\(\/\^name/);
  assert.match(helper, /Refusing to overwrite existing candidate/);
});

test("candidate snapshots and verifies the original Worker binding signature", () => {
  assert.match(helper, /const expected = await settings\(originalWorker\)/);
  assert.match(helper, /const expectedBindings = bindingSignature/);
  assert.match(helper, /const after = await waitSettings\(candidate\)/);
  assert.match(helper, /const actualBindings = bindingSignature/);
  assert.match(helper, /Candidate binding signature mismatch/);
});

test("candidate is dry-run before deployment and receives independent health probes", () => {
  const dryRun = helper.indexOf("deploy(candidateConfig, secretFile, true)");
  const deploy = helper.indexOf("deploy(candidateConfig, secretFile, false)");
  const settings = helper.indexOf("await waitSettings(candidate)");
  const health = helper.indexOf("CANDIDATE_PROBE");
  assert.ok(dryRun >= 0 && deploy > dryRun && settings > deploy && health > settings);
  assert.match(helper, /CANDIDATE_HEALTHY/);
});

test("1101 recovery never deletes or overwrites the original Worker and never cuts traffic over", () => {
  assert.doesNotMatch(helper, /method:\s*"DELETE"/);
  assert.doesNotMatch(helper, /waitSettings\(originalWorker,\s*false\)/);
  assert.match(helper, /ORIGINAL_PRESERVED/);
  assert.match(helper, /CUTOVER_NOT_PERFORMED/);
});

test("candidate preserves readable original plain-text vars and refuses to guess missing secrets", () => {
  assert.match(helper, /preserveMissingPlainTextBindings/);
  assert.match(helper, /PRESERVED_ORIGINAL_PLAIN_TEXT_BINDINGS/);
  assert.match(helper, /Original plain-text binding .* has no readable value/);
  assert.match(helper, /missing secret binding .* refusing to invent/);
});
