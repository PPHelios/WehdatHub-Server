-- 199: Flyers cached before internal attachments were kept out of client material can still show a contract or ID.
-- Clear the cache of units whose only images are internal ones; the next request makes a clean flyer.
UPDATE listings l SET flyer_cache = '{}'::jsonb
 WHERE l.flyer_cache <> '{}'::jsonb
   AND EXISTS (SELECT 1 FROM listing_images i WHERE i.listing_id = l.id AND i.role IN ('document', 'unrelated'))
   AND NOT EXISTS (SELECT 1 FROM listing_images i WHERE i.listing_id = l.id AND (i.role IS NULL OR i.role NOT IN ('document', 'unrelated')));
