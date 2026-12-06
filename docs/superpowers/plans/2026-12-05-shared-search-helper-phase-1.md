# Shared Search Helper — Phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the Phase 1 foundation on `WehdatHub-Server` (`fix/drilldown-match`): the `helper_actions` reserve/capture + response-replay ledger, agency-serialized credit accounting, centralized command confirm/cancel, the frozen `2026-12-05 12:00 Africa/Cairo` executable fixture, and the mandatory Server Gate concurrency/idempotency tests.

**Architecture:** Add `helper_actions` (migration `163_helper_actions.sql` with RLS) to separate short-lived credit reservations, replay payloads, and command confirmation state from append-only `operation_logs`. Serialize allowance checks and reservations on `agencies` (`FOR UPDATE`) in a short transaction before any external AI call, split `services/credits.js` into `captured` (history) vs. `captured + unexpired reserved` (spending), and route all 11 helper commands through centralized `/api/v1/assistant/confirm` and `/assistant/cancel`.

**Tech Stack:** Node 24, Express, Postgres / PGlite (`tests/harness/app.js`), Jest (`--experimental-vm-modules`), `node:test`.

**Spec:** [`docs/superpowers/specs/2026-12-05-shared-search-helper-design.md`](../specs/2026-12-05-shared-search-helper-design.md)

## Global Constraints

- Preserve existing `fix/drilldown-match` working-tree changes (`2ced33b` baseline on Server, `84b0042` on App); do not edit applied migrations or hand-edit `db/schema.sql`.
- New tables must have `ENABLE ROW LEVEL SECURITY` and zero `anon`/`authenticated` grants (`tests/unit/public-api-lockdown.test.js`); add `163_helper_actions.sql` to `ARCHITECTURE_MANIFEST.md` and run `npm run schema:reference`.
- `operation_logs` is append-only and must never store raw user text, transcripts, client names, phone numbers, or note content.
- All day/week/month cutoffs use `Africa/Cairo`; frozen acceptance clock is `2026-12-05 12:00 Africa/Cairo`.
- Existing website `/app/ask` behavior must remain intact during Phase 1.

## Review Focus

- **Cairo month-end reservation boundary:** A `helper_actions` reservation created at `2026-11-30 23:59:59 Africa/Cairo` and captured at `2026-12-01 00:00:02 Africa/Cairo` must remain attributed to November (`created_at`), not double-counted or shifted into December.
- **Late AI provider reply after reservation expiry:** If `helper_actions.expires_at` passes while an AI call is in flight, the late response must never transition `reserved` → `captured` or debit credits.
- **Permission revocation before replay:** If a broker’s role/team/agency access is revoked after `response_json` or `preview_json` is saved, replaying the `action_id` must deny access rather than returning stale PII/chooser data.
- **Helper vs. legacy paid-route race:** A Search Helper request and an existing paid route (`POST /api/v1/leads/:ref/update`, `/app/ask`, or price-sheet reading) racing for the agency’s last 1 credit must not both succeed.
- **Zero-credit fail-closed deterministic query:** When an agency has 0 credits left (or a broker hit `per_user` limit), a deterministic fixed-rule query (e.g., `الفانل عامل إيه؟`) must fail preflight with `insufficient_credits` (0 credits captured).

---

### Task 1: `helper_actions` Migration and Schema Registration

**Files:**
- Create: `db/migrations/163_helper_actions.sql`
- Modify: `ARCHITECTURE_MANIFEST.md`
- Regenerate: `SCHEMA_REFERENCE.sql` (via `npm run schema:reference`)
- Test: `tests/unit/public-api-lockdown.test.js`

**Interfaces:**
- Produces table `helper_actions`:
  - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
  - `agency_id uuid NOT NULL REFERENCES agencies(id) ON DELETE CASCADE`
  - `broker_id uuid NOT NULL REFERENCES brokers(id) ON DELETE CASCADE`
  - `action_id text NOT NULL`
  - `request_hash text NOT NULL`
  - `channel text NOT NULL CHECK (channel IN ('text', 'voice'))`
  - `credits_amount int NOT NULL CHECK (credits_amount >= 0)`
  - `billing_status text NOT NULL CHECK (billing_status IN ('reserved', 'captured', 'released'))`
  - `confirm_status text NOT NULL DEFAULT 'none' CHECK (confirm_status IN ('none', 'awaiting_confirm', 'confirmed', 'cancelled', 'stale_rejected', 'failed'))`
  - `response_json jsonb`
  - `preview_json jsonb`
  - `confirm_payload jsonb`
  - `correlation_id text`
  - `expires_at timestamptz NOT NULL`
  - `replay_expires_at timestamptz`
  - `created_at timestamptz NOT NULL DEFAULT NOW()`
  - `captured_at timestamptz`
  - `UNIQUE (agency_id, action_id)`
  - Indexes on `(agency_id, billing_status, created_at)` and `(agency_id, broker_id, billing_status, created_at)`.

- [ ] **Step 1: Write `db/migrations/163_helper_actions.sql` with `ENABLE ROW LEVEL SECURITY` and no `anon`/`authenticated` grants**

Create `db/migrations/163_helper_actions.sql` with the columns, constraints, indexes, and `ALTER TABLE helper_actions ENABLE ROW LEVEL SECURITY;`.

- [ ] **Step 2: Register `163_helper_actions.sql` in `ARCHITECTURE_MANIFEST.md` and regenerate `SCHEMA_REFERENCE.sql`**

Run: `npm run schema:reference` inside `WehdatHub-Server`.
Expected: `SCHEMA_REFERENCE.sql` updated with `helper_actions`.

- [ ] **Step 3: Run schema & RLS guard tests**

Run: `node --experimental-vm-modules node_modules/jest/bin/jest.js tests/unit/public-api-lockdown.test.js --runInBand`
Expected: PASS.

---

### Task 2: Split Held vs. Spent Credits and Agency-Serialized Reservation in `services/credits.js` & `services/billing.js`

**Files:**
- Modify: `services/credits.js:71-93`
- Modify: `services/billing.js:259-295`
- Modify: `services/aiCharge.js:43-50`
- Modify: `api/leads.js:429`
- Modify: `services/priceReading.js`
- Test: `tests/unit/credits-reservation.test.js`

**Interfaces:**
- Consumes: `helper_actions` table (Task 1).
- Produces:
  - `Credits.usedThisMonth(db, agencyId, { now, brokerId, since, until, includeReserved = false })`:
    - When `includeReserved === false` (default — historical billing/reports): sums `operation_logs` (non-free) + `price_read_log` + `helper_actions` where `billing_status = 'captured'` and `created_at` is in window.
    - When `includeReserved === true` (spending checks): adds `helper_actions` where `billing_status = 'reserved' AND expires_at > $now` and `created_at` is in window.
  - `Billing.reserveAgencyCredits(pool, { agencyId, brokerId, credits, now, runner })`:
    - Opens a transaction, runs `SELECT id FROM agencies WHERE id = $1 FOR UPDATE`, calls `checkAllowance(client, agencyId, { now, brokerId, includeReserved: true, needed: credits })`, invokes `runner(client)` to insert the reservation row, and commits before any external AI call.

- [ ] **Step 1: Write failing unit tests in `tests/unit/credits-reservation.test.js`**

Cover:
1. `usedThisMonth` excludes `reserved` rows when `includeReserved` is false, and includes unexpired `reserved` rows when `includeReserved` is true.
2. Expired `reserved` rows (`expires_at <= now`) are excluded from spending checks.
3. Reservation created at `2026-11-30 23:59:59 Africa/Cairo` and captured at `2026-12-01 00:00:02 Africa/Cairo` stays in November (`created_at` attribution).
4. `brokerId` and `since`/`until` filters apply consistently to `helper_actions` rows.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --experimental-vm-modules node_modules/jest/bin/jest.js tests/unit/credits-reservation.test.js --runInBand`
Expected: FAIL.

- [ ] **Step 3: Implement `includeReserved` in `services/credits.js` and `reserveAgencyCredits` in `services/billing.js`**

Update `usedThisMonth` in `services/credits.js` and `creditState` / `checkAllowance` in `services/billing.js` (`checkAllowance` passes `includeReserved: true` and checks `used + needed <= pool.total` and `own.used + needed <= own.allowance`). Wrap `assistant.js`, `priceReading.js`, and `LeadCommand.chargeApply` preflight/charge paths with `Billing.reserveAgencyCredits` (short lock, no lock held across AI calls).

- [ ] **Step 4: Run tests to verify pass**

Run: `node --experimental-vm-modules node_modules/jest/bin/jest.js tests/unit/credits-reservation.test.js --runInBand`
Expected: PASS.

---

### Task 3: `services/helperActions.js` Lifecycle (Reserve, Capture+Replay, Release, Authz Re-check, Confirmation Binding)

**Files:**
- Create: `services/helperActions.js`
- Test: `tests/unit/helper-actions.test.js`

**Interfaces:**
- Consumes: `Billing.reserveAgencyCredits`, `Credits.creditsFor`, `Authz` / `Vis` (`lib/authz.js`, `lib/visibility.js`).
- Produces:
  - `HelperActions.begin(pool, actor, { actionId, channel, requestHash, correlationId, now })` → `{ status: 'reserved' | 'replay' | 'awaiting_selection', row, response }` (rejects `422 action_id_mismatch` if `requestHash` differs; rechecks current actor authorization before returning any replay).
  - `HelperActions.capture(pool, actor, { actionId, responseJson, previewJson, confirmPayload, replayTtlMs, now })` → `{ ok, expired, row }` (locks `helper_actions FOR UPDATE`, rejects capture if `expires_at <= now` or `billing_status !== 'reserved'`, atomically sets `billing_status = 'captured'`, `captured_at = now`, `response_json`, `preview_json`, `confirm_status`, `confirm_payload`).
  - `HelperActions.release(pool, { agencyId, actionId })` → transitions `reserved` → `released`.
  - `HelperActions.expireAbandoned(pool, { now })` → releases expired `reserved` rows and scrubs expired `response_json`/`preview_json` payloads.
  - `HelperActions.confirm(pool, actor, { actionId, expectedVersions, executor, now })` / `HelperActions.cancel(pool, actor, { actionId, now })`.

- [ ] **Step 1: Write failing unit tests in `tests/unit/helper-actions.test.js`**

Cover:
1. `begin` with same `actionId` + different `requestHash` throws `action_id_mismatch`.
2. `capture` fails cleanly (`expired: true`, `billing_status` remains `reserved`/`released`, 0 credits charged) when `now >= expires_at`.
3. `begin` replay rechecks actor active/role/visibility and denies replay if actor was deactivated or demoted.
4. `cancel` transitions `confirm_status` to `cancelled` without changing `billing_status = 'captured'` (0 extra charge).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --experimental-vm-modules node_modules/jest/bin/jest.js tests/unit/helper-actions.test.js --runInBand`
Expected: FAIL.

- [ ] **Step 3: Implement `services/helperActions.js`**

Implement `begin`, `capture`, `release`, `expireAbandoned`, `confirm`, and `cancel` with row-level `FOR UPDATE` locking and strict `agency_id` scoping.

- [ ] **Step 4: Run test to verify pass**

Run: `node --experimental-vm-modules node_modules/jest/bin/jest.js tests/unit/helper-actions.test.js --runInBand`
Expected: PASS.

---

### Task 4: Wire `/api/v1/assistant/query`, `/api/v1/assistant/confirm`, `/api/v1/assistant/cancel`, and `/api/v1/search/voice`

**Files:**
- Modify: `api/assistant.js`
- Modify: `api/search.js:105-123`
- Modify: `services/assistantQuery.js`
- Modify: `services/viewings.js`, `services/leadRules.js`, `services/leads.js` (ensure `request_id` idempotency on viewing, follow-up, assignment, and nudge writes)
- Test: `tests/api/assistantQuery.test.js`

**Interfaces:**
- Consumes: `HelperActions`, `Leads.applyUpdate` (`requestId`), `Viewings`, `LeadRules`.
- Produces:
  - `POST /api/v1/assistant/query`: accepts `{ q, mode, actionId, selection, previousContext, homeContext, lang, voiceToken }`; fails closed on `insufficient_credits`; marks internal AI fallback `operation_logs` rows `metadata.free = true`; returns `actionId` and `correlationId`.
  - `POST /api/v1/assistant/confirm`: `{ actionId }` → verifies actor/agency/permissions/versions and executes via owning service with `requestId = actionId`, replaying `result_json` on duplicate confirm.
  - `POST /api/v1/assistant/cancel`: `{ actionId }` → marks `cancelled` with zero writes and zero extra credits.
  - `POST /api/v1/search/voice`: optional `actionId` field reserves `voice` credits in `helper_actions` and passes `free: true` to `AI.transcribeAudio` log metadata.

- [ ] **Step 1: Write failing API tests in `tests/api/assistantQuery.test.js`**

Cover:
1. Out-of-credits agency fails closed on deterministic query (`الفانل عامل إيه؟`) with `402 insufficient_credits` and 0 credits captured.
2. Chooser `selection` reuses the same `actionId` without `action_id_mismatch` and captures 1 credit total.
3. `POST /api/v1/search/voice` with `actionId` reserves 3 credits once (not 6) and marks transcription `free: true`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --experimental-vm-modules node_modules/jest/bin/jest.js tests/api/assistantQuery.test.js --runInBand`
Expected: FAIL.

- [ ] **Step 3: Wire `api/assistant.js`, `api/search.js`, `services/assistantQuery.js`, and write `request_id` idempotency**

Implement the endpoint wiring and add `request_id` idempotency guards to viewing create/cancel, follow-up completion, assignment, and nudge paths.

- [ ] **Step 4: Run test to verify pass**

Run: `node --experimental-vm-modules node_modules/jest/bin/jest.js tests/api/assistantQuery.test.js --runInBand`
Expected: PASS.

---

### Task 5: Frozen `2026-12-05 12:00 Africa/Cairo` Executable Fixture and Expectation Manifest

**Files:**
- Create: `tests/fixtures/sharedHelperFixture.js`
- Create: `tests/fixtures/sharedHelperManifest.json`
- Test: `tests/unit/shared-helper-fixture.test.js`

**Interfaces:**
- Produces:
  - `seedSharedHelperFixture(pool)` → `{ clock: '2026-12-05T12:00:00+02:00', agencies: { A, B }, actors: { owner, manager, dina, mona, sara, omar, dataEntry, otherBroker }, leads: { 'L-0101'..'L-0111', 'L-0901' }, units: { 'U-0101', 'U-0102', 'U-0901' }, viewings: { 'V-01'..'V-04', 'VC-01' }, stageEvents: { 'NEG-01'..'NEG-03' }, withQueueOverlay() }`
  - `sharedHelperManifest.json`: exact expected IDs, event IDs, totals, and display formats for every Home/dashboard tile and every role-specific `Needs action` row.

- [ ] **Step 1: Write `tests/fixtures/sharedHelperFixture.js` and `tests/fixtures/sharedHelperManifest.json`**

Seed all leads, stages, timestamps, calls, follow-ups, viewings (`V-01`..`V-04`, `VC-01`), negotiation transitions (`NEG-01`..`NEG-03`), units, saved requests, and the `L-0121`/`L-0122` queue overlay using real domain functions (`createListing`, `Leads`, `Viewings`).

- [ ] **Step 2: Write `tests/unit/shared-helper-fixture.test.js` verifying fixture invariants**

Assert: one open follow-up per lead, Cairo boundary cutoffs (`L-0101` Dec 5 00:00 vs. `L-0102` Dec 4 23:59), role/team membership (`Dina` -> `Mona`, `Sara`; `Omar` outside), tenant isolation (`L-0901`, `U-0901`), and pagination (`pageSize = 2`).

- [ ] **Step 3: Run fixture test**

Run: `node --experimental-vm-modules node_modules/jest/bin/jest.js tests/unit/shared-helper-fixture.test.js --runInBand`
Expected: PASS.

---

### Task 6: Mandatory Server Gate (Concurrency, Overspend Prevention, Lost-Reply & Double-Confirm Proofs)

**Files:**
- Create: `tests/api/helperBillingGate.test.js`

**Interfaces:**
- Consumes: `tests/harness/app.js`, `tests/fixtures/sharedHelperFixture.js`, `HelperActions`, `Credits`, `Billing`.

- [ ] **Step 1: Write `tests/api/helperBillingGate.test.js`**

Test all mandatory gate cases:
1. **Concurrent last-credit race (text):** Agency has 1 credit left; two simultaneous `POST /api/v1/assistant/query` calls with distinct `actionId`s → exactly 1 succeeds (1 credit captured), 1 fails with `402 insufficient_credits`, total `usedThisMonth === pool.total`.
2. **Concurrent last-credit race (voice):** Agency has 3 credits left; two simultaneous voice helper requests → exactly 1 succeeds (3 credits captured), 1 fails.
3. **Helper vs. existing paid route race:** Agency has 1 credit left; `POST /api/v1/assistant/query` and `POST /api/v1/leads/:ref/update` (or `/app/ask` / `priceReading`) run concurrently → no overspend above `pool.total`.
4. **Lost reply & double confirmation (text & voice):** Confirming a write command twice concurrently or replaying after a simulated dropped response produces **1 total credit charge**, **1 mutation**, and **1 audit/nudge event**.
5. **Authz revocation before replay & expired late AI:** Revoked broker cannot replay saved `response_json`; expired reservation rejects late AI capture with 0 credits charged.

- [ ] **Step 2: Run the Server Gate and full fast suite**

Run:
`node --experimental-vm-modules node_modules/jest/bin/jest.js tests/api/helperBillingGate.test.js --runInBand`
and `npm run test:fast` inside `WehdatHub-Server`.
Expected: PASS (0 failures).

- [ ] **Step 3: Commit Phase 1 on `fix/drilldown-match`**

```bash
git -C WehdatHub-Server status -sb
```
(Commit per user's instruction when ready.)
