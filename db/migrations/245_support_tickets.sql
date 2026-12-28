-- 245_support_tickets.sql — Lightweight async support tickets and message threads for brokers, logged-out login-page
-- visitors (phone-first, rate-limited), and the platform owner's support desk. Screenshots are private and stored in
-- support_messages.attachment_bytes (only for signed-in brokers), matching payment_proofs.
CREATE TABLE IF NOT EXISTS support_tickets (
  id BIGSERIAL PRIMARY KEY,
  agency_id UUID REFERENCES agencies(id) ON DELETE SET NULL,
  broker_id UUID REFERENCES brokers(id) ON DELETE SET NULL,
  contact_phone TEXT,
  contact_phone_normalized TEXT,
  contact_email TEXT,
  subject TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'bug' CHECK (category IN ('bug', 'suggestion', 'billing', 'login', 'other')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'waiting_user', 'snoozed', 'resolved')),
  labels TEXT[] NOT NULL DEFAULT '{}',
  platform TEXT CHECK (platform IS NULL OR platform IN ('web', 'android', 'ios', 'login')),
  app_version TEXT,
  source TEXT NOT NULL DEFAULT 'in_app' CHECK (source IN ('in_app', 'web', 'login_page')),
  last_message_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_user_message_at TIMESTAMPTZ,
  last_owner_reply_at TIMESTAMPTZ,
  first_owner_reply_at TIMESTAMPTZ,
  overdue_notified_at TIMESTAMPTZ,
  snoozed_until TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS support_messages (
  id BIGSERIAL PRIMARY KEY,
  ticket_id BIGINT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  sender_role TEXT NOT NULL CHECK (sender_role IN ('user', 'owner')),
  sender_broker_id UUID REFERENCES brokers(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  attachment_key TEXT,
  attachment_mime TEXT,
  attachment_bytes BYTEA,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_support_tickets_status_last ON support_tickets (status, last_message_at DESC);
CREATE INDEX IF NOT EXISTS idx_support_tickets_broker_last ON support_tickets (broker_id, last_message_at DESC) WHERE broker_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_support_tickets_phone ON support_tickets (contact_phone_normalized) WHERE contact_phone_normalized IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_support_tickets_labels ON support_tickets USING GIN (labels);
CREATE INDEX IF NOT EXISTS idx_support_tickets_created ON support_tickets (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_support_messages_ticket_created ON support_messages (ticket_id, created_at ASC);

ALTER TABLE support_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_messages ENABLE ROW LEVEL SECURITY;
