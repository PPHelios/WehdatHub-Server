-- 161_leads_stage_created_indexes.sql — Lead lists and Home counts filter by agency + stage and agency + created date.
CREATE INDEX IF NOT EXISTS idx_leads_agency_stage ON public.leads (agency_id, stage);
CREATE INDEX IF NOT EXISTS idx_leads_agency_created ON public.leads (agency_id, created_at);
