# Deals, commissions and broker targets

**Implementation plan · 29 November 2026**

## Outcome

A broker can record a signed deal, see it count toward their targets, and follow their commission through to payment. The owner can see what needs action, quickly record full or partial collections, postpone follow-up, and record payments to brokers. Web, mobile, the morning brief, and Ask use the same server calculations and permissions.

## 1. Workflow and product rules

| Step | User action | Result |
| --- | --- | --- |
| Start a deal | Start from a client, a unit, or Deals. Pick resale, rental, or developer sale. Save a draft with incomplete financial terms. | Draft stays out of signed targets and leaves lead and inventory status alone. |
| Confirm signing | Review signed date, price or monthly rent, fee terms and participants. Explicitly choose the linked inventory change where allowed. | Server records signing once, marks the lead won, and applies any confirmed inventory change in one transaction. Rental wording and availability transitions follow the existing lease and inventory rules. |
| Confirm commission | Enter who owes the fee, amount or calculation basis, currency, and any qualifying condition. Managers approve exceptions when configured. | Show the agreed fee and each party’s balance. One deal can have multiple payer balances, such as buyer and seller. |
| Follow up or claim | Confirm a developer milestone and mark the claim sent, with a claim or invoice reference when required. Resale and rental fees can go directly to collection. | Show the next action, due date, and responsible person. A missing due date or unmet milestone remains explicit. |
| Record a collection | Select the payer. Prefill the remaining balance and today's Cairo date. Allow a partial amount, payment date and optional reference. | Receipt updates the receivable and the received-this-month total. Authorized brokers may record directly or submit for approval, according to the workspace policy. Pending submissions stay out of totals. |
| Postpone | Offer Tomorrow, Next week, and Pick date. Separately offer Change agreed due date with a reason. | Reminder date changes the next follow-up only. Agreed due date drives aging. Both changes are auditable. |
| Pay a broker or external partner | Review amount eligible, choose Mark paid, Schedule payout, or Remind me later. Allow partial payments and a reference. | Recording a payout updates the payee balance and monthly payout history. Scheduling shows a planned date. |
| Correct or cancel | Use a reasoned adjustment, refund, or reversal and review any affected allocations. | Keep original transactions visible, recalculate balances, and flag discrepancies for the owner. Review any lead or inventory status changes explicitly. |

**Deal presets.** Resale offers a fixed or percentage fee per payer. Rental shows monthly rent and lease term, with fixed fees, rent multiples, or percentage with the basis shown. Developer sales load project terms and accept developer, project, and contract reference when an inventory unit is unavailable. Use editable defaults and explicit currency. Review current deal and lease transitions before selecting the rental availability behavior.

## 2. Plans, roles and permissions

| Workspace | Default | Configurable |
| --- | --- | --- |
| Solo | My targets, deals, collections, upcoming balances, and reminders | Personal monthly targets, deal presets, reminder defaults, optional external partner |
| Team | Team collections and payouts for managers, personal shares and targets for brokers | Split presets by deal type, explicit company retention, receipt review, payout on full collection or pro rata, manager overrides with reason |
| Agency | Developer claim queues, aging, payout approvals, reconciliation and export | Effective-dated project terms, scheduled claim installments, team or branch presets, delegated finance permissions, approval policies and batch workflows |

Use the existing entitlement layer and workspace segment rules. Enforce every action and every returned field on the server. A broker sees their own deals as authorized, their own share and payouts. Team leads see permitted team progress and only financial details granted independently. Managers and owners see their authorized workspace scope. Data entry stays outside financial data and mutations. Agency finance permissions distinguish viewing, recording collections, approving, paying, changing terms and exporting. Validate access on direct links, lists, aggregates, exports, notifications and Ask. Avoid client PII in notifications and logs. Make exact amounts in push previews opt-in.

## 3. Shared server implementation

- Fix existing reporting first. Correct the Resale filter, scope row fields and aggregate amounts by permission, and give gross fees, recorded broker shares, confirmed receipts and payouts distinct response fields and labels.
- Build on the existing deal, split, developer term and collection services. Separate deal signing, payer obligations, collection events, allocations and payout events in the data model. Use the current developer records as migration inputs and retire legacy write paths as each workflow moves to the authoritative service. Freeze applied rates, basis and split terms on each confirmed deal. Existing internal and external shares and company retention must reconcile to the agreed fee under the recorded split basis.
- Move all web POST handlers and mobile JSON actions onto the same service commands. Commands include confirm deal, confirm terms or milestone, mark claim sent, record or approve receipt, defer follow-up, change due date, approve split, schedule or record payout, and reverse or adjust. Lists, details, exports, Home and Ask read the same scoped reporting functions.
- Use transaction boundaries for related writes, retry-safe keys for financial events, version checks for mutable terms, and server-side balance validation under concurrent writes. Keep receipt and payout events auditable. Validate overpayments, refunds, disputed balances, duplicate references and invalid dates. A paid-out share that becomes ineligible after a refund produces an exception with the amount to resolve.
- Keep existing whole-EGP allocations and use exact arithmetic for new monetary records. Return currency with every amount. Aggregate by currency until a supported conversion basis is recorded. Use Cairo boundaries for signed-date, received-date and payout-date reports.
- Use the existing scheduler and notification infrastructure. Generate tasks from actionable state with a stable task identity, one responsible owner, and a next action date. Deduplicate scheduled reminders and retry delivery using existing delivery tracking. Close or resize tasks after confirmed transactions. Opening Home or Ask should read current state without backfilling finance records.
- Follow repo migration, RLS, schema reference, architecture manifest and web/app parity requirements. Keep existing clients working while the mobile release rolls out. Add list limits and indexes for workspace, assignee, relevant event dates, and overdue queries. Keep Home requests small and defer charts and history to drill-down.

## 4. Keep the interface familiar

**Smart Home/Search.** Extend the existing Today areas with **This month** and **Needs action**. This month shows signed deals against target, agreed commission share against target, and the role-appropriate received or paid figure. Needs action shows the highest-priority items and a link to the full queue. Each row shows a deal or payer label, amount, due or follow-up date, and the primary action. Team and Agency owners can switch scope where authorized. Personal and workspace balances always carry a visible scope label.

**Deal detail.** Show the signed deal summary first, then collections and balances, then splits and payouts when relevant. Keep optional fields and history collapsed until needed. Use shared service-provided action availability so web and mobile present the same allowed actions and state labels. Use a review step for high-impact corrections and still make a normal full receipt or payout quick to record.

**Mobile reuse.** Extend SearchHome, TodayDetails, TodayCards and DealsHub rather than adding a new main tab. Reuse Sheet, Field, Picker, Button, SectionCard and StatRow where their existing interfaces fit. Reuse the shared chart components for target progress, weekly receipts and payouts, and the current inline assistant report pattern for drill-down.

**Web reuse.** Extend the existing server-rendered Dashboard, deal detail and Commissions routes with current card, form, table and htmx patterns. Match mobile labels, states, actions and permissions. Use web tables for larger queues and batch reconciliation. Keep the current Express rendering stack.

**Interaction and accessibility.** Prefill today and the outstanding balance, keep the confirmation visible, prevent duplicate submissions, and update relevant cards after success. Preserve input on a recoverable failure and show a conflict message with refreshed balances when another user updated the deal. Keep Arabic and English labels aligned, support RTL and LTR amounts, and keep chart values readable as text. Reuse existing motion for progress and chart entry with reduced-motion support.

## 5. Targets, reports and Ask

- Preserve the existing standing targets and their calculation for existing workspaces until the owner selects the new basis. Default new targets to signed deals credited to the closer and agreed commission share on signed deals. Support optional participant credit with a unique deal count for team rollups. Store the applied basis for historical comparisons. Agency cash collection goals are a separate measure.
- Put target, agreed share, received commission, eligible payout, actual payout, and overdue balance in one scoped reporting contract. Use signing date for deal progress, receipt date for collections, and payout date for what reached a broker. Label date ranges and currency explicitly.
- Reuse current chart patterns for target progress, weekly cash movement, and upcoming balances by date. Put dates and conditions next to upcoming money. Reports can show a milestone or a scheduled date, and distinguish confirmed cash from expected cash.
- Add Arabic and English Ask intents for progress, money received, payout history, expected payouts, due collections, and overdue developer claims. Resolve ambiguous questions by showing the relevant figures with labels or asking which one the user means. Keep money calculations in server code. Provide a deep link to the scoped list or detail. Ask may open an action sheet, and the user confirms the transaction there.

## 6. Delivery sequence and exit gates

1. **Baseline and trust fixes.** Verify current role visibility, inspect representative historical deals and validate fee, claims and payout practices with a solo broker, team manager and agency finance user. Fix the known API visibility, misclassification and duplicate-form submission issues. Agree on terminology and signed-deal side effects. Exit when old clients still work and role-scoped results are correct on web and mobile.
2. **Signed deal to receipt.** Add draft and signing behavior, payer balances, receipt entries and reminders. Deliver deal detail and owner quick actions on both surfaces together. Include developer claim, partial collection and postponement. Exit when a Solo user and an agency owner can each record their normal deal through collection, with the same resulting balances on both surfaces.
3. **Receipt to payout.** Add saved allocations, company retention, eligibility rules, payout records, audit history and exceptions. Deliver owner payout actions and personal broker visibility. Exit when full and partial collections, scheduled payouts, duplicate taps and a later refund reconcile correctly.
4. **Targets, Home and Ask.** Surface the first actionable tiles with the collection and payout releases. Complete the target progress card, charts, inline Ask and filtered links once the underlying figures are verified. Exit when Home, reports and Ask agree across roles and month boundaries.
5. **Agency operations.** Add effective-dated terms, scheduled claims, delegated permissions, approvals and batch exports. Pilot through one real reconciliation cycle and check that exports reconcile to event history before enabling the full Agency workflow.

## 7. Migration, verification and rollout

- Reconcile a dry-run migration by workspace, currency and original deal references. Preserve explicit developer receipt dates and amounts. Legacy paid flags without receipts remain historical statuses. Compare source totals before and after migration and flag discrepancies or orphaned references for review. Preserve original audit history.
- Use phased rollout so legacy web and supported mobile versions can still read historical records. Allow disabling new actions during rollback while retaining all recorded events. Prepare an operational procedure for restoring the last supported application version and reconciling any events it cannot display.
- Test tenant isolation and role-level fields, draft vs signed accounting, signed dates and Cairo month boundaries, duplicate submission, concurrent partial receipts and payouts, installment claims, broker deactivation, changed terms, reversals, and reminder deduplication. Include totals where one deal has several payees or payers.
- Verify the same scenario on web and Android in Arabic and English. Start from a client or unit, sign, collect partially, snooze, finish collection, record payout, check targets, and ask when the next amount is due. Cover failure, stale-state conflict, accessibility, and reduced motion. Run the server's full offline CI and relevant Playwright paths, plus mobile typecheck, lint and tests before releasing.
- Track time to record a deal or receipt, successful quick-action completion, overdue balances with an assigned owner, visible reconciliation differences and reminder duplication. Review pilot feedback before expanding presets or adding integrations.
