-- 188: a deal's commission can come from the buyer, the seller or both (services/dealSides.js). commission_total stays the sum.
-- The deal's status now follows the money: Collected once every agreed amount is in. Signed and Collected deals that have no
-- money record yet get one agreed amount from the client for the whole commission, and Collected ones a receipt for all of it
-- on the day they were marked Collected, so nothing changes for them. Deals with a developer commission tracker are left alone.
ALTER TABLE deals ADD COLUMN IF NOT EXISTS buyer_commission bigint CHECK (buyer_commission >= 0);
ALTER TABLE deals ADD COLUMN IF NOT EXISTS seller_commission bigint CHECK (seller_commission >= 0);

WITH todo AS (
  SELECT d.id, d.agency_id, d.status, d.commission_total, d.external_share, d.closing_broker_id,
         ((COALESCE(d.collected_at, d.closed_at) AT TIME ZONE 'Africa/Cairo')::date) AS on_date
    FROM deals d
   WHERE d.status IN ('signed', 'paid') AND NOT d.finance_draft AND d.commission_total > 0
     AND d.external_share <= d.commission_total
     AND EXISTS (SELECT 1 FROM deal_splits s WHERE s.deal_id = d.id AND s.broker_id = d.closing_broker_id)
     AND NOT EXISTS (SELECT 1 FROM deal_money_balances b WHERE b.deal_id = d.id)
     AND NOT EXISTS (SELECT 1 FROM commissions c WHERE c.deal_id = d.id AND c.status <> 'cancelled' AND c.expected_amount > 0)
), balances AS (
  INSERT INTO deal_money_balances (agency_id, deal_id, payer, currency, agreed_minor, external_minor, idem_key)
  SELECT agency_id, id, 'client', 'EGP', commission_total * 100, external_share * 100, 'side:client' FROM todo
  RETURNING id, deal_id, agency_id, agreed_minor
), allocations AS (
  INSERT INTO deal_money_allocations (balance_id, agency_id, broker_id, credit_minor, rate_pct, earn_minor, credit_egp_minor, credit_egp_rate)
  SELECT b.id, b.agency_id, s.broker_id, s.amount * 100, r.rate, floor(s.amount * 100 * r.rate / 100)::bigint, s.amount * 100, '1'
    FROM balances b JOIN deal_splits s ON s.deal_id = b.deal_id AND s.agency_id = b.agency_id
    JOIN brokers br ON br.id = s.broker_id JOIN agencies a ON a.id = b.agency_id
    CROSS JOIN LATERAL (SELECT COALESCE(s.finance_rate_pct, br.commission_rate_pct, a.default_broker_rate_pct, 100)::numeric(5,2) AS rate) r
  RETURNING balance_id
)
INSERT INTO deal_money_entries (agency_id, balance_id, kind, amount_minor, on_date, created_by, idem_key, confirmed_at, confirmed_by)
SELECT b.agency_id, b.id, 'collection', b.agreed_minor, t.on_date, t.closing_broker_id, 'backfill-188:' || t.id, now(), t.closing_broker_id
  FROM balances b JOIN todo t ON t.id = b.deal_id
 WHERE t.status = 'paid';
