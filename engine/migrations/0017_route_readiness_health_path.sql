-- Route availability is a lightweight gateway/configuration-readiness signal.
-- Full dependency diagnostics remain available separately at /api/v1/health.
UPDATE nodes
SET health_path = '/health',
    status = 'unknown',
    last_check_at = NULL,
    last_latency_ms = NULL,
    last_error = NULL,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE region = 'shared-cloudflare-edge';
