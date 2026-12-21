-- Store currency and rental period alongside alerted_price so currency or
-- monthly/yearly switches never trigger false price-drop alerts.
ALTER TABLE lead_matches
  ADD COLUMN IF NOT EXISTS alerted_currency text,
  ADD COLUMN IF NOT EXISTS alerted_rent_period text;
