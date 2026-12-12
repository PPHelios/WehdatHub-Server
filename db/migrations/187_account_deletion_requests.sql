-- 187: account deletion requests made inside the app or on the website (services/accountDeletion.js). Ids only: the name
-- and phone go to the CRM owner's alert, not here. scope 'account' = one person (deactivated at once), 'agency' = the agency
-- owner asking for the whole agency. handled_at is set once the CRM owner has erased it and confirmed by email.
CREATE TABLE IF NOT EXISTS account_deletion_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid REFERENCES agencies(id) ON DELETE SET NULL,
  broker_id uuid REFERENCES brokers(id) ON DELETE SET NULL,
  scope text NOT NULL CHECK (scope IN ('account', 'agency')),
  source text NOT NULL CHECK (source IN ('app', 'web')),
  created_at timestamptz NOT NULL DEFAULT now(),
  handled_at timestamptz
);
ALTER TABLE account_deletion_requests ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS account_deletion_requests_open_idx ON account_deletion_requests (created_at DESC) WHERE handled_at IS NULL;
