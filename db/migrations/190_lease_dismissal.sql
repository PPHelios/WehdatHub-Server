-- 190: dismissal notes and a distinct handled kind.
ALTER TABLE leases DROP CONSTRAINT IF EXISTS leases_done_kind_check;
ALTER TABLE leases ADD CONSTRAINT leases_done_kind_check CHECK (done_kind IN ('renewed', 'leaving', 'relist', 'dismissed'));
ALTER TABLE leases ADD COLUMN IF NOT EXISTS done_note text CHECK (done_note IS NULL OR length(done_note) <= 500);
