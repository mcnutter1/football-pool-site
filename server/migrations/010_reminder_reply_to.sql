-- Reminders have always been sent with the sending admin as Reply-To; record it for earlier rows.
UPDATE email_outbox SET reply_to = sent_by WHERE kind LIKE 'reminder%' AND reply_to IS NULL AND sent_by IS NOT NULL;
