-- 186: ad campaigns. A manager adds a campaign (platform, dates, total cost); leads link to it (leads.campaign_id) so cost per
-- lead and per deal come from real history. Replaces the per-source monthly ad_spend (028), which is dropped.
CREATE TABLE IF NOT EXISTS campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  platform text NOT NULL CHECK (length(platform) BETWEEN 1 AND 60),
  start_date date NOT NULL,
  end_date date,
  cost_egp bigint NOT NULL DEFAULT 0 CHECK (cost_egp >= 0),
  note text CHECK (note IS NULL OR length(note) <= 300),
  created_by uuid REFERENCES brokers(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date IS NULL OR end_date >= start_date)
);
ALTER TABLE campaigns ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS campaigns_agency_dates_idx ON campaigns (agency_id, start_date);

ALTER TABLE leads ADD COLUMN IF NOT EXISTS campaign_id uuid REFERENCES campaigns(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS leads_campaign_idx ON leads (agency_id, campaign_id, created_at) WHERE campaign_id IS NOT NULL;

DROP TABLE IF EXISTS ad_spend;
