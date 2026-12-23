-- 207: the review list. What a broker shares into WehdatHub (text and photos) waits here until they save it as a unit or a
-- lead, or remove it. Nothing here is searchable or visible to anyone but that broker. Photos stay in unit_photo_uploads.
CREATE TABLE IF NOT EXISTS review_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  broker_id uuid NOT NULL REFERENCES brokers(id) ON DELETE CASCADE,
  source text NOT NULL DEFAULT 'app' CHECK (source IN ('app', 'whatsapp')),
  body text NOT NULL DEFAULT '' CHECK (length(body) <= 8000),
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'saved', 'removed')),
  saved_as text CHECK (saved_as IN ('unit', 'lead')),
  saved_ref text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS review_items_waiting_idx ON review_items (broker_id, updated_at DESC) WHERE status = 'waiting';
CREATE INDEX IF NOT EXISTS review_items_agency_idx ON review_items (agency_id);
ALTER TABLE review_items ENABLE ROW LEVEL SECURITY;

-- One row per share, so a share sent twice (a lost answer) is added once.
CREATE TABLE IF NOT EXISTS review_shares (
  broker_id uuid NOT NULL REFERENCES brokers(id) ON DELETE CASCADE,
  share_key text NOT NULL CHECK (length(share_key) BETWEEN 8 AND 200),
  item_id uuid REFERENCES review_items(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (broker_id, share_key)
);
CREATE INDEX IF NOT EXISTS review_shares_item_idx ON review_shares (item_id);
ALTER TABLE review_shares ENABLE ROW LEVEL SECURITY;

-- A photo held by a waiting item is not cleaned up after 24 hours.
ALTER TABLE unit_photo_uploads ADD COLUMN IF NOT EXISTS review_item_id uuid REFERENCES review_items(id) ON DELETE SET NULL;
ALTER TABLE unit_photo_uploads ADD COLUMN IF NOT EXISTS review_position integer NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS unit_photo_uploads_review_idx ON unit_photo_uploads (review_item_id) WHERE review_item_id IS NOT NULL;
