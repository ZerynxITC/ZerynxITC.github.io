CREATE TABLE IF NOT EXISTS recovery_attempts (
  id TEXT PRIMARY KEY,
  worker_name TEXT NOT NULL,
  incident_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_recovery_attempts_worker_time
  ON recovery_attempts(worker_name, created_at DESC);
