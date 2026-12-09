-- 180: a price increase keeps the before/after price of every unit it moved ([{id, before, after}]), so "undo" works
-- after the hourly job applied a future-dated increase (before this only an increase applied at once could be undone).
ALTER TABLE price_increases ADD COLUMN IF NOT EXISTS prices jsonb;
