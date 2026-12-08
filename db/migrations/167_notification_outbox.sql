-- 167: reminders are written in the same transaction as their "reminded" stamp and sent after commit. A row left unsent is
-- sent by deliverDue, so it keeps what the first send would have used. buttons hold fixed labels and lead refs / unit codes,
-- push is the text already safe for a push service: no client data beyond title and body.
-- claimed_at: who is sending a 'pending' row right now, so the sender and the recovery never both send it.
-- Rows already there stay valid: no buttons, not urgent, unclaimed.
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS buttons jsonb;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS push jsonb;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS urgent boolean NOT NULL DEFAULT false;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS claimed_at timestamptz;
