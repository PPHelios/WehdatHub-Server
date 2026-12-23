-- 222: when the paid AI call of a helper action started (services/helperActions.js): from then on a cancel or an expiry keeps
-- the charge. picking_until: a choice is being answered right now, so a second identical request waits for it.
ALTER TABLE helper_actions ADD COLUMN IF NOT EXISTS ai_started_at timestamptz;
ALTER TABLE helper_actions ADD COLUMN IF NOT EXISTS picking_until timestamptz;
