-- 192_wa_verify_poll.sql — Zero-outbound WhatsApp verification polling for signup and returning login.
-- Allows the app to poll with a separate secret handle (poll_token_hash) so WhatsApp never sends an outbound reply.

ALTER TABLE trial_signups
  ADD COLUMN IF NOT EXISTS poll_token_hash text UNIQUE,
  ADD COLUMN IF NOT EXISTS verified_broker_id uuid REFERENCES brokers(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS wa_login_requests (
  id bigserial PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  poll_token_hash text UNIQUE,
  phone_normalized text NOT NULL CHECK (length(phone_normalized) <= 20),
  verified_broker_id uuid REFERENCES brokers(id) ON DELETE SET NULL,
  attempts smallint NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS wa_login_requests_phone_idx ON wa_login_requests (phone_normalized) WHERE used_at IS NULL;

ALTER TABLE wa_login_requests ENABLE ROW LEVEL SECURITY;
