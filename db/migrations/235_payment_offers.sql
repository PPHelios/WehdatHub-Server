-- 235: payment offers ("عرض سداد"). A broker's dated payment plan for a unit or a project, frozen as client-safe facts
-- (snapshot), sent to a client as a link (services/paymentOffers.js). Not lead_offers, which holds the client's own price
-- offers. Removed with the agency; a deleted lead, unit, project or broker leaves the offer without that tie.
CREATE TABLE IF NOT EXISTS payment_offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  broker_id uuid REFERENCES brokers(id) ON DELETE SET NULL,
  lead_id uuid REFERENCES leads(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('unit', 'project')),
  listing_id uuid REFERENCES listings(id) ON DELETE SET NULL,
  project_id uuid REFERENCES projects(id) ON DELETE SET NULL,
  lang text NOT NULL DEFAULT 'ar' CHECK (lang IN ('ar', 'en')),
  client_name text,
  recipient_phone text,
  snapshot jsonb NOT NULL,
  status text NOT NULL DEFAULT 'ready' CHECK (status IN ('needs_approval', 'ready', 'declined', 'revoked')),
  reasons text[] NOT NULL DEFAULT '{}',
  decided_by uuid REFERENCES brokers(id) ON DELETE SET NULL,
  decided_at timestamptz,
  decline_note text,
  valid_until date NOT NULL,
  token_hash text UNIQUE,
  sent_at timestamptz,
  open_count integer NOT NULL DEFAULT 0,
  first_opened_at timestamptz,
  last_opened_at timestamptz,
  last_alert_at timestamptz,
  last_visitor text,
  pdf_count integer NOT NULL DEFAULT 0,
  showing_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payment_offers_lead_idx ON payment_offers (agency_id, lead_id);
CREATE INDEX IF NOT EXISTS payment_offers_status_idx ON payment_offers (agency_id, status);
CREATE INDEX IF NOT EXISTS payment_offers_broker_idx ON payment_offers (agency_id, broker_id, created_at DESC);
ALTER TABLE payment_offers ENABLE ROW LEVEL SECURITY;

ALTER TABLE lead_events DROP CONSTRAINT IF EXISTS lead_events_kind_check;
ALTER TABLE lead_events ADD CONSTRAINT lead_events_kind_check CHECK (kind IN ('created', 'inquiry', 'assigned', 'stage', 'note', 'contacted', 'follow_up_set', 'follow_up_done',
  'follow_up_cancelled', 'request_set', 'match_sent', 'share_opened', 'deal', 'exported', 'merged', 'undo', 'flag', 'flag_handled', 'offer', 'payment_offer'));
