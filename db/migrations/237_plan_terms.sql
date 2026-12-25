-- 237: every paid period keeps its own copy of the plan (seats, units, credits), so editing a plan changes new purchases and
-- renewals only. next_plan / next_plan_from: a smaller plan paid while the current one runs starts at the next period.
-- price_lock_manual: the platform owner's 12 month price lock, which a payment does not use up.
ALTER TABLE payments ADD COLUMN IF NOT EXISTS terms jsonb;
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS next_plan text;
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS next_plan_from timestamptz;
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS price_lock_manual boolean NOT NULL DEFAULT false;

-- Running paid periods keep what their plan gives today.
UPDATE payments p SET terms = jsonb_build_object('plan', c.id, 'seats', c.seats, 'units', c.units, 'credits', c.credits)
  FROM agencies a, credit_plans c
 WHERE a.id = p.agency_id AND c.id = a.plan AND a.paid_until > NOW()
   AND p.id = (SELECT q.id FROM payments q WHERE q.agency_id = a.id AND q.kind IN ('plan', 'upgrade') AND q.plan = a.plan AND q.status = 'confirmed'
                ORDER BY q.confirmed_at DESC NULLS LAST LIMIT 1);

-- The lock a customer had earned, kept while the owner's manual lock is on.
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS lock_before JSONB;
