-- 242_store_subscriptions.sql — App Store / Google Play subscriptions synced via RevenueCat.
ALTER TABLE public.agencies
  ADD COLUMN IF NOT EXISTS web_paid_until timestamptz,
  ADD COLUMN IF NOT EXISTS store_provider text,
  ADD COLUMN IF NOT EXISTS store_product_id text,
  ADD COLUMN IF NOT EXISTS store_original_tx_id text,
  ADD COLUMN IF NOT EXISTS store_status text,
  ADD COLUMN IF NOT EXISTS store_auto_renew boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS store_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS store_billing_issue_at timestamptz,
  ADD COLUMN IF NOT EXISTS store_management_url text,
  ADD COLUMN IF NOT EXISTS store_sandbox boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS store_synced_at timestamptz;

-- Backfill web_paid_until from existing non-store paid_until values.
UPDATE public.agencies SET web_paid_until = paid_until WHERE paid_until IS NOT NULL AND store_provider IS NULL AND web_paid_until IS NULL;

ALTER TABLE public.agencies
  DROP CONSTRAINT IF EXISTS agencies_store_provider_check,
  ADD CONSTRAINT agencies_store_provider_check
    CHECK (store_provider IS NULL OR store_provider IN ('app_store', 'play_store'));

ALTER TABLE public.agencies
  DROP CONSTRAINT IF EXISTS agencies_store_status_check,
  ADD CONSTRAINT agencies_store_status_check
    CHECK (store_status IS NULL OR store_status IN ('active', 'grace', 'cancelled', 'paused', 'billing_issue', 'expired', 'refunded'));

CREATE INDEX IF NOT EXISTS agencies_store_original_tx_idx
  ON public.agencies (store_original_tx_id)
  WHERE store_original_tx_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS agencies_store_reconcile_idx
  ON public.agencies (store_expires_at)
  WHERE store_provider IS NOT NULL AND store_status IN ('active', 'grace', 'cancelled', 'billing_issue', 'paused');

-- Durable idempotency ledger for RevenueCat webhooks (no PII: no phones, names, emails, or subscriber_attributes).
CREATE TABLE IF NOT EXISTS public.store_webhook_events (
  event_id text PRIMARY KEY,
  event_type text NOT NULL,
  environment text NOT NULL,
  store text,
  agency_id uuid REFERENCES public.agencies(id) ON DELETE SET NULL,
  app_user_id text,
  product_id text,
  transaction_id text,
  original_transaction_id text,
  event_timestamp_ms bigint,
  outcome text NOT NULL CHECK (outcome IN ('processing', 'processed', 'ignored', 'failed')),
  detail jsonb,
  error_text text,
  attempts integer NOT NULL DEFAULT 1,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz
);

CREATE INDEX IF NOT EXISTS store_webhook_events_agency_idx
  ON public.store_webhook_events (agency_id, received_at DESC)
  WHERE agency_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS store_webhook_events_orig_tx_idx
  ON public.store_webhook_events (original_transaction_id)
  WHERE original_transaction_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS store_webhook_events_failed_idx
  ON public.store_webhook_events (received_at DESC)
  WHERE outcome = 'failed';

ALTER TABLE public.store_webhook_events ENABLE ROW LEVEL SECURITY;
-- No anon/authenticated grants: server connects as service/postgres role only.
