CREATE TABLE IF NOT EXISTS radar_results (
  id TEXT PRIMARY KEY,
  core_id INTEGER NOT NULL,
  pool_id INTEGER NOT NULL,
  store_id INTEGER NOT NULL CHECK (store_id BETWEEN 1 AND 6),
  radar_kind TEXT NOT NULL CHECK (radar_kind IN ('ip','dns')),
  radar_index INTEGER NOT NULL,
  host TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  checked_at INTEGER NOT NULL,
  UNIQUE(core_id, store_id, radar_kind, radar_index, host)
);
CREATE INDEX IF NOT EXISTS idx_radar_results_host_kind_time
  ON radar_results(host, radar_kind, checked_at DESC);
