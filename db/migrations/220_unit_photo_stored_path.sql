-- 220: the key a unit photo is kept under after the save. The uploaded file is copied there once it is checked, and the unit uses
-- the copy; the uploaded file itself is removed two days later (lib/unitUploads.js purgeOld). Null for rows from before this.
-- Roll back: ALTER TABLE unit_photo_uploads DROP COLUMN stored_path;
ALTER TABLE unit_photo_uploads ADD COLUMN IF NOT EXISTS stored_path text;
