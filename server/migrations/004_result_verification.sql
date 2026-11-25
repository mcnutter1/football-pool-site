-- Independent verification of every recorded winner against a second score source.
ALTER TABLE results ADD COLUMN verify_status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE results ADD COLUMN verify_detail TEXT;
ALTER TABLE results ADD COLUMN verified_at TEXT;
ALTER TABLE results ADD COLUMN verify_attempts INTEGER NOT NULL DEFAULT 0;
