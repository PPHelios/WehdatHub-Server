-- 206: Joining another team by consent. An invite to a number that already has its own active account waits here until
-- that person accepts. brokers.prior_broker_id remembers the account they left, so leaving the team can reopen it.
CREATE TABLE IF NOT EXISTS team_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  invited_by uuid REFERENCES brokers(id) ON DELETE SET NULL,
  broker_id uuid NOT NULL REFERENCES brokers(id) ON DELETE CASCADE,
  name text NOT NULL,
  role text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  decided_at timestamptz,
  outcome text CHECK (outcome IN ('accepted', 'declined', 'replaced')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS team_invites_open_idx ON team_invites (agency_id, broker_id) WHERE decided_at IS NULL;
ALTER TABLE team_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE brokers ADD COLUMN IF NOT EXISTS prior_broker_id uuid REFERENCES brokers(id) ON DELETE SET NULL;
