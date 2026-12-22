-- 202_owner_phone_requests.sql: a broker's change to an owner's phone goes to approval, like a rename.
ALTER TABLE owner_change_requests DROP CONSTRAINT IF EXISTS owner_change_requests_kind_check;
ALTER TABLE owner_change_requests ADD CONSTRAINT owner_change_requests_kind_check CHECK (kind IN ('rename', 'phone'));
ALTER TABLE unit_owner_events DROP CONSTRAINT IF EXISTS unit_owner_events_kind_check;
ALTER TABLE unit_owner_events ADD CONSTRAINT unit_owner_events_kind_check CHECK (kind IN ('created', 'edited', 'note', 'flag', 'unit_linked', 'unit_moved_in', 'unit_moved_out', 'rename_requested', 'rename_approved', 'rename_rejected', 'phone_requested', 'phone_rejected', 'contact'));
