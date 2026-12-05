-- 162: flyers are free (AI photo ordering was removed). Old photo-ordering rows keep their price in code (services/credits.js).
DELETE FROM credit_actions WHERE action = 'flyer';
