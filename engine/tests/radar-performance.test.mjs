import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../src/index.ts", import.meta.url), "utf8");

test("Radar caches liveness refreshes to avoid probing on every capacity request", () => {
  assert.match(source, /const RADAR_CACHE_MS = 30_000/);
  assert.match(source, /async function ensureRadarFresh\(env: Env\)/);
  const capacityStart = source.indexOf("async function capacity(env: Env)");
  const capacityEnd = source.indexOf("async function adminOverview", capacityStart);
  const capacitySource = source.slice(capacityStart, capacityEnd);
  assert.match(capacitySource, /ensureRadarFresh\(env\)/);
  assert.doesNotMatch(capacitySource, /probeNodes\(env\)/);
});

test("Radar groups duplicate physical endpoints before probing logical routes", () => {
  assert.match(source, /const groups = new Map<string, \{ target: URL; nodes: Record<string, unknown>\[\]; local: boolean \}>\(\)/);
  assert.match(source, /const key = target\.toString\(\)/);
  assert.match(source, /probe_mode: "local_health_and_deduplicated_http"/);
});


test("shared edge node endpoints follow the configured public gateway", () => {
  assert.match(source, /WORKER_BASE_URL\?: string/);
  assert.match(source, /shared-cloudflare-edge/);
  assert.match(source, /UPDATE nodes SET endpoint = \?, updated_at = \? WHERE id = \?/);
  assert.match(source, /group\.local[\s\S]*?local-edge-fast-path/);
});
