-- 229_notification_already_read.sql — A held or queued alert read in the inbox before its send time is not pushed.
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_reason_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_reason_check
  CHECK (reason = ANY (ARRAY['chosen'::text, 'fallback'::text, 'no_credits'::text, 'window_closed'::text, 'quiet_hours'::text, 'merged'::text, 'no_push'::text, 'not_linked'::text, 'switched_off'::text, 'batched'::text, 'policy_off'::text, 'retry'::text, 'send_failed'::text, 'recovered'::text, 'obsolete'::text, 'dismissed'::text, 'already_read'::text]));
