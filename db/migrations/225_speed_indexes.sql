-- 225_speed_indexes.sql — Indexes for reads that scanned whole tables: an agency's recent lead activity
-- (reports, quiet brokers) and units changed since the last match sweep (services/matchSweep.js).
CREATE INDEX IF NOT EXISTS idx_lead_events_agency_created ON lead_events (agency_id, created_at);
CREATE INDEX IF NOT EXISTS idx_listings_updated ON listings (updated_at, id);
