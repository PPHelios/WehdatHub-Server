-- 223: confirmed_at = the person confirmed the deletion themselves (a member or a one-person account at once, an agency owner
-- with a sign-in code); the data is erased within 30 days of it. Empty = an agency request still waiting for its code.
ALTER TABLE account_deletion_requests ADD COLUMN IF NOT EXISTS confirmed_at timestamptz;
UPDATE account_deletion_requests SET confirmed_at = created_at WHERE scope = 'account' AND confirmed_at IS NULL;
