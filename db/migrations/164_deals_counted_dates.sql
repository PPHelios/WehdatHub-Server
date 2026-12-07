-- 164_deals_counted_dates.sql — signed_at / collected_at: the dates a deal counts on (see lib/dealCounted.js).
-- No backfill: a deal counts only once these are set by a status move.

ALTER TABLE public.deals
  ADD COLUMN IF NOT EXISTS signed_at timestamptz,
  ADD COLUMN IF NOT EXISTS collected_at timestamptz;
