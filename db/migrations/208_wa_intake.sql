-- 208: messages a registered broker forwards to our WhatsApp number, saved before Meta gets its answer and kept here until they are
-- in that broker's review list (services/waIntake.js). The text is cleared once it is there; the row stays 8 days so a repeat is dropped.
CREATE TABLE IF NOT EXISTS wa_intake (
  msg_id text PRIMARY KEY,
  seq bigserial NOT NULL,
  agency_id uuid NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  broker_id uuid NOT NULL REFERENCES brokers(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('text', 'photo', 'other')),
  body text NOT NULL DEFAULT '',
  media_id text,
  photo_key text,
  sent_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  next_try_at timestamptz NOT NULL DEFAULT now(),
  claimed_at timestamptz,
  done_at timestamptz
);
CREATE INDEX IF NOT EXISTS wa_intake_waiting_idx ON wa_intake (broker_id, next_try_at) WHERE done_at IS NULL;
CREATE INDEX IF NOT EXISTS wa_intake_broker_day_idx ON wa_intake (broker_id, received_at);
CREATE INDEX IF NOT EXISTS wa_intake_agency_idx ON wa_intake (agency_id);
ALTER TABLE wa_intake ENABLE ROW LEVEL SECURITY;

-- Photos then their message: that unit is complete, so photos that come after it start a new item.
ALTER TABLE review_items ADD COLUMN IF NOT EXISTS photos_done boolean NOT NULL DEFAULT false;
