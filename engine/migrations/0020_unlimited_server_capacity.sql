-- Public Config Center server account capacity is unlimited on all four routes.
-- Keep per-server health checks; remove only artificial account ceilings.
DROP TRIGGER IF EXISTS trg_subscriptions_server_capacity_insert;
DROP TRIGGER IF EXISTS trg_subscriptions_server_capacity_update;
DROP TRIGGER IF EXISTS trg_subscriptions_country_capacity_insert;
DROP TRIGGER IF EXISTS trg_subscriptions_country_capacity_update;
