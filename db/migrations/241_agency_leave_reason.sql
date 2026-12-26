-- Why an agency stopped paying, noted by the platform owner.
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS leave_reason text;
