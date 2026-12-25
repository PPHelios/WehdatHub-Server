-- lib/slowRequests.js saves slow pages with kind 'slow', which the check from 020 refused, so none were ever stored.
-- Counts of errors and reports name their kind, so these rows don't change them.
ALTER TABLE error_events DROP CONSTRAINT IF EXISTS error_events_kind_check;
ALTER TABLE error_events ADD CONSTRAINT error_events_kind_check CHECK (kind IN ('error', 'report', 'slow'));
