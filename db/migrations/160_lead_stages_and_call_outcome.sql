-- 160_lead_stages_and_call_outcome.sql — Add reservation, future_opportunity, junk stages + last_call_outcome on leads.
ALTER TABLE public.leads DROP CONSTRAINT IF EXISTS leads_stage_check;
ALTER TABLE public.leads ADD CONSTRAINT leads_stage_check CHECK (
  stage = ANY (ARRAY[
    'new'::text,
    'contacted'::text,
    'interested'::text,
    'viewing'::text,
    'negotiation'::text,
    'reservation'::text,
    'won'::text,
    'lost'::text,
    'future_opportunity'::text,
    'junk'::text
  ])
);

ALTER TABLE public.leads ADD COLUMN IF NOT EXISTS last_call_outcome text;
ALTER TABLE public.leads DROP CONSTRAINT IF EXISTS leads_last_call_outcome_check;
ALTER TABLE public.leads ADD CONSTRAINT leads_last_call_outcome_check CHECK (
  last_call_outcome IS NULL OR last_call_outcome = ANY (ARRAY['answered'::text, 'no_answer'::text])
);
