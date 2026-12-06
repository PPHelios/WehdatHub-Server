-- 163_helper_actions.sql — Durable reserve/capture credit ledger, short-lived response replay, and confirmation state for Shared Search Helper (plus agency-pool reservations for concurrent paid paths).
CREATE TABLE IF NOT EXISTS public.helper_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES public.agencies(id) ON DELETE CASCADE,
  broker_id uuid REFERENCES public.brokers(id) ON DELETE CASCADE,
  action_id text NOT NULL,
  kind text NOT NULL DEFAULT 'helper' CHECK (kind IN ('helper', 'legacy_ai', 'lead_update', 'price_read')),
  request_hash text NOT NULL,
  channel text NOT NULL DEFAULT 'text' CHECK (channel IN ('text', 'voice')),
  credits_amount integer NOT NULL CHECK (credits_amount >= 0),
  billing_status text NOT NULL CHECK (billing_status IN ('reserved', 'captured', 'released')),
  confirm_status text NOT NULL DEFAULT 'none' CHECK (confirm_status IN ('none', 'awaiting_confirm', 'confirming', 'confirmed', 'cancelled', 'stale_rejected', 'failed')),
  response_json jsonb,
  preview_json jsonb,
  confirm_payload jsonb,
  correlation_id text,
  expires_at timestamptz NOT NULL,
  replay_expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT NOW(),
  captured_at timestamptz,
  UNIQUE (agency_id, action_id)
);

CREATE INDEX IF NOT EXISTS helper_actions_agency_billing_idx
  ON public.helper_actions (agency_id, billing_status, created_at);

CREATE INDEX IF NOT EXISTS helper_actions_broker_billing_idx
  ON public.helper_actions (agency_id, broker_id, billing_status, created_at);

CREATE INDEX IF NOT EXISTS helper_actions_expires_idx
  ON public.helper_actions (billing_status, expires_at)
  WHERE billing_status = 'reserved';

ALTER TABLE public.helper_actions ENABLE ROW LEVEL SECURITY;
