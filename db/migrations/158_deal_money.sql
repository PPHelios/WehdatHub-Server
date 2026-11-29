ALTER TABLE agencies ADD COLUMN IF NOT EXISTS default_broker_rate_pct numeric(5,2)
  CHECK (default_broker_rate_pct BETWEEN 0 AND 100);
ALTER TABLE brokers ADD COLUMN IF NOT EXISTS commission_rate_pct numeric(5,2)
  CHECK (commission_rate_pct BETWEEN 0 AND 100);
ALTER TABLE brokers ADD COLUMN IF NOT EXISTS can_record_money boolean NOT NULL DEFAULT false;
ALTER TABLE commissions ADD COLUMN IF NOT EXISTS remind_on date;
ALTER TABLE deals ADD COLUMN IF NOT EXISTS finance_draft boolean NOT NULL DEFAULT false;
ALTER TABLE deals ADD COLUMN IF NOT EXISTS finance_reference_rates jsonb;
ALTER TABLE deal_splits ADD COLUMN IF NOT EXISTS finance_rate_pct numeric(5,2) CHECK (finance_rate_pct BETWEEN 0 AND 100);

CREATE TABLE IF NOT EXISTS deal_money_balances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES agencies(id),
  deal_id uuid NOT NULL REFERENCES deals(id),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  payer text NOT NULL CHECK (payer IN ('client', 'buyer', 'seller', 'developer', 'other')),
  agreed_minor bigint NOT NULL CHECK (agreed_minor > 0),
  external_minor bigint NOT NULL DEFAULT 0 CHECK (external_minor BETWEEN 0 AND agreed_minor),
  commission_id uuid UNIQUE REFERENCES commissions(id),
  due_on date,
  remind_on date,
  idem_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, agency_id),
  UNIQUE (deal_id, idem_key)
);

CREATE TABLE IF NOT EXISTS deal_money_allocations (
  balance_id uuid NOT NULL,
  agency_id uuid NOT NULL,
  broker_id uuid NOT NULL REFERENCES brokers(id),
  credit_minor bigint NOT NULL CHECK (credit_minor >= 0),
  credit_egp_minor bigint CHECK (credit_egp_minor >= 0),
  credit_egp_rate text,
  rate_pct numeric(5,2) NOT NULL CHECK (rate_pct BETWEEN 0 AND 100),
  exception_reason text CHECK (length(exception_reason) BETWEEN 1 AND 300),
  earn_minor bigint NOT NULL CHECK (earn_minor BETWEEN 0 AND credit_minor),
  scheduled_on date,
  PRIMARY KEY (balance_id, broker_id),
  FOREIGN KEY (balance_id, agency_id) REFERENCES deal_money_balances(id, agency_id)
);
ALTER TABLE deal_money_allocations ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS deal_money_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id uuid NOT NULL REFERENCES agencies(id),
  balance_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('collection', 'broker_payout', 'external_payout')),
  broker_id uuid REFERENCES brokers(id),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  on_date date NOT NULL,
  confirmed_at timestamptz,
  confirmed_by uuid REFERENCES brokers(id),
  voided_at timestamptz,
  voided_by uuid REFERENCES brokers(id),
  void_reason text,
  created_by uuid NOT NULL REFERENCES brokers(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  idem_key text NOT NULL,
  UNIQUE (agency_id, idem_key),
  FOREIGN KEY (balance_id, agency_id) REFERENCES deal_money_balances(id, agency_id),
  CHECK ((confirmed_at IS NULL) = (confirmed_by IS NULL)),
  CHECK ((voided_at IS NULL AND voided_by IS NULL AND void_reason IS NULL) OR
         (voided_at IS NOT NULL AND voided_by IS NOT NULL AND void_reason IS NOT NULL AND length(trim(void_reason)) > 0)),
  CHECK ((kind = 'broker_payout' AND broker_id IS NOT NULL) OR (kind <> 'broker_payout' AND broker_id IS NULL))
);

ALTER TABLE deal_money_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE deal_money_entries ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS deal_money_balances_agency_deal_idx ON deal_money_balances (agency_id, deal_id);
CREATE INDEX IF NOT EXISTS deal_money_entries_agency_balance_idx ON deal_money_entries (agency_id, balance_id);
CREATE INDEX IF NOT EXISTS deal_money_entries_unconfirmed_idx ON deal_money_entries (agency_id, on_date)
  WHERE kind = 'collection' AND confirmed_at IS NULL AND voided_at IS NULL;

CREATE OR REPLACE FUNCTION guard_deal_money_balance_agency() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM deals WHERE id = NEW.deal_id AND agency_id = NEW.agency_id) THEN
    RAISE EXCEPTION 'Deal money balance must belong to the deal agency';
  END IF;
  IF NEW.commission_id IS NOT NULL AND (NEW.currency <> 'EGP' OR NEW.payer <> 'developer' OR NOT EXISTS
    (SELECT 1 FROM commissions WHERE id = NEW.commission_id AND deal_id = NEW.deal_id AND agency_id = NEW.agency_id
       AND expected_amount::numeric * 100 = NEW.agreed_minor))
  THEN RAISE EXCEPTION 'Invalid developer commission balance'; END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS deal_money_balance_agency ON deal_money_balances;
CREATE TRIGGER deal_money_balance_agency BEFORE INSERT OR UPDATE ON deal_money_balances
  FOR EACH ROW EXECUTE FUNCTION guard_deal_money_balance_agency();

CREATE OR REPLACE FUNCTION guard_deal_money_entry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Deal money entries cannot be deleted'; END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - ARRAY['confirmed_at', 'confirmed_by', 'voided_at', 'voided_by', 'void_reason'])
       IS DISTINCT FROM
       (to_jsonb(OLD) - ARRAY['confirmed_at', 'confirmed_by', 'voided_at', 'voided_by', 'void_reason'])
       OR OLD.voided_at IS NOT NULL
       OR (OLD.confirmed_at IS NOT NULL AND (NEW.confirmed_at, NEW.confirmed_by) IS DISTINCT FROM (OLD.confirmed_at, OLD.confirmed_by))
    THEN RAISE EXCEPTION 'Deal money history is immutable'; END IF;
  END IF;
  IF EXISTS (
    SELECT 1 FROM brokers
    WHERE id IN (NEW.broker_id, NEW.created_by, NEW.confirmed_by, NEW.voided_by)
      AND agency_id IS DISTINCT FROM NEW.agency_id
  ) THEN RAISE EXCEPTION 'Deal money actors must belong to the entry agency'; END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS deal_money_entry_guard ON deal_money_entries;
CREATE TRIGGER deal_money_entry_guard BEFORE INSERT OR UPDATE OR DELETE ON deal_money_entries
  FOR EACH ROW EXECUTE FUNCTION guard_deal_money_entry();

CREATE TABLE IF NOT EXISTS deal_money_handovers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_id uuid NOT NULL REFERENCES deal_money_entries(id),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  received_on date NOT NULL,
  received_by uuid NOT NULL REFERENCES brokers(id),
  idem_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (entry_id, idem_key)
);

ALTER TABLE deal_money_handovers ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION guard_deal_money_collection_state() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.confirmed_at IS NOT NULL
     AND EXISTS (SELECT 1 FROM deal_money_handovers WHERE entry_id = NEW.id)
  THEN RAISE EXCEPTION 'Deal money collection has an office handover'; END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS deal_money_collection_state_guard ON deal_money_entries;
CREATE TRIGGER deal_money_collection_state_guard BEFORE UPDATE ON deal_money_entries
  FOR EACH ROW EXECUTE FUNCTION guard_deal_money_collection_state();

CREATE OR REPLACE FUNCTION guard_deal_money_handover() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  receipt deal_money_entries%ROWTYPE;
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'Deal money handovers are immutable'; END IF;
  SELECT * INTO receipt FROM deal_money_entries WHERE id = NEW.entry_id FOR UPDATE;
  IF receipt.kind IS DISTINCT FROM 'collection' OR receipt.confirmed_at IS NOT NULL OR receipt.voided_at IS NOT NULL
     OR NEW.received_on < receipt.on_date
     OR NOT EXISTS (SELECT 1 FROM brokers WHERE id = NEW.received_by AND agency_id = receipt.agency_id)
     OR NEW.amount_minor + (SELECT coalesce(sum(amount_minor), 0) FROM deal_money_handovers WHERE entry_id = NEW.entry_id) > receipt.amount_minor
  THEN RAISE EXCEPTION 'Invalid deal money handover'; END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS deal_money_handover_guard ON deal_money_handovers;
CREATE TRIGGER deal_money_handover_guard BEFORE INSERT OR UPDATE OR DELETE ON deal_money_handovers
  FOR EACH ROW EXECUTE FUNCTION guard_deal_money_handover();
