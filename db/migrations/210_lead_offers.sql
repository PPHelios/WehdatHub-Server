-- 210: offers on a lead. Each offer or counter-offer is a row; a newer one on the same unit leaves the older one as "countered".
-- Removed with the lead or the agency. Amounts are what a person typed; nothing here moves the lead's stage.
CREATE TABLE IF NOT EXISTS lead_offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  lead_id uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  listing_id uuid REFERENCES listings(id) ON DELETE SET NULL,
  unit_code text,
  broker_id uuid REFERENCES brokers(id) ON DELETE SET NULL,
  offered_by text NOT NULL DEFAULT 'client' CHECK (offered_by IN ('client', 'owner')),
  amount numeric NOT NULL CHECK (amount > 0),
  deposit numeric CHECK (deposit > 0),
  currency text NOT NULL DEFAULT 'EGP',
  valid_until date,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'countered', 'accepted', 'declined')),
  reminded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS lead_offers_lead_idx ON lead_offers (agency_id, lead_id, created_at DESC);
CREATE INDEX IF NOT EXISTS lead_offers_due_idx ON lead_offers (valid_until) WHERE status = 'open' AND reminded_at IS NULL;
ALTER TABLE lead_offers ENABLE ROW LEVEL SECURITY;

ALTER TABLE lead_events DROP CONSTRAINT IF EXISTS lead_events_kind_check;
ALTER TABLE lead_events ADD CONSTRAINT lead_events_kind_check CHECK (kind IN ('created', 'inquiry', 'assigned', 'stage', 'note', 'contacted', 'follow_up_set', 'follow_up_done',
  'request_set', 'match_sent', 'share_opened', 'deal', 'exported', 'merged', 'undo', 'flag', 'flag_handled', 'offer'));
