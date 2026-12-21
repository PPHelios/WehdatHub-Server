-- Pending broker reports (price change / sold / unavailable) for resale & rental units.
-- Grouped by (agency_id, listing_id, kind) while open so duplicate reports never spam data entry.
CREATE TABLE IF NOT EXISTS unit_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  listing_id uuid NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  reported_by uuid NOT NULL REFERENCES brokers(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('price_change', 'sold', 'unavailable')),
  suggested_price numeric(14,0),
  suggested_currency text CHECK (suggested_currency IS NULL OR suggested_currency IN ('EGP', 'USD', 'EUR')),
  note text,
  report_count integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')),
  resolved_by uuid REFERENCES brokers(id) ON DELETE SET NULL,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS unit_reports_open_uniq
  ON unit_reports (agency_id, listing_id, kind)
  WHERE status = 'open';

CREATE INDEX IF NOT EXISTS unit_reports_agency_status_idx
  ON unit_reports (agency_id, status, updated_at DESC);

ALTER TABLE unit_reports ENABLE ROW LEVEL SECURITY;
