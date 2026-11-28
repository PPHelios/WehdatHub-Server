-- 153: Ad Studio (docs/plans/ad-studio.md). compound_ad_texts is the WehdatHub library: one ad description per compound
-- (short + long, Arabic + English, hashtags), edited by the platform owner only; `version` goes up on each owner edit so an
-- agency's own copy can show "WehdatHub updated". agency_compound_ad_texts is an agency's own version of a compound (at most
-- one per agency and compound); every saved version waits in the owner's review queue (`review`). agencies.ad_settings holds
-- the agency's logo look and ad blocks. Server-side only (RLS on, no policies, no anon/authenticated grants).
-- Roll back: DROP TABLE agency_compound_ad_texts; DROP TABLE compound_ad_texts; ALTER TABLE agencies DROP COLUMN ad_settings;
CREATE TABLE IF NOT EXISTS compound_ad_texts (
  place_id uuid PRIMARY KEY REFERENCES map_places(id) ON DELETE CASCADE,
  short_en text,
  short_ar text,
  long_en text,
  long_ar text,
  developer_ar text,
  district_en text,
  district_ar text,
  hashtags text[] NOT NULL DEFAULT '{}',
  ad_ready boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1,
  source jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by uuid REFERENCES brokers(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT NOW()
);
ALTER TABLE compound_ad_texts ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS agency_compound_ad_texts (
  agency_id uuid NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  place_id uuid NOT NULL REFERENCES map_places(id) ON DELETE CASCADE,
  short_en text,
  short_ar text,
  long_en text,
  long_ar text,
  hashtags text[] NOT NULL DEFAULT '{}',
  based_on_version integer,
  updated_by uuid REFERENCES brokers(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT NOW(),
  review text NOT NULL DEFAULT 'pending' CHECK (review IN ('pending', 'adopted', 'dismissed')),
  reviewed_at timestamptz,
  PRIMARY KEY (agency_id, place_id)
);
CREATE INDEX IF NOT EXISTS agency_compound_ad_texts_pending_idx ON agency_compound_ad_texts (updated_at DESC) WHERE review = 'pending';
ALTER TABLE agency_compound_ad_texts ENABLE ROW LEVEL SECURITY;

ALTER TABLE agencies ADD COLUMN IF NOT EXISTS ad_settings jsonb NOT NULL DEFAULT '{}'::jsonb;
