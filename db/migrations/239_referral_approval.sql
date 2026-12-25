-- 239: a referral reward waits for the platform owner's approval before it is given.
ALTER TABLE referral_rewards DROP CONSTRAINT IF EXISTS referral_rewards_status_check;
ALTER TABLE referral_rewards ADD CONSTRAINT referral_rewards_status_check CHECK (status IN ('applied', 'credit', 'over_limit', 'waiting', 'declined'));
