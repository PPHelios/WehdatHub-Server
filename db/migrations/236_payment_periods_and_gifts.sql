-- 236: what each plan payment bought. gift: time the platform owner gave for free (amount 0, never revenue, services/billing.js
-- extendPaid). period_start / period_end: the paid period of a plan payment, kept when it is confirmed (empty on older ones), so the
-- owner's monthly value reads the payment behind the running period and not the list price.
ALTER TABLE payments ADD COLUMN IF NOT EXISTS gift boolean NOT NULL DEFAULT false;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS period_start timestamptz;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS period_end timestamptz;
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_amount_egp_check;
ALTER TABLE payments ADD CONSTRAINT payments_amount_egp_check CHECK (amount_egp > 0 OR (gift AND amount_egp = 0));
