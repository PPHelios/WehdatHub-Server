-- 226_usage_active_and_log_indexes.sql — One duplicate index on operation_logs goes (op_logs_agency_day has the same
-- columns as idx_op_logs_agency_date), reads by date get their own, and the once-a-day "active" row and the first use of
-- each main action (lib/usageLog.js) are found by broker.
DROP INDEX IF EXISTS op_logs_agency_day;
CREATE INDEX IF NOT EXISTS idx_operation_logs_created ON operation_logs (created_at);
CREATE INDEX IF NOT EXISTS usage_events_broker_event ON usage_events (broker_id, event, created_at);
