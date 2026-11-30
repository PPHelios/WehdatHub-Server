-- Preserve the old grant as assignment permission and give the same agencies upload permission.
ALTER TABLE agencies ADD COLUMN data_entry_cold_call_upload boolean NOT NULL DEFAULT false;
UPDATE agencies SET data_entry_cold_call_upload = true WHERE data_entry_cold_call_manage;

-- Campaign names are reusable within an agency. A sheet can have one open run.
ALTER TABLE cold_call_sheets
  ADD CONSTRAINT cold_call_sheets_agency_id_key UNIQUE (agency_id, id);

CREATE TABLE cold_call_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  UNIQUE (agency_id, id)
);

CREATE UNIQUE INDEX cold_call_campaigns_agency_name_idx
  ON cold_call_campaigns (agency_id, lower(name));

CREATE TABLE cold_call_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  sheet_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  started_by uuid REFERENCES brokers(id) ON DELETE SET NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz CHECK (closed_at >= started_at),
  -- Rows still worth dialling when the run started (coverage denominator) and the figures frozen at close.
  eligible_rows integer,
  results_at_close jsonb,
  UNIQUE (agency_id, id),
  FOREIGN KEY (agency_id, sheet_id) REFERENCES cold_call_sheets(agency_id, id) ON DELETE CASCADE,
  FOREIGN KEY (agency_id, campaign_id) REFERENCES cold_call_campaigns(agency_id, id)
);

CREATE UNIQUE INDEX cold_call_runs_open_sheet_idx
  ON cold_call_runs (agency_id, sheet_id) WHERE closed_at IS NULL;

CREATE INDEX cold_call_runs_sheet_history_idx
  ON cold_call_runs (agency_id, sheet_id, started_at DESC, id DESC);

CREATE INDEX cold_call_runs_campaign_history_idx
  ON cold_call_runs (agency_id, campaign_id, started_at DESC, id DESC);

ALTER TABLE cold_call_rows
  ADD CONSTRAINT cold_call_rows_agency_id_key UNIQUE (agency_id, id);

CREATE TABLE cold_call_run_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  run_id uuid NOT NULL,
  row_id uuid NOT NULL,
  broker_id uuid REFERENCES brokers(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('unworked', 'no_answer', 'call_back', 'not_interested', 'wrong_number', 'lead_created', 'lead_linked', 'owner_created', 'owner_linked', 'unit_created', 'do_not_contact')),
  occurred_at timestamptz NOT NULL,
  phone_slot smallint CHECK (phone_slot IN (1, 2)),
  FOREIGN KEY (agency_id, run_id) REFERENCES cold_call_runs(agency_id, id) ON DELETE CASCADE,
  FOREIGN KEY (agency_id, row_id) REFERENCES cold_call_rows(agency_id, id) ON DELETE CASCADE
);

CREATE INDEX cold_call_run_events_history_idx
  ON cold_call_run_events (agency_id, run_id, occurred_at DESC, id DESC);

-- Calling state on the row. Legacy no-answer rows start at one miss so retries stay explicit.
ALTER TABLE cold_call_rows
  ADD COLUMN no_answer_count smallint NOT NULL DEFAULT 0,
  ADD COLUMN phone1_wrong boolean NOT NULL DEFAULT false,
  ADD COLUMN phone2_wrong boolean NOT NULL DEFAULT false,
  ADD COLUMN callback_run_id uuid,
  ADD COLUMN wrong_undo jsonb,
  -- Property details read from the import (type, area, bedrooms, price, currency); never names, phones or notes.
  ADD COLUMN unit_fields jsonb,
  ADD CONSTRAINT cold_call_rows_callback_run_fkey FOREIGN KEY (agency_id, callback_run_id)
    REFERENCES cold_call_runs(agency_id, id) ON DELETE SET NULL (callback_run_id);
UPDATE cold_call_rows SET no_answer_count = 1 WHERE status = 'no_answer';
-- A legacy wrong-number mark meant the whole row: no number on it stays callable.
UPDATE cold_call_rows SET phone1_wrong = true, phone2_wrong = (phone2_e164 IS NOT NULL) WHERE status = 'wrong_number';
-- wrong_undo holds the one-step undo for the last wrong-number or do-not-contact mark.

ALTER TABLE cold_call_rows DROP CONSTRAINT cold_call_rows_status_check;
ALTER TABLE cold_call_rows ADD CONSTRAINT cold_call_rows_status_check CHECK (status IN (
  'unworked', 'no_answer', 'call_back', 'not_interested', 'wrong_number',
  'existing_lead', 'converted', 'need_unit', 'unit_collected', 'do_not_contact', 'removed'
));
-- An approved removal detaches the number; a row left with none keeps its history as 'removed'.
ALTER TABLE cold_call_rows ALTER COLUMN phone_e164 DROP NOT NULL;

CREATE INDEX cold_call_rows_phone2_idx ON cold_call_rows (agency_id, phone2_e164) WHERE phone2_e164 IS NOT NULL;

-- Numbers that asked not to be called. Applies across sheets and future imports.
CREATE TABLE cold_call_do_not_contact (
  agency_id uuid NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  phone_e164 text NOT NULL,
  created_by uuid REFERENCES brokers(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (agency_id, phone_e164)
);

-- A caller asks an owner or manager to take a number off one sheet. The number itself is never stored here.
CREATE TABLE cold_call_removal_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  sheet_id uuid NOT NULL,
  row_id uuid NOT NULL,
  run_id uuid,
  slot smallint NOT NULL CHECK (slot IN (1, 2)),
  phone_hash text NOT NULL,
  reason text CHECK (char_length(reason) <= 200),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  requested_by uuid REFERENCES brokers(id) ON DELETE SET NULL,
  decided_by uuid REFERENCES brokers(id) ON DELETE SET NULL,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (agency_id, sheet_id) REFERENCES cold_call_sheets(agency_id, id) ON DELETE CASCADE,
  FOREIGN KEY (agency_id, row_id) REFERENCES cold_call_rows(agency_id, id) ON DELETE CASCADE,
  FOREIGN KEY (agency_id, run_id) REFERENCES cold_call_runs(agency_id, id) ON DELETE SET NULL (run_id)
);
-- One open request per sheet and number.
CREATE UNIQUE INDEX cold_call_removal_requests_open_uidx ON cold_call_removal_requests (agency_id, sheet_id, phone_hash) WHERE status = 'pending';
CREATE INDEX cold_call_removal_requests_sheet_idx ON cold_call_removal_requests (agency_id, sheet_id, created_at DESC);
CREATE INDEX cold_call_removal_requests_row_idx ON cold_call_removal_requests (agency_id, row_id) WHERE status = 'pending';

ALTER TABLE cold_call_removal_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE cold_call_run_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE cold_call_do_not_contact ENABLE ROW LEVEL SECURITY;
ALTER TABLE cold_call_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE cold_call_runs ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON cold_call_campaigns, cold_call_runs, cold_call_run_events, cold_call_do_not_contact, cold_call_removal_requests FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON cold_call_campaigns, cold_call_runs, cold_call_run_events, cold_call_do_not_contact, cold_call_removal_requests FROM authenticated;
  END IF;
END $$;
