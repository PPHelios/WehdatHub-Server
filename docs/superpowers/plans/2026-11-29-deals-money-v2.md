# Deals, commissions and targets — v2 (basics, smart)

**29 November 2026 · replaces `2026-11-29-deals-commissions-and-targets.md`**

This tracks money; it is not accounting. Users handle taxes, bank fees and reconciliation outside the app. There is no live deal data (the app is still in testing), so the schema and statuses may change freely.

## Decisions (owner, 2026-11-29)

- A broker's share is owed **pro rata** as commission is collected.
- Brokers collect rent/resale commission themselves. Money counts as collected **only when the office confirms it**; until then it shows as "with broker".
- Each broker has a **seniority rate** (their % of the commission they bring). The rate is frozen on the deal when it is signed. The owner or a manager can override it on one deal, with a reason, which shows an exception badge.
- Targets measure **commission brought** (credited share of the agency's commission, before the broker's rate) and **deals closed**. Brokers see their own earnings separately.
- Owners and managers record money. In big agencies one switch on a person, "can record money", covers the accountant.
- Out of scope: taxes, bank fees, approval queues, refunds/clawbacks, date-dependent terms, batch exports. A "higher rate after target" bonus is phase 2+.

## Money model

```
commission_total            what the payer(s) owe the agency (deal)
 − external_share           co-broker outside the agency
 = agency_share             split by credit % among participants  → deal_splits.amount  (target "commission brought")
   each participant earns   amount × rate_pct                       → deal_splits.earn_amount
   office keeps             agency_share − Σ earn_amount
```

- **One agreed amount per payer balance** is the only commission total.
  - For developer deals it is prefilled from project terms (`domain/commission` `expectedFor`, tiers included) when the deal is signed, then frozen.
  - `commissions.expected_amount` stops being a separate figure; the developer tracker reads the balance.
  - Correcting an agreed amount after signing: owner or manager only, with a reason. Splits and earnings are recomputed from the new amount, and target credit follows it.
  - It is blocked if the new amount would drop below what has already been collected or handed over, or below what has already been paid out.
- Money moves in three steps, all kept as append-only entries (no row is ever changed):
  - `in` — the client paid. Recorded by the broker (`broker_id` = who holds it, `on_date` = client payment date) or by the office directly (`broker_id` null).
  - `handover` — the office received X from broker B (`on_date` = office receipt date). This can be partial: a broker who holds 10,000 and hands over 6,000 keeps 4,000 "with broker".
  - `out_broker` / `out_external` — a payout.
- `with_broker(B)` = Σ B's `in` − Σ B's `handover`.
- `collected` = Σ office `in` + Σ `handover` (what the office actually has).
- `owed(broker)` = floor(earn_amount × collected / agreed) − Σ non-voided `out_broker` to that broker.
- `owed(external)` is the same, based on external_share.
- **Void rules** (under the deal lock):
  - Any non-voided entry can be voided with a reason.
  - Voiding an `in` or `handover` is **blocked** if it would leave any payee paid more than their new owed amount ("pay-out of X must be voided first").
  - Voiding an `out_*` restores that amount to owed.
  - A `handover` can never exceed what the broker holds.
- A deal is fully collected when collected = agreed (for every payer balance). The deal's `paid` status goes away; the collection state is derived.

## Currency tracking and dashboard totals

- Support all ISO 4217 monetary currencies. Default existing records and new unset forms to EGP. Store the exact amount in currency minor units with the currency code, respecting zero- and three-decimal currencies as well as two-decimal currencies.
- Each agreed commission balance has its own currency. Receipts and payouts apply to that balance in the same currency. If one deal has agreements in multiple currencies, track them as separate balances under the deal. Compute credit, earnings, pro-rata payout eligibility and limits independently per balance, using exact arithmetic and rounding down to the smallest unit where required. Confirm the basis explicitly when a percentage fee uses a different currency from the sale price.
- Show original amounts first, such as **EGP 100,000 + USD 2,000**, then **Estimated total EGP 200,000** at an illustrative reference rate of **50 EGP/USD**. Show the applied rates and when they were set. If a rate is missing, keep the amount visible in its own currency and label the EGP subtotal as incomplete.
- Reuse the workspace exchange-rate settings as the shared dashboard reference. The current FX helper supports USD and EUR. Extend the settings and finance conversion to other currencies and rates below 1 EGP, while retaining existing Search behavior. Rate changes update reference totals. They leave all recorded balances, eligibility, and payment history intact.
- Web, mobile, exports where available, Home, charts and Ask use the same server breakdown and optional EGP estimate. Show separate totals for amounts agreed, collected, with brokers, eligible and paid. EGP-denominated commission targets use an auditable EGP credit captured at signing. Missing signing rates leave those contributions visible in original currency and pending EGP target credit. Keep the dashboard's current-rate estimate separate from historical target progress.
- Same-currency settlement is the first-release rule. A conversion between currencies is a separate workflow that requires the actual settlement rate and both original amounts.

## Schema changes

- `agencies.default_broker_rate_pct numeric(5,2)` (null means 100, the current behaviour; solo stays 100).
- `brokers.commission_rate_pct numeric(5,2)` null, falling back to the agency default.
- `brokers.can_record_money boolean NOT NULL DEFAULT false`.
- `deal_splits` gets `rate_pct numeric(5,2) NOT NULL DEFAULT 100`, `earn_amount bigint NOT NULL DEFAULT 0 CHECK (earn_amount <= amount)` and `exception_reason text`. `amount` keeps meaning credited contribution, so the existing balance trigger stays valid.
- `deals` gets `collector_broker_id` (defaults to the closer). The status set is `draft`, `signed`, `cancelled`. `closed_at` is set at signing.
- **Payer balances:** `deal_balances(id, agency_id, deal_id, payer ('buyer' | 'seller' | 'tenant' | 'landlord' | 'developer' | 'other'), agreed bigint, due_on date)`.
  - Most deals have one balance; resale often has two, buyer and seller.
  - Collections pick the payer.
  - Splits and earnings apply to the deal's total agreed amount (Σ balances).
- **Scheduled payout:** `deal_splits.pay_on date` (nullable), set by the owner. Ask and Home show "No date set" or "paid as the commission is collected" when it is null.
- **Snoozes:** `deal_snoozes(deal_id, broker_id, until date)`.
  - A snooze hides that action only for the person who snoozed. The owner's overdue tile still follows `due_on`.
  - Snoozes end on their date or when the state changes.
  - Changing the agreed `due_on` is separate: owner, manager or money user, with a reason in `operation_logs`.
- Add an agreed commission balance record with deal, payer, currency, agreed amount in minor units, and allocation basis. Link credit amounts, earnings and receipt and payout entries to the balance. Treat existing EGP values as EGP during migration and convert to minor units without changing their monetary value. Preserve the existing split check for legacy records and enforce the new allocation balance per currency.
- New `deal_money`: `id, agency_id, deal_id, balance_id, currency, kind ('in' | 'handover' | 'out_broker' | 'out_external'), broker_id, amount bigint > 0, on_date date (Cairo), note, idem_key UNIQUE(agency_id, idem_key), created_by, created_at, voided_at, voided_by, void_reason`. There are no confirm columns: a confirmation is a `handover` entry.
  - It is append-only: a trigger blocks changes to amount, kind, deal and broker, and blocks DELETE.
  - RLS is enabled with no anon/authenticated grants, plus a same-agency trigger.
  - Indexes: (agency_id, deal_id), (agency_id, broker_id, kind), and a partial index on unconfirmed `in` entries.
- Developer `commissions` keeps claim status, invoice and due date. Its `payments` jsonb and `paid_amount` are dropped, and developer payments become office `in` entries. `partly_paid`/`paid` are derived.

## Rules and permissions (server enforces every one)

- **Record `in`**
  - A participant or the collector broker can record one; it starts unconfirmed.
  - The owner, a manager or a `can_record_money` user can record one; it is confirmed immediately.
  - The total of non-voided `in` entries (confirmed + unconfirmed) can never exceed the agreed amount for that balance and currency.
- **Confirm, void (with reason), pay a broker or external partner, change a due date:** owner, manager or `can_record_money`. A payout can never exceed owed.
- **Set rates and per-deal rate exceptions:** owner and manager only.
- **Visibility**
  - A broker sees their own credit, rate, earnings, owed and paid amounts.
  - A team lead sees the team's deals closed and commission brought, but no rates or earnings.
  - Data entry sees no money.
- **Concurrency:** each money command locks the deal row (`FOR UPDATE`) in one transaction. `idem_key` stops double taps.
- **Logs and notifications:** no client names or phones. Exact amounts go only to the person concerned.

## Targets

- Only `signed` deals count, by `closed_at` in the Cairo month.
- **Deals closed** counts deals where the broker is the closer. Team and agency rollups count distinct deals.
- **Commission brought** is Σ `deal_splits.amount` for the broker. Team = its brokers; agency = Σ agency_share. Keep original currency totals and apply the frozen EGP credit only to EGP target progress.
- Existing `brokers.target_deals` / `target_commission` are kept. Team and agency targets are the sums of their members' targets.

## Smart Home and alerts (derived from current state; no task table)

| Trigger | Owner / manager / money user | Broker |
|---|---|---|
| Deal signed | expected commission added to the month | target progress moves, expected share shown |
| Due date close or passed | "Collect" tile naming who is responsible | "Collect from client" tile with snooze (remind_on) |
| Broker records `in` | alert + "Confirm received" tile; "Cash with brokers" total | status "waiting for office" |
| Office confirms | cash-with-brokers total shrinks; "Pay broker" tile | alert "your share X is ready" |
| Broker paid | tile closes | alert "paid X on date" |
| Target 50% / 100%, or month ending behind | team board updates | progress alert |

- Tiles close themselves when the state resolves.
- Alerts go through the existing notification and delivery tracking. Each is sent once per event key.

## Phases

1. **Server model and rules.** Migration, `domain/commission.js` (rates, earnings, owed), a money service (record / confirm / void / pay / snooze / due date), the targets fix, the Resale-report fix (exclude developer-sale deals), currency balances and reference-rate reporting, and API fields (additive for the app). Developer commission payments move to `deal_money`. Tests for each rule, plus tenant isolation and role visibility.
2. **Screens.** Deal money section (web and app), rate settings on the team page, the per-deal exception, and the collect / confirm / pay / snooze actions. Designs are shown to the owner before building.
3. **Home tiles, alerts and the morning brief.**
4. **Dashboard** (person / team / agency) with charts, plus Ask intents: progress, collected, owed to me, what's due, cash with brokers.

## Assessment

- **Security:** every amount and action is checked on the server per role. Brokers never see others' rates. No client PII in alerts or logs. RLS on the new table.
- **Correctness:** the append-only money table, deal row lock, idempotency keys, and the caps (collected ≤ total, paid ≤ owed). Exact minor-unit arithmetic per currency, with allocation rounding applied consistently. Cover zero-, two- and three-decimal currencies, missing rates, and rate changes in tests.
- **Performance:** Home reads small aggregate queries with indexes on agency, broker, kind and unconfirmed entries. Charts load on drill-down.
- **Ops:** alerts are deduplicated per event key. Owners get a monthly "cash with brokers" figure.
- **Rollout:** no live data. API changes are additive so the current app build keeps working. Coordinate the migration number with other open branches (cold-calling).
