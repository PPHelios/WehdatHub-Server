-- 204: client shortlists. A comparison link now holds up to 5 units, can belong to a lead, and the client can answer
-- each unit (like, not for me with a reason, ask for a showing).
ALTER TABLE compare_links DROP CONSTRAINT IF EXISTS compare_links_listing_ids_check;
ALTER TABLE compare_links ADD CONSTRAINT compare_links_listing_ids_check CHECK (cardinality(listing_ids) BETWEEN 2 AND 5);
ALTER TABLE compare_links ADD COLUMN IF NOT EXISTS lead_id uuid REFERENCES leads(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS shortlist_answers (
  token_hash text NOT NULL REFERENCES compare_links(token_hash) ON DELETE CASCADE,
  agency_id uuid NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  listing_id uuid NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  answer text NOT NULL CHECK (answer IN ('like', 'no', 'viewing')),
  reason text CHECK (reason IN ('price', 'installment', 'location', 'size', 'delivery', 'other')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (token_hash, listing_id)
);
ALTER TABLE shortlist_answers ENABLE ROW LEVEL SECURITY;
