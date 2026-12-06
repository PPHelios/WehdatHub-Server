# Shared Search Helper — Design Document

**Status:** Ready for approval

**Baselines:** `WehdatHub-Server` `fix/drilldown-match` (`2ced33b`), `WehdatHub-App` `fix/drilldown-match` (`84b0042`)

**Frozen acceptance clock:** `2026-12-05 12:00 Africa/Cairo`

---

## 1. Intent and Why

Brokers, team leads, managers, and agency owners need one reliable natural-language Search Helper across **Android** and **Website Ask** (`WehdatHub-Server` `/app/ask` + `/api/v1/assistant/query`) that answers Egyptian Arabic and English operational questions (funnel, stage counts/entries, arrivals, personal day, follow-ups, calls, viewings, urgent queues, unit/client matching) and executes safe, confirmed CRM write commands without ever drifting from the underlying CRM list/tile counts or leaking tenant/role-restricted data.

Previously, `services/assistantQuery.js` ran deterministic CRM/Resale paths at 0 credits while `POST /api/v1/leads/:ref/update` (`api/leads.js:405`) charged via `LeadCommand.chargeApply` after the write, and `services/credits.js:71` (`usedThisMonth`) billed `operation_logs` rows with `model_used IS NOT NULL`. That split created double-charge risks, lacked atomic credit reservation against concurrent requests, and had no durable response replay when a network reply was lost.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
- **One server dispatcher & filter contract:** Typed questions and approved voice transcripts route through `services/assistantQuery.js` (safe spelling normalization → fixed Egyptian Arabic/English questions & commands → validated AI fallback → local choices), driving both Android and Website Ask with identical counts, IDs, and drill-down links.
- **22 question families + 11 command families:** Full support for the Question Catalog and Command Catalog in `docs/superpowers/plans/2026-12-05-shared-search-helper.md`, including name-first resolution with explicit choosers for ambiguous targets.
- **Atomic fixed-price billing & durable replay:** Charge **1 credit per text request** and **3 credits per voice request** once on the first usable response (answer, genuine zero, chooser, missing-detail prompt, or write preview). Confirming, cancelling, or replaying adds **0** extra credits.
- **Zero overspend & zero duplicate writes:** Serialize credit allowance checks/reservations at the agency pool; keep confirmation state separate from billing state; replay lost replies without repeating writes or notifications.
- **Staged rollout:** Pass the Server concurrency/idempotency gate first, then build & accept Android, then build & accept Website Ask against the same server contract and frozen fixture (iPhone deferred).

### Non-Goals
- No new daily Cairo-reset AI-fallback user cap (use existing monthly agency/broker credit controls plus internal per-minute and concurrent AI limits).
- No delete-client or merge-client operations via Quick Search (both fixed and AI paths must return `unsupported` with zero writes).
- No Franco-Arabic transliteration support (return supported-language guidance).
- No iPhone implementation in this scope.
- No frontend bundler or React on `WehdatHub-Server` web routes (HTML strings + htmx only).

### Anti-Goals (Release Blockers)
- Any wrong count, mismatched drill-down IDs, or tile/answer disagreement for the same scope and window.
- Any tenant leak (`Agency B` sentinel) or unauthorized role/personal-queue exposure.
- Any double charge, overspend of last credits, or duplicate mutation/nudge on retry or lost reply.
- Raw client names, phone numbers, transcripts, or note content written to `operation_logs` or AI prompts/traces (hidden phones stripped).

---

## 3. Constraints

- **Repo & schema rules:** New tables require `ENABLE ROW LEVEL SECURITY` with no `anon`/`authenticated` grants; next migration is `163_*.sql`; update `ARCHITECTURE_MANIFEST.md` and run `npm run schema:reference`; no runtime disk writes.
- **Domain invariants:** Multi-tenant by `agency_id`; Cairo timezone (`Africa/Cairo`) for all day/week/month cutoffs; missing data is SQL `NULL`; `operation_logs` is append-only (never updated or deleted).
- **Existing working tree:** Preserve existing `fix/drilldown-match` changes in both repos (`domain/helperQuestions.js`, `services/helperAnswers.js`, `apps/mobile/src/assistant/routing.ts`, etc.).
- **Website preservation during Android phase:** Keep existing Website Ask behavior intact while changing the server; implement Website Ask changes in Phase 6 after Android acceptance.

---

## 4. Approaches Considered

### Approach 1: Unified `assistantQuery` Dispatcher + Dedicated `helper_actions` Ledger (Chosen)
- Extend `domain/helperQuestions.js` + `services/helperAnswers.js` + `services/assistantQuery.js` as the single server interpreter/dispatcher.
- Add a dedicated `helper_actions` table (migration `163_helper_actions.sql` with RLS) to track credit reservation/capture/release, short-lived `response_json` / `preview_json` replay payloads, and command confirmation state separately from append-only `operation_logs`.
- Serialize allowance checks + reservations on the `agencies` row (`SELECT ... FOR UPDATE`) in a short transaction; run external AI calls outside the lock.
- **Why chosen:** Only approach that cleanly supports atomic reserve/capture, concurrent overspend prevention, `reserved` → `captured`/`released` transitions, and durable lost-reply replay without mutating append-only `operation_logs`.

### Approach 2: Overload `operation_logs` + Signed Preview/Replay Tokens (Rejected)
- Log helper charges in `operation_logs` and carry preview/replay state in signed HMAC tokens (`services/aiCharge.js` pattern).
- **Why rejected:** `operation_logs` is append-only (cannot transition `reserved` to `captured`/`released`), and stateless tokens cannot supply durable stored-response replay or prevent concurrent overspend across distinct requests.

---

## 5. Decided Architecture & Contracts

### 5.1 `helper_actions` Table & Credit Reservation Lifecycle
- **Keying & binding:** Keyed by `(agency_id, action_id)` (unique). Stores `broker_id`, `request_hash` (normalized `q` + `mode` + voice flag), `credits_amount` (read from `credit_actions` for `text` / `voice`, i.e. `1` / `3`, fixed at reservation and carried through capture), `billing_status` (`reserved` | `captured` | `released`), `expires_at` (short TTL for abandoned reservations and replay payloads), `created_at` (used for Cairo month attribution), and `captured_at`.
- **Voice transcription *(Design call)*:** `POST /api/v1/search/voice` accepts an optional `action_id` (for Search Helper voice requests). When `action_id` is present, it reserves the `voice` credits in `helper_actions` up front and marks `AI.transcribeAudio`'s `operation_logs` row `metadata.free = true` (recording real provider cost only). If the user cancels before a usable helper response, the reservation is `released` (0 credits). Legacy callers without `action_id` keep existing `operation_logs` voice billing untouched.
- **Preflight credit gating (fail closed):** Every Search Helper submission (including deterministic fixed-rule queries and commands) checks and reserves credits **before** running any parser or AI fallback. If the agency has 0 available credits, the broker hit their `per_user` limit, or the agency is in `readonly`/`blocked` (or `grace` without allowance), reject preflight with `insufficient_credits` (0 credits captured); users can still use manual CRM lists, tiles, and direct forms at no charge.
- **Concurrency & overspend prevention:**
  - Before any paid work (including AI fallback), open a short DB transaction, lock the `agencies` row (`SELECT id FROM agencies WHERE id = $1 FOR UPDATE`), check agency monthly pool AND broker limit (`services/aiUserLimits.js`) against **`captured` + unexpired `reserved`** credits, and insert the `reserved` `helper_actions` row. Commit immediately before any external AI call.
  - **Existing paid paths *(Design call)*:** Existing paid paths (`assistant.js`, `priceReading.js`, `LeadCommand.chargeApply`) use the same short-transaction `agencies FOR UPDATE` + unexpired-reservation check-and-reserve helper before calling external AI (and release/finalize after), so a race between a Search Helper request and any existing paid route cannot overspend the last credits without holding DB locks across AI calls.
- **Held vs. spent in `services/credits.js`:**
  - `usedThisMonth` (historical billing & usage reports): sum `operation_logs` (non-free) + `price_read_log` + **`helper_actions` where `billing_status = 'captured'`** (preserving `brokerId`, `since`, and `until` filters).
  - Spending / allowance check (`availableCredits` / `Billing.checkAllowance`): subtract **`captured` + unexpired `reserved`** `helper_actions` debits so held credits cannot be double-spent.
  - Cairo month-end boundary: attribute a `helper_actions` debit to the Cairo month of its `created_at` (reservation time) so a request started at 23:59:59 Cairo and captured at 00:00:01 does not shift pools mid-flight.
- **Atomic capture & release:**
  - When the first usable response is ready, lock the `helper_actions` row (`FOR UPDATE`). If `billing_status = 'reserved'` and not expired, atomically store the short-lived `response_json` (and `preview_json` if a write preview) and transition `billing_status` to `captured` (`captured_at = NOW()`).
  - If the reservation already expired (e.g., late AI provider reply), do **not** capture; return a clean timeout/expired outcome (or local choices only if a new/valid action is used).
  - On preflight rejection, insufficient credits, cancelled voice capture before a usable response, or terminal error with no usable response, transition `reserved` → `released` (0 credits).
- **Single billing path:**
  - Helper-owned requests bypass `LeadCommand.chargeApply` in `api/leads.js:405` and mark any internal AI-fallback `operation_logs` rows with `metadata.free = true` (recording model, tokens, cost, latency, and `correlation_id` without raw text/PII).

### 5.2 Replay, Privacy, and Confirmation Separation
- **Replay & chooser reuse *(Design call)*:**
  - `request_hash` is computed from the initial `(q, mode, isVoice)`. Submitting an existing `action_id` with a different `request_hash` is rejected (`422 action_id_mismatch`).
  - Follow-up chooser/clarification picks under the same `action_id` pass a separate `selection` / `choice` field alongside the unchanged `q` (valid only when `helper_actions` is awaiting a chooser/clarification), so one `action_id` spans clarification, name selection, preview, confirm, and retry without triggering `action_id_mismatch` or a second debit.
  - Before returning a saved `response_json` / `preview_json` on replay, **recheck current authorization** (actor still active in agency, role/visibility still permits the target/queue). If access was revoked, deny replay rather than leaking stale data.
  - Keep replay payloads (`response_json`, `preview_json`) short-lived (expired/scrubbed after TTL) and separate from long-lived billing (`helper_actions` billing columns) and audit (`operation_logs` / `lead_events`) records.
- **Confirmation state & API surface *(Design call)*:**
  - All 11 helper write commands confirm and cancel through centralized `POST /api/v1/assistant/confirm` and `POST /api/v1/assistant/cancel` endpoints keyed by `action_id` (executing against existing `services/leads.js`, `services/viewings.js`, and nudge services), leaving `POST /api/v1/leads/:ref/update` untouched for direct CRM calls.
  - `helper_actions` tracks `confirm_status` (`none` | `awaiting_confirm` | `confirmed` | `cancelled` | `stale_rejected` | `failed`) and `confirm_payload` (bound `target_ids`, `expected_versions`, `action_kind`, normalized `changes`, `result_json`).
  - Confirming, cancelling, or replaying a confirmed result adds **0** credits.
  - On confirm: verify `actor`, `agency_id`, current permissions, and `expected_versions` inside a transaction.
  - **Mutation idempotency:** Reuse `Leads.applyUpdate` `request_id` deduplication (`services/leads.js:461-464`) for lead updates, and ensure viewing booking/cancellation, follow-up completion, assignment, and nudges each carry equivalent `request_id` idempotency so a lost reply after commit replays `result_json` with zero duplicate writes or outbound nudges.

### 5.3 Mandatory Server Gate (Before Android Work)
Before Phase 3 (Android UI) begins, automated server tests must prove:
1. Two concurrent requests competing for the agency's last credit(s) cannot overspend (one succeeds, one gets insufficient credits) — tested for text, voice, and a race between a helper request and an existing paid route (`LeadCommand.chargeApply` / `assistant.js` / `priceReading.js`).
2. A lost reply or double confirmation produces **exactly 1 credit charge** and **at most 1 mutation + 1 audit/nudge event** — tested for text, voice, and confirmed commands (leads, viewings, nudges).
3. Cairo month-end reservation boundary, expired-reservation late-AI rejection, and authz-revoked replay denial all pass.

---

## 6. What Is Left to the Builder

- **Exact migration DDL & TTL values:** Choose the `helper_actions` column types, indexes, and short replay/reservation TTLs (e.g., 2–5 min reservation TTL, 30 min replay/preview TTL — *builder's call* unless product specifies otherwise), plus a cleanup/expiry query for abandoned `reserved` rows.
- **Question & command parser expansion:** Complete the remaining question families in `domain/helperQuestions.js` / `services/helperAnswers.js` and the 11 command preview/confirm handlers in `services/assistantQuery.js`.
- **Name-first resolver & chooser ranking:** Implement normalized exact → prefix/token → conservative typo ranking scoped by agency/visibility/permissions before matching.
- **Frozen fixture & manifest:** Build the Phase 1 `2026-12-05 12:00 Africa/Cairo` seed + expectation manifest covering every Home/dashboard tile, queue, and acceptance case, shared across server, Android, and Website Ask.
- **Android & Website UI:** Wire the unified response/chart/chooser/confirmation/error contract in `WehdatHub-App` first (Phase 3–4, accepted in Phase 6), then `WehdatHub-Server/web/routes/assistant.js` (Phase 6).
