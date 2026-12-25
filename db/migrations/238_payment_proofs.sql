-- 238: the payer reports a transfer (reference and/or a screenshot), the owner records what arrived and can reject with a
-- reason; unanswered requests expire and can be reopened. Screenshots are private, so they live in the database.
ALTER TABLE payments ADD COLUMN IF NOT EXISTS proof_ref text;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS proof_at timestamptz;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS received_egp integer;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS cancel_reason text;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS reject_reason text;
CREATE TABLE IF NOT EXISTS payment_proofs (
  payment_id bigint PRIMARY KEY REFERENCES payments(id) ON DELETE CASCADE,
  mime text NOT NULL,
  bytes bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE payment_proofs ENABLE ROW LEVEL SECURITY;
