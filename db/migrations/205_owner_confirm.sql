-- 205: "Ask the owner". One private link per question to a unit's owner: they answer whether it is still available;
-- anything that changes the unit waits for someone in the agency to approve it.

CREATE TABLE IF NOT EXISTS owner_confirm_links (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  agency_id uuid NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  listing_id uuid NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  created_by uuid REFERENCES brokers(id) ON DELETE SET NULL,
  show_price boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  answer text CHECK (answer IN ('available', 'price', 'sold', 'rented', 'paused')),
  new_price bigint,
  answered_at timestamptz,
  unit_version integer,
  decision text CHECK (decision IN ('approved', 'refused')),
  decided_by uuid REFERENCES brokers(id) ON DELETE SET NULL,
  decided_at timestamptz
);
CREATE INDEX IF NOT EXISTS owner_confirm_links_unit ON owner_confirm_links (agency_id, listing_id, created_at DESC);
ALTER TABLE owner_confirm_links ENABLE ROW LEVEL SECURITY;
