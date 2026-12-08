-- Standalone requests remain visible when matching alerts are disabled.
ALTER TABLE saved_searches ADD COLUMN IF NOT EXISTS is_client_request boolean NOT NULL DEFAULT false;
