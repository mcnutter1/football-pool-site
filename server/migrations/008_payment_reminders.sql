-- Payment reminder emails sent to entrants with unpaid squares/entries.
ALTER TABLE orders ADD COLUMN reminder_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN reminded_at TEXT;
ALTER TABLE orders ADD COLUMN reminder_kind TEXT;
