-- 231_team_lead_requests_and_call_cancel.sql — Help requests may go to the asking broker's team lead, and a follow-up
-- call can be cancelled (its own line in the lead's history).
ALTER TABLE lead_requests DROP CONSTRAINT IF EXISTS lead_requests_to_role_check;
ALTER TABLE lead_requests ADD CONSTRAINT lead_requests_to_role_check CHECK (to_role IN ('manager', 'owner', 'team_lead'));
ALTER TABLE lead_events DROP CONSTRAINT IF EXISTS lead_events_kind_check;
ALTER TABLE lead_events ADD CONSTRAINT lead_events_kind_check CHECK (kind IN ('created', 'inquiry', 'assigned', 'stage', 'note', 'contacted', 'follow_up_set', 'follow_up_done',
  'follow_up_cancelled', 'request_set', 'match_sent', 'share_opened', 'deal', 'exported', 'merged', 'undo', 'flag', 'flag_handled', 'offer'));
