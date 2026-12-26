-- Mobile biometric sign-in keys: random tokens stored only as SHA-256 hashes (one per enrolled phone, max 5 per broker).
-- Server-side only: RLS enabled with no anon/authenticated grants.
CREATE TABLE IF NOT EXISTS mobile_biometric_keys (
  id BIGSERIAL PRIMARY KEY,
  broker_id UUID NOT NULL REFERENCES brokers(id) ON DELETE CASCADE,
  agency_id UUID NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  device_label TEXT CHECK (device_label IS NULL OR length(device_label) <= 120),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS mobile_biometric_keys_active_broker_idx
  ON mobile_biometric_keys (broker_id)
  WHERE revoked_at IS NULL;

ALTER TABLE mobile_biometric_keys ENABLE ROW LEVEL SECURITY;
