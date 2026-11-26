-- Web push subscriptions (one per browser per pool) and a log so each event is sent once.
CREATE TABLE push_subscriptions (
  id INTEGER PRIMARY KEY,
  contest_id INTEGER NOT NULL REFERENCES contests(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  device_id TEXT,
  prefs TEXT NOT NULL DEFAULT '{}',
  watch TEXT NOT NULL DEFAULT '[]',
  failures INTEGER NOT NULL DEFAULT 0,
  last_sent_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (contest_id, endpoint)
);
CREATE INDEX push_subs_contest ON push_subscriptions(contest_id);

CREATE TABLE push_log (
  contest_id INTEGER NOT NULL REFERENCES contests(id) ON DELETE CASCADE,
  event_key TEXT NOT NULL,
  sent INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (contest_id, event_key)
);
