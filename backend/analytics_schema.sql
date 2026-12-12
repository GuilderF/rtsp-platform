PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS cameras_current (
  camera_id TEXT PRIMARY KEY,
  ip TEXT NOT NULL,
  url TEXT NOT NULL,
  port INTEGER,
  path TEXT,
  country TEXT,
  city TEXT,
  asn TEXT,
  org TEXT,
  group_id TEXT,
  group_size INTEGER NOT NULL DEFAULT 1,
  is_dvr INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  response_time_ms REAL,
  first_seen TEXT,
  last_seen_at TEXT,
  last_checked_at TEXT,
  updated_at TEXT NOT NULL,
  imported_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS camera_checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  camera_id TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  status TEXT NOT NULL,
  response_time_ms REAL,
  error TEXT,
  source TEXT NOT NULL DEFAULT 'sync',
  created_at TEXT NOT NULL,
  FOREIGN KEY (camera_id) REFERENCES cameras_current (camera_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_camera_checks_camera_checked_at
  ON camera_checks (camera_id, checked_at);

CREATE INDEX IF NOT EXISTS idx_camera_checks_checked_at
  ON camera_checks (checked_at);

CREATE INDEX IF NOT EXISTS idx_camera_checks_status
  ON camera_checks (status);

CREATE INDEX IF NOT EXISTS idx_cameras_current_country
  ON cameras_current (country);

CREATE INDEX IF NOT EXISTS idx_cameras_current_asn
  ON cameras_current (asn);

CREATE TABLE IF NOT EXISTS scan_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mode TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL,
  discovered_ips INTEGER,
  valid_streams INTEGER,
  created_at TEXT NOT NULL
);
