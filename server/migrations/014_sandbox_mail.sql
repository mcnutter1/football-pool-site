-- Sandbox only: accounts whose address (including +tag variants) may receive real email from the sandbox.
ALTER TABLE users ADD COLUMN sandbox_mail INTEGER NOT NULL DEFAULT 0;
