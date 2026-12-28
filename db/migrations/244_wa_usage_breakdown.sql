-- Per-type monthly WhatsApp message counters for the owner dashboard.
ALTER TABLE wa_usage
  ADD COLUMN IF NOT EXISTS login_codes INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS signup_codes INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS welcome_msgs INTEGER NOT NULL DEFAULT 0;
