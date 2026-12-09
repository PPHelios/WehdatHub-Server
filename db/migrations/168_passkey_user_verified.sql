-- 168: passkeys must be used with user verification (fingerprint, face or screen lock). Keys added before this had no
-- such check, so they start as false: they keep working, the Settings list asks the user to add them again.
ALTER TABLE broker_passkeys ADD COLUMN IF NOT EXISTS user_verified boolean NOT NULL DEFAULT false;
