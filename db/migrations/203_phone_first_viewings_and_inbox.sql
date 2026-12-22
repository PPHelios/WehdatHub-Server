-- 203_phone_first_viewings_and_inbox.sql — Phone-first viewing outcomes and typed reminder occurrence targets on notifications.
-- Expands viewings.status to hold attended / no_show directly, and lets inbox reminders bind actions to one exact occurrence.

ALTER TABLE viewings DROP CONSTRAINT IF EXISTS viewings_status_check;
ALTER TABLE viewings ADD CONSTRAINT viewings_status_check
  CHECK (status = ANY (ARRAY['proposed'::text, 'confirmed'::text, 'reschedule'::text, 'cancelled'::text, 'attended'::text, 'no_show'::text]));

ALTER TABLE notifications
  ADD COLUMN IF NOT EXISTS target_viewing_id uuid REFERENCES viewings(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS target_at timestamptz,
  ADD COLUMN IF NOT EXISTS target_kind text;

ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_reason_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_reason_check
  CHECK (reason = ANY (ARRAY['chosen'::text, 'fallback'::text, 'no_credits'::text, 'window_closed'::text, 'quiet_hours'::text, 'merged'::text, 'no_push'::text, 'not_linked'::text, 'switched_off'::text, 'batched'::text, 'policy_off'::text, 'retry'::text, 'send_failed'::text, 'recovered'::text, 'obsolete'::text, 'dismissed'::text]));

-- Reminders already sent for a follow-up that is still open keep their Inbox buttons: bind them to that occurrence.
-- Only a reminder written after the latest follow_up_set is bound, so a replaced appointment stays unbound.
UPDATE notifications n
   SET target_kind = l.follow_up_kind_now, target_at = l.next_follow_up_at,
       target_viewing_id = (SELECT v.id FROM viewings v WHERE l.follow_up_kind_now = 'viewing' AND v.agency_id = l.agency_id AND v.lead_id = l.id
                              AND v.status IN ('proposed', 'confirmed', 'reschedule') AND v.starts_at = l.next_follow_up_at ORDER BY v.created_at DESC LIMIT 1),
       dedupe_key = CASE WHEN l.follow_up_kind_now = 'call' THEN 'fu:ev:' || ev.id || ':' || substr(n.dedupe_key, 4) ELSE n.dedupe_key END
  FROM (SELECT id, agency_id, assigned_broker_id, next_follow_up_at, coalesce(follow_up_kind, 'call') AS follow_up_kind_now
          FROM leads WHERE /*vis:all*/ follow_up_status = 'open') l,
       (SELECT DISTINCT ON (agency_id, lead_id) id, agency_id, lead_id, created_at FROM lead_events
         WHERE kind = 'follow_up_set' AND undone_at IS NULL AND coalesce(data->>'independent', 'false') <> 'true'
         ORDER BY agency_id, lead_id, id DESC) ev
 WHERE n.lead_id = l.id AND n.agency_id = l.agency_id AND n.broker_id = l.assigned_broker_id
   AND ev.lead_id = l.id AND ev.agency_id = l.agency_id AND n.created_at >= ev.created_at
   AND n.kind = 'follow_up' AND n.target_kind IS NULL AND n.dismissed_at IS NULL AND n.dedupe_key ~ '^fu:[0-9a-f]{20}$';
