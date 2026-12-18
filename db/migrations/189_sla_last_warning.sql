-- 189: the last warning before a new lead moves to a colleague (services/leadRules.js warnLastSla). One per holder and deadline,
-- cleared like the midway warning when the deadline or the holder changes.
ALTER TABLE leads ADD COLUMN IF NOT EXISTS sla_last_warning_sent_at timestamptz;

CREATE OR REPLACE FUNCTION public.leads_reset_reminder_steps()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.next_follow_up_at IS DISTINCT FROM OLD.next_follow_up_at
     OR NEW.follow_up_status IS DISTINCT FROM OLD.follow_up_status
     OR NEW.follow_up_kind IS DISTINCT FROM OLD.follow_up_kind
     OR NEW.assigned_broker_id IS DISTINCT FROM OLD.assigned_broker_id THEN
    NEW.follow_up_reminded_steps := '{}';
    NEW.post_viewing_nudged_at := NULL;
  END IF;
  IF NEW.response_due_at IS DISTINCT FROM OLD.response_due_at
     OR NEW.assigned_broker_id IS DISTINCT FROM OLD.assigned_broker_id THEN
    NEW.sla_warning_sent_at := NULL;
    NEW.sla_last_warning_sent_at := NULL;
  END IF;
  RETURN NEW;
END;
$function$;
