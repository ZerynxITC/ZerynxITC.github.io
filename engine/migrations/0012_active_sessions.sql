CREATE TABLE IF NOT EXISTS active_sessions (
  id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_active_sessions_subscription_seen
  ON active_sessions(subscription_id, last_seen_at);
