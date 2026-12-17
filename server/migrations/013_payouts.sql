-- Prize payout workflow: ask the winner how to be paid (or to donate it back), record replies and how it was paid.
ALTER TABLE results ADD COLUMN payout_status TEXT;
ALTER TABLE results ADD COLUMN payout_order_id INTEGER;
ALTER TABLE results ADD COLUMN payout_offer TEXT;
ALTER TABLE results ADD COLUMN payout_reply TEXT;
ALTER TABLE results ADD COLUMN payout_method TEXT;
ALTER TABLE results ADD COLUMN payout_note TEXT;
ALTER TABLE results ADD COLUMN payout_token_hash TEXT;
ALTER TABLE results ADD COLUMN payout_requested_at TEXT;
ALTER TABLE results ADD COLUMN payout_replied_at TEXT;
CREATE UNIQUE INDEX results_payout_token ON results(payout_token_hash) WHERE payout_token_hash IS NOT NULL;
