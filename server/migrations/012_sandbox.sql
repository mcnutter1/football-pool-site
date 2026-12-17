-- Instance identity (core vs sandbox) so a sandbox process can never open the core database, plus sandbox tester feedback.
CREATE TABLE instance_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE feedback (
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  user_email TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL CHECK (kind IN ('bug','ux','copy','idea','praise')),
  severity TEXT NOT NULL DEFAULT 'normal' CHECK (severity IN ('low','normal','high','blocker')),
  message TEXT NOT NULL,
  page_url TEXT NOT NULL DEFAULT '',
  screen TEXT NOT NULL DEFAULT '',
  modal TEXT NOT NULL DEFAULT '',
  element TEXT,
  context TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','triaged','done','wontfix')),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX feedback_status ON feedback(status, id);

CREATE TABLE sandbox_sso_nonces (
  nonce TEXT PRIMARY KEY,
  used_at TEXT NOT NULL
);
