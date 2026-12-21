-- Expand lead_matches status values for broker actions (shortlist) and record dismiss reason.
ALTER TABLE lead_matches DROP CONSTRAINT IF EXISTS lead_matches_status_check;
ALTER TABLE lead_matches ADD CONSTRAINT lead_matches_status_check
  CHECK (status IN ('new', 'alerted', 'shortlisted', 'sent_to_client', 'dismissed'));

ALTER TABLE lead_matches
  ADD COLUMN IF NOT EXISTS dismiss_reason text,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
