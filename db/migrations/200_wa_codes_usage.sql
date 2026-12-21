-- 200_wa_codes_usage.sql — WhatsApp sign-in/sign-up with a typed code, and the monthly WhatsApp message counter.
ALTER TABLE wa_login_requests
  ADD COLUMN IF NOT EXISTS code_hash text,
  ADD COLUMN IF NOT EXISTS code_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS code_attempts smallint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS fail_reason text;

ALTER TABLE trial_signups
  ADD COLUMN IF NOT EXISTS code_hash text,
  ADD COLUMN IF NOT EXISTS code_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS code_attempts smallint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS fail_reason text;

CREATE TABLE IF NOT EXISTS wa_usage (
  month date PRIMARY KEY,
  total int NOT NULL DEFAULT 0,
  auth int NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT NOW()
);
ALTER TABLE wa_usage ENABLE ROW LEVEL SECURITY;

-- This month so far, from the send log. The log can miss messages: compare with Meta before switching on.
INSERT INTO wa_usage (month, total, auth)
SELECT date_trunc('month', NOW() AT TIME ZONE 'Africa/Cairo')::date, COUNT(*)::int, 0
  FROM operation_logs
 WHERE operation_type = 'wa_outbound' AND status = 'success'
   AND created_at >= date_trunc('month', NOW() AT TIME ZONE 'Africa/Cairo') AT TIME ZONE 'Africa/Cairo'
ON CONFLICT (month) DO NOTHING;

-- No request from the old flow (where the status check signed in) survives.
UPDATE wa_login_requests SET poll_token_hash = NULL WHERE poll_token_hash IS NOT NULL;
UPDATE trial_signups SET poll_token_hash = NULL WHERE poll_token_hash IS NOT NULL;
