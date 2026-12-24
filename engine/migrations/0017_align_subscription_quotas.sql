PRAGMA foreign_keys = ON;

-- Apply the requested public quotas to newly issued subscriptions:
-- DE 100 GB, GB 5 GB, US 10 GB, TR 20 GB.
-- Existing subscriptions are not rewritten; unchanged legacy plans remain valid
-- when their expiry is extended or their usage metadata changes.
DROP TRIGGER IF EXISTS trg_subscription_plan_quota_insert;
DROP TRIGGER IF EXISTS trg_subscription_plan_quota_update;

CREATE TRIGGER trg_subscription_plan_quota_insert
BEFORE INSERT ON subscriptions
WHEN (NEW.unlimited_expiry = 0 AND NEW.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND NEW.quota_bytes IS NULL)
  OR (NEW.unlimited_expiry = 0 AND NEW.server_code = 'DE' AND NEW.quota_bytes <> 107374182400)
  OR (NEW.unlimited_expiry = 0 AND NEW.server_code = 'GB' AND NEW.quota_bytes <> 5368709120)
  OR (NEW.unlimited_expiry = 0 AND NEW.server_code = 'US' AND NEW.quota_bytes <> 10737418240)
  OR (NEW.unlimited_expiry = 0 AND NEW.server_code = 'TR' AND NEW.quota_bytes <> 21474836480)
  OR (NEW.unlimited_expiry = 1 AND NEW.expires_at < '9999-01-01T00:00:00.000Z')
BEGIN
  SELECT RAISE(ABORT, 'SERVER_PLAN_QUOTA_MISMATCH');
END;

CREATE TRIGGER trg_subscription_plan_quota_update
BEFORE UPDATE OF server_code, quota_bytes, unlimited_expiry, expires_at ON subscriptions
WHEN (NEW.unlimited_expiry = 0 AND NEW.quota_bytes IS NULL)
  OR (NEW.unlimited_expiry = 0
      AND (NEW.server_code <> OLD.server_code
        OR NEW.quota_bytes IS NOT OLD.quota_bytes
        OR NEW.unlimited_expiry <> OLD.unlimited_expiry)
      AND (
        (NEW.server_code = 'DE' AND NEW.quota_bytes <> 107374182400)
        OR (NEW.server_code = 'GB' AND NEW.quota_bytes <> 5368709120)
        OR (NEW.server_code = 'US' AND NEW.quota_bytes <> 10737418240)
        OR (NEW.server_code = 'TR' AND NEW.quota_bytes <> 21474836480)
      ))
  OR (NEW.unlimited_expiry = 1 AND NEW.expires_at < '9999-01-01T00:00:00.000Z')
BEGIN
  SELECT RAISE(ABORT, 'SERVER_PLAN_QUOTA_MISMATCH');
END;
