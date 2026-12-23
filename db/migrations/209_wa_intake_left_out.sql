-- 209: a unit past the 20 of one forward is not kept (services/waIntake.js). The row stays, without its text, so photos that follow it are
-- not attached to the unit before it.
ALTER TABLE wa_intake ADD COLUMN IF NOT EXISTS left_out boolean NOT NULL DEFAULT false;
