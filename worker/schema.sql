CREATE TABLE IF NOT EXISTS nodes (
  id TEXT PRIMARY KEY,
  uri TEXT NOT NULL,
  protocol TEXT NOT NULL,
  host TEXT NOT NULL,
  port INTEGER NOT NULL,
  latency_ms INTEGER,
  status TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  source TEXT
);
CREATE INDEX IF NOT EXISTS idx_nodes_status_latency ON nodes(status, latency_ms);
CREATE TABLE IF NOT EXISTS refresh_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  fetched INTEGER NOT NULL DEFAULT 0,
  valid INTEGER NOT NULL DEFAULT 0,
  reachable INTEGER NOT NULL DEFAULT 0,
  published INTEGER NOT NULL DEFAULT 0,
  error TEXT
);