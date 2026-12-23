-- 221: one row per invited agency's first payment that rewarded (or, over the yearly limit, did not reward) its inviter:
-- what it paid caps what the inviter's free month is worth (services/referrals.js). redeemed_at = a waiting credit was used.
CREATE TABLE IF NOT EXISTS referral_rewards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  referrer_id uuid NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  agency_id uuid REFERENCES agencies(id) ON DELETE SET NULL,
  amount_egp integer NOT NULL DEFAULT 0 CHECK (amount_egp >= 0),
  status text NOT NULL CHECK (status IN ('applied', 'credit', 'over_limit')),
  days integer NOT NULL DEFAULT 0 CHECK (days >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  redeemed_at timestamptz
);
CREATE INDEX IF NOT EXISTS referral_rewards_referrer_idx ON referral_rewards (referrer_id, created_at DESC);
ALTER TABLE referral_rewards ENABLE ROW LEVEL SECURITY;
