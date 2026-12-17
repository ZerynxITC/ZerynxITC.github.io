import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../src/index.ts", import.meta.url), "utf8");

test("Capacity returns immediately while radar refresh runs in the background", () => {
  assert.match(source, /const RADAR_CACHE_MS = 30_000/);
  assert.match(source, /async function ensureRadarFresh\(env: Env\)/);
  const capacityStart = source.indexOf("async function capacity(env: Env, ctx?: ExecutionContext)");
  const capacityEnd = source.indexOf("async function adminOverview", capacityStart);
  const capacitySource = source.slice(capacityStart, capacityEnd);
  assert.match(capacitySource, /ctx\.waitUntil\(ensureRadarFresh\(env\)/);
  assert.doesNotMatch(capacitySource, /await ensureRadarFresh\(env\)/);
  assert.doesNotMatch(capacitySource, /probeNodes\(env\)/);
});

test("Radar groups duplicate endpoints and never exposes internal node details", () => {
  assert.match(source, /const groups = new Map<string, \{ target: URL; nodes: Record<string, unknown>\[\]; local: boolean \}\>\(\)/);
  assert.match(source, /const key = target\.toString\(\)/);
  const start = source.indexOf("async function radar(");
  const end = source.indexOf("async function capacity(", start);
  const radarSource = source.slice(start, end);
  assert.match(radarSource, /ctx\.waitUntil\(ensureRadarFresh\(env\)/);
  assert.match(radarSource, /ready: Number\(result\?\.ready/);
  assert.doesNotMatch(radarSource, /last_error|endpoint|region|probe_mode|nodes: result/);
});

test("shared edge node endpoints follow the configured public gateway", () => {
  assert.match(source, /WORKER_BASE_URL\?: string/);
  assert.match(source, /shared-cloudflare-edge/);
  assert.match(source, /UPDATE nodes SET endpoint = \?, updated_at = \? WHERE id = \?/);
  assert.match(source, /group\.local[\s\S]*?local-edge-fast-path/);
});

test("local shared-edge checks never publish synthetic zero-millisecond latency", () => {
  assert.match(source, /latency = group\.local \? null : Date\.now\(\) - started/);
});
