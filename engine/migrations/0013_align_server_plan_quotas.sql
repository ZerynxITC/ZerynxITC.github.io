-- Align the persistent D1 plan-quota triggers with the current public plans.
-- Older 0006 migration versions used a 500 GB DE quota; migrations are immutable,
-- so this forward migration replaces the trigger definitions without rewriting history.
DROP TRIGGER IF EXISTS trg_subscription_plan_quota_insert;
DROP TRIGGER IF EXISTS trg_subscription_plan_quota_update;

CREATE TRIGGER trg_subscription_plan_quota_insert
BEFORE INSERT ON subscriptions
WHEN (NEW.unlimited_expiry = 0 AND NEW.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND NEW.quota_bytes IS NULL)
  OR (NEW.unlimited_expiry = 0 AND NEW.server_code = 'DE' AND NEW.quota_bytes <> 107374182400)
  OR (NEW.unlimited_expiry = 0 AND NEW.server_code = 'GB' AND NEW.quota_bytes <> 53687091200)
  OR (NEW.unlimited_expiry = 0 AND NEW.server_code = 'US' AND NEW.quota_bytes <> 32212254720)
  OR (NEW.unlimited_expiry = 0 AND NEW.server_code = 'TR' AND NEW.quota_bytes <> 16106127360)
  OR (NEW.unlimited_expiry = 1 AND NEW.expires_at < '9999-01-01T00:00:00.000Z')
BEGIN
  SELECT RAISE(ABORT, 'SERVER_PLAN_QUOTA_MISMATCH');
END;

CREATE TRIGGER trg_subscription_plan_quota_update
BEFORE UPDATE OF server_code, quota_bytes, unlimited_expiry, expires_at ON subscriptions
WHEN (NEW.unlimited_expiry = 0 AND NEW.quota_bytes IS NULL)
  OR (NEW.unlimited_expiry = 0 AND NEW.server_code = 'DE' AND NEW.quota_bytes <> 107374182400)
  OR (NEW.unlimited_expiry = 0 AND NEW.server_code = 'GB' AND NEW.quota_bytes <> 53687091200)
  OR (NEW.unlimited_expiry = 0 AND NEW.server_code = 'US' AND NEW.quota_bytes <> 32212254720)
  OR (NEW.unlimited_expiry = 0 AND NEW.server_code = 'TR' AND NEW.quota_bytes <> 16106127360)
  OR (NEW.unlimited_expiry = 1 AND NEW.expires_at < '9999-01-01T00:00:00.000Z')
BEGIN
  SELECT RAISE(ABORT, 'SERVER_PLAN_QUOTA_MISMATCH');
END;
