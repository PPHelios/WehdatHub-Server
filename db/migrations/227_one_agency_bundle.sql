-- The 2,500-credit pack at EGP 899 was saved twice (once by hand on the owner page, once by migration 128), so the
-- landing page and the credits page listed it twice. Keep 'agency' and switch the copy off; its past payments still
-- point at it, and the owner page can switch it on again.
UPDATE credit_bundles d SET active = false, updated_at = now()
WHERE d.id <> 'agency' AND d.active AND d.credits = 2500 AND d.price_egp = 899
  AND EXISTS (SELECT 1 FROM credit_bundles a WHERE a.id = 'agency' AND a.active AND a.credits = d.credits AND a.price_egp = d.price_egp);
