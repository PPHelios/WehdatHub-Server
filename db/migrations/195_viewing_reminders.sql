-- db/migrations/195_viewing_reminders.sql — Independent reminder tracking on viewings so calls and viewings can coexist.
-- Resets viewing reminder steps when starts_at or lead_id changes on viewings, or when assigned_broker_id changes on leads.

ALTER TABLE viewings
  ADD COLUMN IF NOT EXISTS reminded_steps integer[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS reminded_at timestamptz;

CREATE INDEX IF NOT EXISTS viewings_reminder_due_idx
  ON viewings (agency_id, starts_at, id)
  WHERE status IN ('proposed', 'confirmed');

-- Backfill already-delivered steps from open lead viewing slots so existing reminders are not sent twice.
UPDATE viewings v
   SET reminded_steps = (
         SELECT coalesce(array_agg(DISTINCT s ORDER BY s), '{}')
           FROM unnest(v.reminded_steps || l.follow_up_reminded_steps) AS s
       ),
       reminded_at = GREATEST(v.reminded_at, l.follow_up_reminded_at)
  FROM leads l
 WHERE l.agency_id = v.agency_id
   AND l.id = v.lead_id
   AND l.follow_up_status = 'open'
   AND l.follow_up_kind = 'viewing'
   AND l.next_follow_up_at = v.starts_at
   AND cardinality(l.follow_up_reminded_steps) > 0
   AND v.status IN ('proposed', 'confirmed');

-- Reset viewing reminder steps when starts_at or lead changes.
CREATE OR REPLACE FUNCTION reset_viewing_reminders()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.starts_at IS DISTINCT FROM OLD.starts_at
     OR NEW.lead_id IS DISTINCT FROM OLD.lead_id THEN
    NEW.reminded_steps := '{}';
    NEW.reminded_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_viewings_reset_reminders ON viewings;
CREATE TRIGGER trg_viewings_reset_reminders
  BEFORE UPDATE OF starts_at, lead_id ON viewings
  FOR EACH ROW
  EXECUTE FUNCTION reset_viewing_reminders();

-- Reset viewing reminder steps when the lead's assigned broker changes.
CREATE OR REPLACE FUNCTION reset_lead_viewing_reminders()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.assigned_broker_id IS DISTINCT FROM OLD.assigned_broker_id THEN
    UPDATE viewings
       SET reminded_steps = '{}',
           reminded_at = NULL
     WHERE agency_id = NEW.agency_id
       AND lead_id = NEW.id
       AND status IN ('proposed', 'confirmed');
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_leads_reset_viewing_reminders ON leads;
CREATE TRIGGER trg_leads_reset_viewing_reminders
  AFTER UPDATE OF assigned_broker_id ON leads
  FOR EACH ROW
  WHEN (NEW.assigned_broker_id IS DISTINCT FROM OLD.assigned_broker_id)
  EXECUTE FUNCTION reset_lead_viewing_reminders();
