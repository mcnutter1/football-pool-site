-- Platform-wide settings editable by platform admins (secrets are stored encrypted).
CREATE TABLE platform_settings (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);

CREATE TABLE backups (
  id INTEGER PRIMARY KEY,
  trigger TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  started_at TEXT NOT NULL,
  finished_at TEXT,
  s3_key TEXT,
  bytes INTEGER,
  sha256 TEXT,
  error TEXT,
  actor TEXT
);
CREATE INDEX backups_started ON backups(started_at);
