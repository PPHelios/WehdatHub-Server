-- 155: Cold Calling module (docs/superpowers/specs/2026-11-29-cold-calling-design.md).
-- Dedicated cold_call_sheets and cold_call_rows tables keep unworked prospect lists isolated from CRM leads
-- and preserve data_entry exclusion from CRM Leads. Owner-only switch data_entry_cold_call_manage on agencies.
-- Server-side only (RLS on, no policies, no anon/authenticated grants).
-- Roll back: DROP TABLE IF EXISTS cold_call_rows; DROP TABLE IF EXISTS cold_call_sheets; ALTER TABLE agencies DROP COLUMN IF EXISTS data_entry_cold_call_manage;

ALTER TABLE agencies ADD COLUMN IF NOT EXISTS data_entry_cold_call_manage BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS cold_call_sheets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  title text NOT NULL,
  source_label text NOT NULL DEFAULT 'Cold Call',
  created_by_broker_id uuid REFERENCES brokers(id) ON DELETE SET NULL,
  default_assignee_id uuid REFERENCES brokers(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  total_rows integer NOT NULL DEFAULT 0,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cold_call_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  sheet_id uuid NOT NULL REFERENCES cold_call_sheets(id) ON DELETE CASCADE,
  row_num integer NOT NULL,
  name text,
  phone_e164 text NOT NULL,
  phone2_e164 text,
  area_or_compound text,
  notes text,
  assigned_broker_id uuid REFERENCES brokers(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'unworked' CHECK (status IN ('unworked', 'no_answer', 'call_back', 'not_interested', 'wrong_number', 'existing_lead', 'converted')),
  callback_at timestamptz,
  callback_reminded_at timestamptz,
  last_called_at timestamptz,
  last_called_by uuid REFERENCES brokers(id) ON DELETE SET NULL,
  converted_lead_id uuid REFERENCES leads(id) ON DELETE SET NULL,
  converted_at timestamptz,
  converted_by uuid REFERENCES brokers(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS cold_call_sheets_agency_idx ON cold_call_sheets (agency_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS cold_call_rows_sheet_idx ON cold_call_rows (agency_id, sheet_id, status, row_num);
CREATE INDEX IF NOT EXISTS cold_call_rows_assignee_idx ON cold_call_rows (agency_id, assigned_broker_id, status);
CREATE INDEX IF NOT EXISTS cold_call_rows_phone_idx ON cold_call_rows (agency_id, phone_e164);
CREATE INDEX IF NOT EXISTS cold_call_rows_callback_idx ON cold_call_rows (agency_id, status, callback_at) WHERE status = 'call_back' AND callback_at IS NOT NULL;

ALTER TABLE cold_call_sheets ENABLE ROW LEVEL SECURITY;
ALTER TABLE cold_call_rows ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON cold_call_sheets, cold_call_rows FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON cold_call_sheets, cold_call_rows FROM authenticated;
  END IF;
END $$;
