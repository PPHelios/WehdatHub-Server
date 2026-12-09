ALTER TABLE listings ADD COLUMN status_before_delete text CHECK (status_before_delete IN ('draft', 'active', 'sold', 'archived'));
