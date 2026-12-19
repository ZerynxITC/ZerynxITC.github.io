-- Expand per-subscription profile storage for the validated multi-protocol pool.
-- The previous trigger capped each subscription at eight profiles, blocking
-- the combined eight VLESS plus eight Trojan profiles.
DROP TRIGGER IF EXISTS trg_config_profiles_max_eight;
DROP TRIGGER IF EXISTS trg_config_profiles_max_eight_update;
DROP TRIGGER IF EXISTS trg_config_profiles_max_32;
DROP TRIGGER IF EXISTS trg_config_profiles_max_32_update;

CREATE TRIGGER trg_config_profiles_max_32
BEFORE INSERT ON config_profiles
WHEN (SELECT COUNT(*) FROM config_profiles WHERE subscription_id = NEW.subscription_id) >= 32
BEGIN
  SELECT RAISE(ABORT, 'MAX_32_CONFIG_PROFILES');
END;

CREATE TRIGGER trg_config_profiles_max_32_update
BEFORE UPDATE OF subscription_id ON config_profiles
WHEN NEW.subscription_id <> OLD.subscription_id
 AND (SELECT COUNT(*) FROM config_profiles WHERE subscription_id = NEW.subscription_id) >= 32
BEGIN
  SELECT RAISE(ABORT, 'MAX_32_CONFIG_PROFILES');
END;
