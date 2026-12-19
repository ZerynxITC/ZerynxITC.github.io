import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/app.ts', import.meta.url), 'utf8');

test('private admin overview endpoint is explicitly authenticated', () => {
  assert.match(source, /path === "\/api\/v1\/admin\/overview" && request\.method === "GET"\) return adminOverview\(request, env\)/);
  const start = source.indexOf('async function adminOverview(');
  const end = source.indexOf('async function upsertNode(', start);
  assert.ok(start >= 0 && end > start);
  const implementation = source.slice(start, end);
  assert.match(implementation, /authorized\(request, internalToken\(env, "admin"\)\)/);
  assert.match(implementation, /UNAUTHORIZED/);
  assert.match(source, /function internalToken\(env: Env, scope: InternalTokenScope\)/);
  assert.match(source, /const token = \(parsed as Record<string, unknown>\)\[scope\]/);
});

test('admin telemetry returns aggregate counters and labels recent activity accurately', () => {
  const start = source.indexOf('async function adminOverview(');
  const end = source.indexOf('async function upsertNode(', start);
  const implementation = source.slice(start, end);
  for (const field of ['total', 'active', 'expired', 'disabled', 'recently_active_5m', 'recent_activity', 'subscription_ref', 'user_ref', 'used_bytes', 'finite_quota_bytes', 'configured', 'online', 'enabled']) {
    assert.ok(implementation.includes(field), 'missing telemetry field: ' + field);
  }
  assert.match(implementation, /not a live connected-session count/);
  assert.doesNotMatch(implementation, /token_hash|config_uri|subscription_url/);
});


test('production release deploys in place and verifies real VLESS traffic without deleting the Worker', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/deploy-engine.yml', import.meta.url), 'utf8');
  assert.match(workflow, /wrangler deploy --config wrangler\.toml/);
  assert.match(workflow, /scripts\/smoke-vless\.mjs/);
  assert.doesNotMatch(workflow, /workers\/scripts\/zerynx-runtime-sanity['"]?\s*,\s*\{\s*method:\s*'DELETE'/);
});
