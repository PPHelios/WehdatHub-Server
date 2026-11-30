-- 156: Allow 'cold_calls' in web_imports.kind so Cold Call sheet previews reuse web_imports safely.
-- Roll back: ALTER TABLE web_imports DROP CONSTRAINT IF EXISTS web_imports_kind_check; ALTER TABLE web_imports ADD CONSTRAINT web_imports_kind_check CHECK (kind IN ('excel', 'group', 'leads'));
ALTER TABLE web_imports DROP CONSTRAINT IF EXISTS web_imports_kind_check;
ALTER TABLE web_imports ADD CONSTRAINT web_imports_kind_check CHECK (kind IN ('excel', 'group', 'leads', 'cold_calls'));
