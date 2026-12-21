-- 194_call_outcomes.sql — Expand leads.last_call_outcome to capture busy, interested, not_interested, wrong_number, and call_later.
ALTER TABLE public.leads DROP CONSTRAINT IF EXISTS leads_last_call_outcome_check;
ALTER TABLE public.leads ADD CONSTRAINT leads_last_call_outcome_check CHECK (
  last_call_outcome IS NULL OR last_call_outcome = ANY (
    ARRAY['answered'::text, 'no_answer'::text, 'busy'::text, 'interested'::text, 'not_interested'::text, 'wrong_number'::text, 'call_later'::text]
  )
);
