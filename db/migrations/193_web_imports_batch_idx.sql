-- 193_web_imports_batch_idx.sql — Partial index for looking up sibling parts of a split Excel upload by batch id.
CREATE INDEX IF NOT EXISTS web_imports_batch_id_idx
  ON web_imports (agency_id, broker_id, (payload->'batch'->>'id'))
  WHERE kind = 'excel' AND payload->'batch'->>'id' IS NOT NULL;
