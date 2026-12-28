-- Rename the display name of the "solo" plan from سولو / Solo to فريلانسر / Freelancer.
-- Internal plan id stays 'solo'.
UPDATE credit_plans
   SET name_ar = 'فريلانسر',
       name_en = 'Freelancer',
       updated_at = now()
 WHERE id = 'solo';
