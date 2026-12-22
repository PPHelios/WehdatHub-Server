-- 202_phone_first_viewings_and_inbox.sql — Phone-first viewing outcomes and typed reminder occurrence targets on notifications.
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
