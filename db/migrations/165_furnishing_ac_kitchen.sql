-- 165: AC and kitchen are furnishing values, not feature keys (owner, POC: no backward compatibility).
-- Furnishing: kitchen_and_ac -> ac_kitchen, ac_only -> ac, kitchen_only -> kitchen. The old feature keys ac_installed and
-- kitchen_installed move into furnishing (only when it is empty or unfurnished) and are removed from every stored list.
ALTER TABLE listings DROP CONSTRAINT IF EXISTS listings_furnishing_check;
UPDATE listings SET furnishing = CASE furnishing WHEN 'kitchen_and_ac' THEN 'ac_kitchen' WHEN 'ac_only' THEN 'ac' WHEN 'kitchen_only' THEN 'kitchen' ELSE furnishing END
 WHERE furnishing IN ('kitchen_and_ac', 'ac_only', 'kitchen_only');
UPDATE listings SET furnishing = CASE
    WHEN feature_keys @> ARRAY['ac_installed', 'kitchen_installed']::text[] THEN 'ac_kitchen'
    WHEN feature_keys @> ARRAY['ac_installed']::text[] THEN 'ac'
    ELSE 'kitchen' END
 WHERE (furnishing IS NULL OR furnishing = 'unfurnished') AND feature_keys && ARRAY['ac_installed', 'kitchen_installed']::text[];
UPDATE listings SET feature_keys = array_remove(array_remove(feature_keys, 'ac_installed'), 'kitchen_installed')
 WHERE feature_keys && ARRAY['ac_installed', 'kitchen_installed']::text[];
ALTER TABLE listings ADD CONSTRAINT listings_furnishing_check
  CHECK (furnishing = ANY (ARRAY['furnished', 'semi_furnished', 'unfurnished', 'ac_kitchen', 'ac', 'kitchen']::text[]));

UPDATE projects SET feature_keys = array_remove(array_remove(feature_keys, 'ac_installed'), 'kitchen_installed')
 WHERE feature_keys && ARRAY['ac_installed', 'kitchen_installed']::text[];

-- Saved searches keep their filters as JSON: rename the furnishing value, turn the two feature keys into a furnishing value, drop them.
UPDATE saved_searches SET filters = jsonb_set(filters, '{furnishing}', to_jsonb(CASE filters->>'furnishing'
    WHEN 'kitchen_and_ac' THEN 'ac_kitchen'::text WHEN 'ac_only' THEN 'ac' ELSE 'kitchen' END))
 WHERE filters->>'furnishing' IN ('kitchen_and_ac', 'ac_only', 'kitchen_only');
UPDATE saved_searches s SET filters = jsonb_set(
    jsonb_set(filters, '{features}', COALESCE((SELECT jsonb_agg(x) FROM jsonb_array_elements(filters->'features') x
                                               WHERE x #>> '{}' NOT IN ('ac_installed', 'kitchen_installed')), '[]'::jsonb)),
    '{furnishing}', CASE
      WHEN filters->>'furnishing' IS NOT NULL THEN filters->'furnishing'
      WHEN filters->'features' @> '["ac_installed"]'::jsonb AND filters->'features' @> '["kitchen_installed"]'::jsonb THEN '"ac_kitchen"'::jsonb
      WHEN filters->'features' @> '["ac_installed"]'::jsonb THEN '"ac"'::jsonb
      ELSE '"kitchen"'::jsonb END)
 WHERE jsonb_typeof(filters->'features') = 'array'
   AND (filters->'features' @> '["ac_installed"]'::jsonb OR filters->'features' @> '["kitchen_installed"]'::jsonb);
