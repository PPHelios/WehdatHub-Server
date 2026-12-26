-- 240: composite and partial indexes for payment_offers listings and operation_logs AI cost scans.
CREATE INDEX IF NOT EXISTS payment_offers_agency_created_idx ON payment_offers (agency_id, created_at DESC, id);
CREATE INDEX IF NOT EXISTS payment_offers_agency_project_idx ON payment_offers (agency_id, project_id) WHERE project_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS operation_logs_model_created_idx ON operation_logs (created_at) INCLUDE (agency_id, estimated_cost_usd) WHERE model_used IS NOT NULL;
CREATE INDEX IF NOT EXISTS operation_logs_agency_model_success_idx ON operation_logs (agency_id, created_at) WHERE status = 'success' AND model_used IS NOT NULL;
