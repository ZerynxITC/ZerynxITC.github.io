-- Bootstrap four logical issuance routes for four public Cloudflare Worker gateways.
-- These remain shared Cloudflare edge gateways, NOT fixed-country servers or independent egress locations.
INSERT INTO nodes (id, name, region, endpoint, health_path, enabled, status, created_at, updated_at)
VALUES
  ('DE', 'مسیر ۰۱', 'shared-cloudflare-edge', 'https://zerynx-config-engine.zerynxitc.workers.dev', '/api/v1/health', 1, 'unknown', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('GB', 'مسیر ۰۲', 'shared-cloudflare-edge', 'https://zerynx-config-engine.zerynxitc.workers.dev', '/api/v1/health', 1, 'unknown', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('US', 'مسیر ۰۳', 'shared-cloudflare-edge', 'https://zerynx-config-engine.zerynxitc.workers.dev', '/api/v1/health', 1, 'unknown', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('TR', 'مسیر ۰۴', 'shared-cloudflare-edge', 'https://zerynx-config-engine.zerynxitc.workers.dev', '/api/v1/health', 1, 'unknown', strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now'))
ON CONFLICT(id) DO UPDATE SET
  name = excluded.name,
  region = excluded.region,
  endpoint = excluded.endpoint,
  health_path = excluded.health_path,
  enabled = excluded.enabled,
  updated_at = excluded.updated_at;
