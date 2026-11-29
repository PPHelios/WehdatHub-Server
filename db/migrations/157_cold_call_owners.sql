-- 157: Cold Calling Owners, Create Unit & Quick-Click Statuses.
-- Adds sheet_kind to cold_call_sheets, owner/listing conversion columns & need_unit/unit_collected statuses
-- to cold_call_rows, and source/cold_call_row_id attribution to unit_owners.
-- Roll back:
--   DROP INDEX IF EXISTS unit_owners_cold_call_row_idx;
--   ALTER TABLE unit_owners DROP COLUMN IF EXISTS cold_call_row_id, DROP COLUMN IF EXISTS source;
--   DROP INDEX IF EXISTS cold_call_rows_owner_idx;
--   ALTER TABLE cold_call_rows DROP CONSTRAINT IF EXISTS cold_call_rows_status_check;
--   ALTER TABLE cold_call_rows ADD CONSTRAINT cold_call_rows_status_check CHECK (status IN ('unworked', 'no_answer', 'call_back', 'not_interested', 'wrong_number', 'existing_lead', 'converted'));
--   ALTER TABLE cold_call_rows DROP COLUMN IF EXISTS collected_listing_id, DROP COLUMN IF EXISTS converted_owner_id;
--   ALTER TABLE cold_call_sheets DROP COLUMN IF EXISTS sheet_kind;

ALTER TABLE cold_call_sheets
  ADD COLUMN IF NOT EXISTS sheet_kind text NOT NULL DEFAULT 'leads'
  CHECK (sheet_kind IN ('leads', 'owners', 'mixed'));

ALTER TABLE cold_call_rows
  ADD COLUMN IF NOT EXISTS converted_owner_id uuid REFERENCES unit_owners(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS collected_listing_id uuid REFERENCES listings(id) ON DELETE SET NULL;

ALTER TABLE cold_call_rows DROP CONSTRAINT IF EXISTS cold_call_rows_status_check;
ALTER TABLE cold_call_rows
  ADD CONSTRAINT cold_call_rows_status_check
  CHECK (status IN (
    'unworked',
    'no_answer',
    'call_back',
    'not_interested',
    'wrong_number',
    'existing_lead',
    'converted',
    'need_unit',
    'unit_collected'
  ));

CREATE INDEX IF NOT EXISTS cold_call_rows_owner_idx
  ON cold_call_rows (agency_id, converted_owner_id)
  WHERE converted_owner_id IS NOT NULL;

ALTER TABLE unit_owners
  ADD COLUMN IF NOT EXISTS source text,
  ADD COLUMN IF NOT EXISTS cold_call_row_id uuid REFERENCES cold_call_rows(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS unit_owners_cold_call_row_idx
  ON unit_owners (agency_id, cold_call_row_id)
  WHERE cold_call_row_id IS NOT NULL;
