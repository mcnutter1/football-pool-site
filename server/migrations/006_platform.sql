-- Platform administration: disable accounts, store inbound email, track replies.
ALTER TABLE users ADD COLUMN disabled_at TEXT;

CREATE TABLE inbound_emails (
  id INTEGER PRIMARY KEY,
  message_id TEXT UNIQUE,
  to_addr TEXT NOT NULL DEFAULT '',
  from_addr TEXT NOT NULL DEFAULT '',
  from_name TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  body_text TEXT NOT NULL DEFAULT '',
  body_html TEXT NOT NULL DEFAULT '',
  spam TEXT,
  virus TEXT,
  received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  read_at TEXT,
  archived_at TEXT,
  replied_at TEXT
);
CREATE INDEX inbound_received ON inbound_emails(archived_at, received_at);

ALTER TABLE email_outbox ADD COLUMN from_email TEXT;
ALTER TABLE email_outbox ADD COLUMN inbound_id INTEGER REFERENCES inbound_emails(id) ON DELETE SET NULL;
ALTER TABLE email_outbox ADD COLUMN sent_by TEXT;
