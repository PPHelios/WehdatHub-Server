-- 191: a lease remembers its rent deal (so a cancelled one shows), can carry the tenant's number on its own, keeps its earlier terms when a unit is rented again, and takes follow-up notes.
ALTER TABLE leases ADD COLUMN IF NOT EXISTS deal_id uuid REFERENCES deals(id) ON DELETE SET NULL;
ALTER TABLE leases ADD COLUMN IF NOT EXISTS tenant_phone text CHECK (tenant_phone IS NULL OR tenant_phone ~ '^\+[1-9][0-9]{7,14}$');

CREATE TABLE IF NOT EXISTS lease_history (
  id bigserial PRIMARY KEY,
  agency_id uuid NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  listing_id uuid NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  data jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_lease_history_listing ON lease_history (agency_id, listing_id);
ALTER TABLE lease_history ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS lease_notes (
  id bigserial PRIMARY KEY,
  agency_id uuid NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  listing_id uuid NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  broker_id uuid REFERENCES brokers(id) ON DELETE SET NULL,
  note text NOT NULL CHECK (length(note) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_lease_notes_listing ON lease_notes (agency_id, listing_id, created_at DESC);
ALTER TABLE lease_notes ENABLE ROW LEVEL SECURITY;
