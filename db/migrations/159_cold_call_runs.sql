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
  kind text NOT NULL CHECK (kind IN ('unworked', 'no_answer', 'call_back', 'not_interested', 'wrong_number', 'lead_created', 'lead_linked', 'owner_created', 'owner_linked', 'unit_created')),
  occurred_at timestamptz NOT NULL,
  phone_slot smallint CHECK (phone_slot IN (1, 2)),
  FOREIGN KEY (agency_id, run_id) REFERENCES cold_call_runs(agency_id, id) ON DELETE CASCADE,
  FOREIGN KEY (agency_id, row_id) REFERENCES cold_call_rows(agency_id, id) ON DELETE CASCADE
);

CREATE INDEX cold_call_run_events_history_idx
  ON cold_call_run_events (agency_id, run_id, occurred_at DESC, id DESC);

ALTER TABLE cold_call_run_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE cold_call_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE cold_call_runs ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON cold_call_campaigns, cold_call_runs, cold_call_run_events FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON cold_call_campaigns, cold_call_runs, cold_call_run_events FROM authenticated;
  END IF;
END $$;
