-- Email history per team/pool/entry with delivery, open and click tracking.
ALTER TABLE email_outbox ADD COLUMN tenant_id INTEGER;
ALTER TABLE email_outbox ADD COLUMN contest_id INTEGER;
ALTER TABLE email_outbox ADD COLUMN order_id INTEGER;
ALTER TABLE email_outbox ADD COLUMN kind TEXT;
ALTER TABLE email_outbox ADD COLUMN body_html TEXT;
ALTER TABLE email_outbox ADD COLUMN reply_to TEXT;
ALTER TABLE email_outbox ADD COLUMN message_id TEXT;
ALTER TABLE email_outbox ADD COLUMN token TEXT;
ALTER TABLE email_outbox ADD COLUMN links TEXT;
ALTER TABLE email_outbox ADD COLUMN delivery TEXT;
ALTER TABLE email_outbox ADD COLUMN delivered_at TEXT;
ALTER TABLE email_outbox ADD COLUMN bounce_type TEXT;
ALTER TABLE email_outbox ADD COLUMN opened_at TEXT;
ALTER TABLE email_outbox ADD COLUMN open_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE email_outbox ADD COLUMN auto_open_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE email_outbox ADD COLUMN clicked_at TEXT;
ALTER TABLE email_outbox ADD COLUMN click_count INTEGER NOT NULL DEFAULT 0;
CREATE INDEX email_outbox_tenant ON email_outbox(tenant_id, id);
CREATE INDEX email_outbox_contest ON email_outbox(contest_id, id);
CREATE INDEX email_outbox_order ON email_outbox(order_id);
CREATE INDEX email_outbox_message ON email_outbox(message_id);
CREATE UNIQUE INDEX email_outbox_token ON email_outbox(token) WHERE token IS NOT NULL;

CREATE TABLE email_events (
  id INTEGER PRIMARY KEY,
  outbox_id INTEGER NOT NULL REFERENCES email_outbox(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  source TEXT NOT NULL,
  machine INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  ip TEXT,
  user_agent TEXT,
  url TEXT,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX email_events_outbox ON email_events(outbox_id, id);

-- Existing reminders: attach them to their entry/pool so they show in history.
UPDATE email_outbox SET kind = 'reminder' WHERE kind IS NULL AND subject LIKE 'Reminder: payment%';
UPDATE email_outbox SET kind = 'reminder_final' WHERE kind IS NULL AND subject LIKE 'Final notice:%';
UPDATE email_outbox SET kind = 'receipt' WHERE kind IS NULL AND subject LIKE 'Your % reservation — %';
UPDATE email_outbox SET order_id = (SELECT o.id FROM orders o WHERE lower(o.email) = lower(email_outbox.to_email)
    AND email_outbox.subject LIKE '%' || o.reference || '%' LIMIT 1)
  WHERE order_id IS NULL AND kind = 'receipt';
UPDATE email_outbox SET order_id = (SELECT CAST(substr(a.target, 7) AS INTEGER) FROM audit_log a WHERE a.action = 'payment_reminder'
    AND json_extract(a.details, '$.to') = email_outbox.to_email AND abs(julianday(a.created_at) - julianday(email_outbox.created_at)) < 0.0007 LIMIT 1)
  WHERE order_id IS NULL AND kind IN ('reminder', 'reminder_final');
UPDATE email_outbox SET contest_id = (SELECT contest_id FROM orders WHERE id = email_outbox.order_id) WHERE order_id IS NOT NULL;
UPDATE email_outbox SET tenant_id = (SELECT tenant_id FROM contests WHERE id = email_outbox.contest_id) WHERE contest_id IS NOT NULL;
