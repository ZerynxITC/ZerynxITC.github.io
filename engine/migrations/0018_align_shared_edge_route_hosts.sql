-- Move the four logical Config Center routes from the retired account host
-- to the newly verified Cloudflare account. These are shared edge routes,
-- not fixed-country egress locations.
UPDATE nodes SET endpoint='https://zerynx-gateway-01.m-mamad2030.workers.dev',
  updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id='DE';
UPDATE nodes SET endpoint='https://zerynx-gateway-02.m-mamad2030.workers.dev',
  updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id='GB';
UPDATE nodes SET endpoint='https://zerynx-gateway-03.m-mamad2030.workers.dev',
  updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id='US';
UPDATE nodes SET endpoint='https://zerynx-gateway-04.m-mamad2030.workers.dev',
  updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id='TR';
