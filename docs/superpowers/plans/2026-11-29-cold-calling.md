# Cold Calling Module & Shared Browser-Grid Import Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the end-to-end Cold Calling workflow (database schema, role-isolated services, browser-grid `.xlsx`/CSV import shared with Lead Import, 1-tap outcomes, atomic Round-Robin conversion, callbacks/reminders, live SSE sync, observability, and Web/Mobile parity including lead source & creator filtering).

**Architecture:** Dedicated `cold_call_sheets` and `cold_call_rows` tables with strict RLS and `agency_id` scoping keep unworked prospect numbers isolated from `leads` and preserve `data_entry` exclusion from CRM Leads. A shared browser-side `.xlsx` + content-aware `peopleGrid.js` pipeline serves both `/app/cold-calls/import` and `/app/leads/import`, while optimistic `version` locking (`409 Conflict` + latest row), `FOR UPDATE` conversion transactions, and Postgres `LISTEN/NOTIFY` (`EventEmitter` fallback under `PGlite`) keep Web and Mobile synchronized in real time.

**Tech Stack:** Node 24, Express 5, Postgres / PGlite (`tests/harness/app.js`), HTML strings + `htmx` 2 + vanilla JS (`xlsxread.js`, `zipread.js`), Jest + `node:test`, React Native 0.88 + TypeScript + `@wehdathub/shared` + React Query + Vitest.

**Spec:** `WehdatHub-Server/docs/superpowers/specs/2026-11-29-cold-calling-design.md`

## Global Constraints

- Multi-tenancy & RLS: every new table has `agency_id`, every query scopes by `agency_id`, and `db/migrations/155_cold_calling.sql` must `ENABLE ROW LEVEL SECURITY` with `REVOKE ALL ON ... FROM anon, authenticated`; never hand-edit `db/schema.sql`, update `ARCHITECTURE_MANIFEST.md`, and run `npm run schema:reference`.
- Separate git repositories: `WehdatHub-Server` and `WehdatHub-App` have separate histories; commit changes inside the repo where each file lives.
- No frontend bundler on Web: use `web/html.js` + `htmx` 2 + vanilla JS/CSS in `web/static/`.
- Feature/segment gating: use `domain/segments.js` (`allows(ws, feature)`) and `lib/entitlements.js` only (`assignLeads` gates teammate assignment & Cold-Call Round-Robin; `leadRules` gates custom routing/SLA on `agency` tier; `dataEntry` gates `data_entry`).
- Zero PII in logs: never log client names or phone numbers in `operation_logs` or stdout; never write uploaded spreadsheets to Render disk (browser parse or in-memory buffers only).
- `data_entry` isolation: `data_entry` never gains access to CRM Leads (`canViewLead` remains `false`), closer names, lead refs, or colleagues' private call notes.
- Parity & guards: register new routes/screens in `lib/navSpec.js`, `docs/app-parity.json`, and `tests/parity/web-app-parity.json`; document any new env vars in `docs/runbook.md`.

## Review Focus

1. **Concurrent double-convert & stale `version` overwrite:** Two callers simultaneously tapping `Add as lead` or updating status on the same `cold_call_rows` row — second caller must receive HTTP `409` with `{ error: "conflict", message, row }` and latest state, never creating two CRM leads.
2. **Headerless or Arabic-Indic `.xlsx` import:** A workbook tab with no header row and Arabic-Indic digits (`٠١٠...`) in mixed columns — `peopleGrid.js` must detect phone/name/notes columns and normalize to `201...` E.164.
3. **`data_entry` post-assignment & SSE leak:** A `data_entry` manager views a sheet they uploaded after a broker adds private notes and converts a row — `data_entry` sees `Converted` + timestamp only, and receives zero `converted_lead_id`, closer name, or broker private note over HTTP or SSE.
4. **PDPL erasure across Cold Call sheets:** Erasing a CRM lead via `services/privacy.js` (`eraseInTx`) when that number also exists on active `cold_call_rows` — matching cold-call rows must be scrubbed and future cold-call imports/conversions of that number must block as `erased_before`.
5. **Cross-sheet duplicate conversion race:** The same phone exists on Sheet A and Sheet B; Sheet A converts it to a CRM lead, then a broker on Sheet B taps `Add as lead` — Sheet B must detect the active CRM lead and transition to `existing_lead` (`Already handled in CRM`) without creating a duplicate lead or leaking the colleague's name.

---

### Task 1: Database Migration 155, Schema Reference, Stages & Bilingual Error Copy (`WehdatHub-Server`)

**Files:**
- Create: `WehdatHub-Server/db/migrations/155_cold_calling.sql`
- Modify: `WehdatHub-Server/ARCHITECTURE_MANIFEST.md`
- Modify: `WehdatHub-Server/SCHEMA_REFERENCE.sql` (generated via `npm run schema:reference`)
- Modify: `WehdatHub-Server/domain/leadStages.js`
- Modify: `WehdatHub-Server/lib/errorText.js`
- Test: `WehdatHub-Server/tests/unit/cold-calling-schema.test.js`

**Interfaces:**
- Produces:
  - Table `cold_call_sheets` (`id, agency_id, title, source_label, created_by_broker_id, default_assignee_id, status, total_rows, version, created_at, updated_at`) with RLS
  - Table `cold_call_rows` (`id, agency_id, sheet_id, row_num, name, phone_e164, phone2_e164, area_or_compound, notes, assigned_broker_id, status, callback_at, callback_reminded_at, last_called_at, last_called_by, converted_lead_id, converted_at, converted_by, version, created_at, updated_at`) with RLS
  - Column `agencies.data_entry_cold_call_manage BOOLEAN NOT NULL DEFAULT false`
  - `Stages.SOURCES` entry `["Cold Call", "مكالمة باردة"]`
  - `ErrorText.of(code, lang)` entries for `cold_call_already_converted`, `cold_call_existing_lead`, `cold_call_invalid_callback`, `cold_call_no_phones`, `cold_call_file_unreadable`, `cold_call_row_forbidden`

- [ ] **Step 1: Write the failing test**

Create `WehdatHub-Server/tests/unit/cold-calling-schema.test.js` testing that:
- `Stages.SOURCES.some(([en]) => en === "Cold Call")` is `true`
- `ErrorText.of(code, "en")` and `ErrorText.of(code, "ar")` return non-null localized strings for all 6 new error codes (`cold_call_already_converted`, `cold_call_existing_lead`, `cold_call_invalid_callback`, `cold_call_no_phones`, `cold_call_file_unreadable`, `cold_call_row_forbidden`) plus existing `conflict` and `erased_before`.
- Against `tests/harness/db.js`, tables `cold_call_sheets`, `cold_call_rows`, and column `agencies.data_entry_cold_call_manage` exist after migrations.

- [ ] **Step 2: Run test to verify it fails**

Run (from `WehdatHub-Server`): `node --experimental-vm-modules node_modules/jest/bin/jest.js tests/unit/cold-calling-schema.test.js --runInBand`
Expected: FAIL (missing migration, `Cold Call` source, and error text keys).

- [ ] **Step 3: Create `db/migrations/155_cold_calling.sql`, update `ARCHITECTURE_MANIFEST.md`, `domain/leadStages.js`, and `lib/errorText.js`**

In `155_cold_calling.sql`:
- `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS data_entry_cold_call_manage BOOLEAN NOT NULL DEFAULT false;`
- Create `cold_call_sheets` and `cold_call_rows` with exact columns, constraints (`CHECK (status IN (...))`), indexes (`cold_call_rows_sheet_idx`, `cold_call_rows_assignee_idx`, `cold_call_rows_phone_idx`, `cold_call_rows_callback_idx`), `ENABLE ROW LEVEL SECURITY`, and `REVOKE ALL ON cold_call_sheets, cold_call_rows FROM anon, authenticated`.
- Add `155_cold_calling.sql` to `ARCHITECTURE_MANIFEST.md` and run `npm run schema:reference`.
- Add `["Cold Call", "مكالمة باردة"]` to `SOURCES` in `domain/leadStages.js` and the 6 AR/EN messages to `T` in `lib/errorText.js`.

- [ ] **Step 4: Run tests to verify pass and guard checks**

Run (from `WehdatHub-Server`):
`node --experimental-vm-modules node_modules/jest/bin/jest.js tests/unit/cold-calling-schema.test.js tests/unit/public-api-lockdown.test.js tests/unit/schema-reference.test.js --runInBand`
Expected: PASS (3 suites pass).

- [ ] **Step 5: Commit**

```bash
cd WehdatHub-Server
git add db/migrations/155_cold_calling.sql ARCHITECTURE_MANIFEST.md SCHEMA_REFERENCE.sql domain/leadStages.js lib/errorText.js tests/unit/cold-calling-schema.test.js
git commit -m "feat(db): add cold calling tables, RLS, source, and error text"
```

---

### Task 2: Authz, Owner Toggle, NavSpec, Entitlements, Notification Kinds & PDPL Scrub (`WehdatHub-Server`)

**Files:**
- Modify: `WehdatHub-Server/lib/authz.js`
- Create: `WehdatHub-Server/services/coldCallScope.js`
- Modify: `WehdatHub-Server/lib/navSpec.js`
- Modify: `WehdatHub-Server/lib/entitlements.js`
- Modify: `WehdatHub-Server/lib/notifications.js`
- Modify: `WehdatHub-Server/services/privacy.js`
- Test: `WehdatHub-Server/tests/unit/cold-calling-authz.test.js`

**Interfaces:**
- Consumes: `agencies.data_entry_cold_call_manage`, `cold_call_sheets`, `cold_call_rows`, `lib/authz.js` helpers (`isManager`, `isAgencyOwner`, `isTeamLead`, `isDataEntry`, `sameAgency`)
- Produces:
  - `Authz.canViewColdCallSheet(broker, sheet, hasAssignedRows = false) -> boolean`
  - `Authz.canManageColdCallSheet(broker, sheet, manageEnabled = false) -> boolean`
  - `Authz.canWorkColdCallRow(broker, row) -> boolean`
  - `Authz.canAssignColdCallRow(broker, row, sheet, manageEnabled = false) -> boolean`
  - `Authz.canViewColdCallNotes(broker, row, sheet) -> boolean`
  - `ColdCallScope.dataEntryManageOn(db, agencyId) -> Promise<boolean>`
  - `ColdCallScope.setDataEntryManage(pool, owner, on) -> Promise<{ ok: true, allowed: boolean } | { ok: false, reason: "not_allowed" }>`
  - `Notifications.KINDS` / `KINDS_BY_ROLE` including `cold_call_assignment` and `cold_call_callback` (with `KINDS_BY_ROLE.data_entry = ["cold_call_assignment", "cold_call_callback"]`)

- [ ] **Step 1: Write the failing test**

Create `WehdatHub-Server/tests/unit/cold-calling-authz.test.js` testing:
- Role matrix for `canViewColdCallSheet`, `canManageColdCallSheet`, `canWorkColdCallRow`, `canAssignColdCallRow`, `canViewColdCallNotes`:
  - `owner`/`manager`: view/manage/work/assign any agency sheet & row.
  - `team_lead`: work/assign rows assigned to self or `row.assignee_team_lead_id === broker.id`.
  - `broker`: view/work only `row.assigned_broker_id === broker.id`, cannot manage/assign.
  - `data_entry`: when `manageEnabled = false`, only work `assigned_broker_id === broker.id`; when `manageEnabled = true`, manage/assign **only** sheets with `sheet.created_by_broker_id === broker.id` until `row.status === "converted"`, and `canViewColdCallNotes` is `false` when `row.assigned_broker_id && row.assigned_broker_id !== broker.id`.
- `ColdCallScope.setDataEntryManage` refuses `manager` and `broker` (`{ ok: false, reason: "not_allowed" }`), succeeds for `owner` (`isAgencyOwner`), writes audit + `operation_logs`.
- `Notifications.kindsFor(dataEntryBroker)` returns `["cold_call_assignment", "cold_call_callback"]` (never CRM lead kinds).
- **Review Focus #4 (PDPL erasure across Cold Call sheets):** `Privacy.eraseInTx` deletes/scrubs matching `phone_e164` / `phone2_e164` rows in `cold_call_rows` for the same agency without touching other agencies.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --experimental-vm-modules node_modules/jest/bin/jest.js tests/unit/cold-calling-authz.test.js --runInBand`
Expected: FAIL (`canWorkColdCallRow` undefined).

- [ ] **Step 3: Implement authz helpers, `services/coldCallScope.js`, `navSpec.js`, `entitlements.js`, `notifications.js`, and PDPL scrub in `services/privacy.js`**

- In `lib/authz.js`: export the 5 Cold Call helpers following `canWorkLead` / `canReassignLead` semantics.
- In `services/coldCallScope.js`: implement `dataEntryManageOn` and `setDataEntryManage` mirroring `services/leadScope.js` (`Audit.recordStrict` + `logOperation`).
- In `lib/navSpec.js`: add `["coldcalls", "مكالمات باردة", "Cold calls", "phone", "clients", [...WORK, "data_entry"], "/app/cold-calls", "ColdCalls"]` (or `"listings"` for `data_entry` drawer grouping while keeping `"leads"` and `"leadimport"` excluded from `data_entry`; verify `nav-spec.test.js` & `nav-segments.test.js`).
- In `lib/entitlements.js`: add `PATHS.assignLeads` patterns for `/cold-calls/:id/assign` and `/cold-calls/rows/:id/assign` on `web` and `api`.
- In `lib/notifications.js`: add `"cold_call_assignment"` and `"cold_call_callback"` to `KINDS`, `KIND_LABELS`, `BASE_KINDS`, and `KINDS_BY_ROLE.data_entry`.
- In `services/privacy.js` (`eraseInTx`): `DELETE FROM cold_call_rows WHERE agency_id = $1 AND (phone_e164 = ANY($2::text[]) OR phone2_e164 = ANY($2::text[]))` (and decrement `total_rows` or keep accurate counts).

- [ ] **Step 4: Run tests to verify pass**

Run: `node --experimental-vm-modules node_modules/jest/bin/jest.js tests/unit/cold-calling-authz.test.js tests/unit/nav-spec.test.js tests/unit/nav-segments.test.js tests/unit/segments-lint.test.js --runInBand`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
cd WehdatHub-Server
git add lib/authz.js services/coldCallScope.js lib/navSpec.js lib/entitlements.js lib/notifications.js services/privacy.js tests/unit/cold-calling-authz.test.js
git commit -m "feat(authz): add cold calling permissions, owner switch, nav, notifications, and PDPL scrub"
```

---

### Task 3: Shared People-Grid Mapper & Lead Import Upgrade (`WehdatHub-Server`)

**Files:**
- Modify: `WehdatHub-Server/domain/leadImport.js`
- Create: `WehdatHub-Server/domain/coldCallImport.js`
- Create: `WehdatHub-Server/lib/peopleGrid.js`
- Create: `WehdatHub-Server/web/static/peopleImport.js`
- Modify: `WehdatHub-Server/services/leadImports.js`
- Modify: `WehdatHub-Server/web/routes/leadImports.js`
- Test: `WehdatHub-Server/tests/unit/people-grid.test.js`
- Test: `WehdatHub-Server/tests/web/lead-import-grid.test.js`

**Interfaces:**
- Consumes: `web/static/xlsxread.js`, `web/static/zipread.js`, `lib/sheets.js`, `domain/phone.js` (`toAsciiDigits`, `normalizeEgypt`), `domain/leadImport.js`
- Produces:
  - `PeopleGrid.planGrid(tabs, { mode: "leads" | "cold_calls", overrides }) -> { rows, mapped, tabs, skippedTabs, rawTabs }`
  - `ColdCallImport.columnFor(header)` & `ColdCallImport.rowToColdCall(cells) -> { name, phones, areaOrCompound, notes, assigned, errors }`
  - `window.PeopleImport` browser helper posting parsed `.xlsx` JSON tabs (up to 60 tabs, 30k workbook rows, 5k batch limit) to `/app/leads/import` and `/app/cold-calls/import`
  - Lead Import route supporting JSON grid submissions + column re-mapping preview while preserving existing CSV uploads & `planLeads` semantics

- [ ] **Step 1: Write the failing tests**

- In `tests/unit/people-grid.test.js`:
  - **Review Focus #2 (Headerless Arabic-Indic `.xlsx`):** Pass a headerless tab with `[["أحمد", "٠١٠١٢٣٤٥٦٧٨", "ميفيدا"], ["منى", "01122223333", "نوتس"]]` -> `PeopleGrid.planGrid` infers `name`, `phone`, `area_or_compound`/`notes` and normalizes `201012345678`.
  - Test vertical merged-cell fill + column override re-mapping (`overrides: { "0": { "2": "notes" } }`).
- In `tests/web/lead-import-grid.test.js`:
  - Submit browser-parsed `tabs` JSON to `POST /app/leads/import`, verify preview lists `new / merge / colleague / erased_before / repeated`, submit column re-mapping override, and apply creating leads + `logOperation` (`lead_import_preview`, `lead_import_apply`).

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --experimental-vm-modules node_modules/jest/bin/jest.js tests/unit/people-grid.test.js tests/web/lead-import-grid.test.js --runInBand`
Expected: FAIL (`lib/peopleGrid` not found).

- [ ] **Step 3: Implement `domain/coldCallImport.js`, `lib/peopleGrid.js`, `web/static/peopleImport.js`, and upgrade `leadImports.js` + `web/routes/leadImports.js`**

- `domain/coldCallImport.js`: reuse `LeadImport.columnFor` + add cold-call area/compound aliases, normalize `phone` / `phone2` via `domain/phone.js`, cap `name` at 60, `area_or_compound` at 120, `notes` at 1000.
- `lib/peopleGrid.js`: mirror `lib/sheetGrid.js` (`HEADER_SCAN = 10`, `MAX_TABS = 60`, `MAX_TOTAL_ROWS = 5000`), detect header row via `columnFor`, fall back to content profiling (phone ratio ≥ 50% of non-blank cells using `Phone.normalizeEgypt(toAsciiDigits(...))`, secondary phone column, short name vs longer notes), and apply user column overrides cleanly.
- `web/static/peopleImport.js`: browser helper wrapping `XlsxRead` + `ZipRead` for `.xlsx` files (while leaving `.csv` as normal form upload) and posting `{ tabs, filename, skippedTabs, ... }` with CSRF token; add interactive column-remap `<select>` controls on preview.
- Upgrade `web/routes/leadImports.js` & `services/leadImports.js` to accept `tabs` JSON + column re-map POST, record `lead_import_preview` / `lead_import_apply` via `logOperation` with timing and counts (zero PII).

- [ ] **Step 4: Run tests to verify pass**

Run: `node --experimental-vm-modules node_modules/jest/bin/jest.js tests/unit/people-grid.test.js tests/web/lead-import-grid.test.js tests/web/unit/leads-import.test.js --runInBand` (or existing lead import tests found under `tests/`).
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
cd WehdatHub-Server
git add domain/leadImport.js domain/coldCallImport.js lib/peopleGrid.js web/static/peopleImport.js services/leadImports.js web/routes/leadImports.js tests/unit/people-grid.test.js tests/web/lead-import-grid.test.js
git commit -m "feat(import): extract shared peopleGrid browser-grid pipeline and upgrade lead import"
```

---

### Task 4: Cold Calling Core Service — Import Plan, Cross-Sheet Highlighting, Outcomes & Atomic Conversion (`WehdatHub-Server`)

**Files:**
- Create: `WehdatHub-Server/services/coldCalls.js`
- Test: `WehdatHub-Server/tests/unit/cold-calling-service.test.js`

**Interfaces:**
- Consumes: `lib/peopleGrid.js`, `domain/coldCallImport.js`, `lib/authz.js`, `services/coldCallScope.js`, `services/leads.js` (`captureLead`, `phoneHash`), `services/leadRules.js` (`nextBroker`, `routingOf`), `lib/notifications.js`, `lib/liveEvents.js` (optional emitter hook / injectable callback for Task 6), `lib/db.js` (`withTransaction`, `logOperation`)
- Produces:
  - `planSheet(pool, actor, table, { title, sourceLabel, defaultAssigneeId, skipExistingLeads = true, skipCrossSheetDupes = false })`
  - `createSheet(pool, actor, plan) -> { sheet, counts }`
  - `listSheets(pool, actor, { status, limit, offset })`
  - `getSheet(pool, actor, sheetId, { status, tab, limit, offset }) -> { sheet, rows, total, counts }` (strips private notes, `converted_lead_id`, closer name for `data_entry`, and masks cross-sheet sheet titles for non-managers)
  - `assignSheet(pool, actor, sheetId, assigneeId, expectedVersion)`
  - `assignRow(pool, actor, rowId, assigneeId, expectedVersion)`
  - `updateRowStatus(pool, actor, rowId, { status, notes, callbackAt, version })`
  - `convertRowToLead(pool, actor, rowId, { name, notes, route, version })`

- [ ] **Step 1: Write the failing test**

Create `WehdatHub-Server/tests/unit/cold-calling-service.test.js` covering:
- `planSheet` + `createSheet`: blocks `erased_before`, skips `repeated`, skips existing CRM `leads` by default (or flags `existing_lead` when `skipExistingLeads: false`), imports & marks cross-sheet matches by default (`crossSheetDupes` count; skips if `skipCrossSheetDupes: true`), logs `cold_call_import_preview` & `cold_call_import_apply` in `operation_logs` with zero phone/name PII.
- `getSheet` cross-sheet badge + privacy: `manager` sees other sheet title + latest status; `broker` / `data_entry` see `{ count, lastStatus }` without other broker names or private notes; `data_entry` never receives `converted_lead_id` or closer name.
- **Review Focus #1 (Optimistic locking & concurrent double-convert):**
  - `updateRowStatus` with stale `version` returns `{ conflict: true, row }`.
  - Concurrent `Promise.all([convertRowToLead(..., version: 1), convertRowToLead(..., version: 1)])` results in exactly 1 `{ outcome: "converted" }` and 1 `{ conflict: true, row }` (only 1 CRM lead created).
- **Review Focus #3 (`data_entry` post-assignment isolation):** `data_entry` uploads a sheet, assigns row to broker, broker adds notes and converts -> `data_entry` still sees `status` before conversion and `"converted"` + `converted_at` after, never seeing notes or lead details.
- **Review Focus #5 (Cross-sheet duplicate conversion):** Same phone in Sheet A and Sheet B; Sheet A converts it -> Sheet B calling `convertRowToLead` marks Sheet B row `existing_lead` (`outcome: "existing_lead"`), creates no second lead.
- Unassigned CRM lead collision -> assigns via Round-Robin (or self) and merges -> `converted`.
- Colleague's assigned CRM lead collision (even by `manager` or `team_lead`) -> marks `existing_lead`, does not merge into colleague's lead.
- `lead_routing.round_robin = false` -> `data_entry` / `route: "round_robin"` conversion creates unassigned CRM lead (`assigned_broker_id = null`) and notifies managers; on `team` tier (`assignLeads` allowed, default unconfigured `round_robin`), Round-Robin assigns an eligible active non-away broker.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --experimental-vm-modules node_modules/jest/bin/jest.js tests/unit/cold-calling-service.test.js --runInBand`
Expected: FAIL (`services/coldCalls` not found).

- [ ] **Step 3: Implement `WehdatHub-Server/services/coldCalls.js`**

Implement all service functions with `withTransaction`, `SELECT ... FOR UPDATE`, `AND version = $N`, `logOperation` telemetry (`total_duration_ms`, `db_ms`, non-PII `metadata`), `Notifications.notifyBroker` (`cold_call_assignment`), and `Leads.captureLead` transactional integration. (Ensure `services/leads.js` `captureLead` accepts an optional existing `client` or transactional helper so `convertRowToLead` runs atomically inside one DB transaction without nested pool deadlocks.)

- [ ] **Step 4: Run test to verify it passes**

Run: `node --experimental-vm-modules node_modules/jest/bin/jest.js tests/unit/cold-calling-service.test.js --runInBand`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
cd WehdatHub-Server
git add services/coldCalls.js services/leads.js tests/unit/cold-calling-service.test.js
git commit -m "feat(cold-calling): add core cold calling service, cross-sheet dedupe, and atomic conversion"
```

---

### Task 5: Lead Attribution, Filter Parity (`source` & `createdBy`), Today Callbacks, Reminders & Dashboard/Sources (`WehdatHub-Server`)

**Files:**
- Modify: `WehdatHub-Server/services/leads.js`
- Modify: `WehdatHub-Server/web/routes/leads.js`
- Modify: `WehdatHub-Server/web/views/leads.js`
- Modify: `WehdatHub-Server/api/leads.js`
- Modify: `WehdatHub-Server/services/today.js`
- Modify: `WehdatHub-Server/api/today.js`
- Modify: `WehdatHub-Server/web/routes/home.js`
- Modify: `WehdatHub-Server/services/followUpReminders.js`
- Modify: `WehdatHub-Server/lib/jobs.js`
- Modify: `WehdatHub-Server/services/dashboards.js`
- Modify: `WehdatHub-Server/web/routes/dashboard.js`
- Modify: `WehdatHub-Server/api/dashboard.js`
- Modify: `WehdatHub-Server/api/settings.js`
- Test: `WehdatHub-Server/tests/api/leads-attribution-filters.test.js`
- Test: `WehdatHub-Server/tests/unit/cold-calling-reminders-today.test.js`

**Interfaces:**
- Consumes: `services/coldCalls.js`, `services/coldCallScope.js`, `lib/authz.js`, `lib/notifications.js`
- Produces:
  - `Leads.listLeads` & `Leads.countTabs` supporting `createdBy` (`l.created_by_broker_id`) and `source`
  - `Leads.distinctSources(pool, agencyId)` combining `Stages.SOURCES`, `IntakeUrls.sourcesFor`, and active `cold_call_sheets.source_label`
  - `leadView` in `api/leads.js` exposing `createdById` and `createdByName`; `GET /api/v1/leads` & `GET /api/v1/leads/counts` accepting `source` & `createdBy`; `GET /api/v1/leads/filters` (or `sources` / `creators` in filter metadata)
  - `Today.build` returning `coldCallCallbacks` (and `counts.coldCallCallbacks`) for all caller roles including `data_entry`
  - `FollowUpReminders.coldCallCallbackSweep(pool, { now })` registered in `lib/jobs.js` (`FOR UPDATE SKIP LOCKED`, `callback_reminded_at`, away-broker fallback to managers)
  - `Dashboards` Cold Call metrics + `POST /app/dashboard/data-entry-cold-call` & `PATCH /api/v1/settings` (`dataEntryColdCallManage`)

- [ ] **Step 1: Write the failing tests**

- In `tests/api/leads-attribution-filters.test.js`:
  - Convert a Cold Call row as `data_entry` (with custom sheet `source_label: "Palm Hills Oct"`) and verify:
    - Web `/app/leads` and API `GET /api/v1/leads` both show `createdByName` (`Added by ...`) and `source: "Palm Hills Oct"`.
    - Filtering by `source=Palm Hills Oct` and `createdBy=<data_entry_id>` returns identical matching leads on both Web (`/app/leads?source=...&createdBy=...`) and API (`/api/v1/leads?source=...&createdBy=...` + `/api/v1/leads/counts`).
    - `data_entry` gets `403` on `/app/leads` and `/api/v1/leads`.
- In `tests/unit/cold-calling-reminders-today.test.js`:
  - Schedule a `call_back` row for `data_entry` and another for an `away` broker -> `Today.build` includes `coldCallCallbacks` for `data_entry` (with `leads` tasks empty); `coldCallCallbackSweep` sends `cold_call_callback` to `data_entry` and escalates the `away` broker's reminder to managers, stamping `callback_reminded_at` so a second sweep sends 0.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --experimental-vm-modules node_modules/jest/bin/jest.js tests/api/leads-attribution-filters.test.js tests/unit/cold-calling-reminders-today.test.js --runInBand`
Expected: FAIL.

- [ ] **Step 3: Implement attribution, Web+API filter parity, Today callbacks, scheduler reminder job, and Dashboard/Settings switch**

Update `services/leads.js`, `web/routes/leads.js`, `web/views/leads.js`, `api/leads.js`, `services/today.js`, `api/today.js`, `web/routes/home.js`, `services/followUpReminders.js`, `lib/jobs.js`, `services/dashboards.js`, `web/routes/dashboard.js`, `api/dashboard.js`, and `api/settings.js`.

- [ ] **Step 4: Run tests to verify pass**

Run: `node --experimental-vm-modules node_modules/jest/bin/jest.js tests/api/leads-attribution-filters.test.js tests/unit/cold-calling-reminders-today.test.js --runInBand`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
cd WehdatHub-Server
git add services/leads.js web/routes/leads.js web/views/leads.js api/leads.js services/today.js api/today.js web/routes/home.js services/followUpReminders.js lib/jobs.js services/dashboards.js web/routes/dashboard.js api/dashboard.js api/settings.js tests/api/leads-attribution-filters.test.js tests/unit/cold-calling-reminders-today.test.js
git commit -m "feat(crm): add lead attribution, Web/API filter parity, Today callbacks, reminders, and dashboard metrics"
```

---

### Task 6: Real-Time SSE (`lib/liveEvents.js`), Web Cold Calls UI, `/api/v1/cold-calls` & Parity (`WehdatHub-Server`)

**Files:**
- Create: `WehdatHub-Server/lib/liveEvents.js`
- Create: `WehdatHub-Server/web/routes/coldCalls.js`
- Create: `WehdatHub-Server/web/views/coldCalls.js`
- Create: `WehdatHub-Server/web/static/coldcalls.js`
- Create: `WehdatHub-Server/api/coldCalls.js`
- Modify: `WehdatHub-Server/services/coldCalls.js` (wire `LiveEvents.publish`)
- Modify: `WehdatHub-Server/services/leads.js` (wire `LiveEvents.publish` on lead create/edit)
- Modify: `WehdatHub-Server/web/index.js`
- Modify: `WehdatHub-Server/api/index.js`
- Modify: `WehdatHub-Server/docs/app-parity.json`
- Modify: `WehdatHub-Server/tests/parity/web-app-parity.json`
- Test: `WehdatHub-Server/tests/web/cold-calls.test.js`
- Test: `WehdatHub-Server/tests/api/cold-calls.test.js`

**Interfaces:**
- Consumes: `services/coldCalls.js`, `lib/peopleGrid.js`, `web/static/peopleImport.js`, `lib/errorText.js`, `lib/entitlements.js`
- Produces:
  - `LiveEvents.publish(pool, { agencyId, topic: "cold_call" | "lead", id, sheetId? })` & `LiveEvents.subscribe(pool, agencyId, topic, handler)`
  - Web routes mounted at `/app/cold-calls`:
    - `GET /cold-calls`, `GET /cold-calls/import`, `POST /cold-calls/import`, `GET /cold-calls/import/:id`, `POST /cold-calls/import/:id/apply`
    - `GET /cold-calls/stream`, `GET /cold-calls/:id`
    - `POST /cold-calls/:id/assign`, `POST /cold-calls/rows/:id/assign`, `POST /cold-calls/rows/:id/status`, `POST /cold-calls/rows/:id/convert`
  - Web SSE endpoint `GET /app/leads/stream`
  - API routes mounted at `/api/v1/cold-calls`:
    - `GET /sheets`, `GET /sheets/:id/rows`, `POST /sheets/:id/assign`, `POST /rows/:id/assign`, `POST /rows/:id/status`, `POST /rows/:id/convert`

- [ ] **Step 1: Write the failing tests**

- In `tests/web/cold-calls.test.js`:
  - Upload/preview/apply `.xlsx` grid payload at `/app/cold-calls/import`, assign sheet/row, tap `call_back` with future Cairo time, verify `409` returns updated state + bilingual `ErrorText` message, verify `data_entry` SSE stream filtering (never leaks `converted_lead_id`, closer name, or broker private notes), verify `cold_call_stream_error` / `operation_logs` logging.
- In `tests/api/cold-calls.test.js`:
  - Test all `/api/v1/cold-calls/*` endpoints, `409` payload `{ error: "conflict", message, row }`, `assignLeads` entitlement check on non-`data_entry` Round-Robin/assignment, and `data_entry` zero access to `/api/v1/leads`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --experimental-vm-modules node_modules/jest/bin/jest.js tests/web/cold-calls.test.js tests/api/cold-calls.test.js --runInBand`
Expected: FAIL.

- [ ] **Step 3: Implement `lib/liveEvents.js`, Web routes/views/JS, `/api/v1/cold-calls`, and parity manifests**

- `lib/liveEvents.js`: use a dedicated `pg` listener client (`LISTEN wh_live`) when `pool` supports native Postgres events; automatically fall back to process-local `EventEmitter` when `PGlite` or mocked pools are used; emit lightweight `{ agencyId, topic, id, sheetId }` IDs only (never PII) and re-query through `authz` before pushing to each SSE subscriber.
- `web/routes/coldCalls.js`, `web/views/coldCalls.js`, `web/static/coldcalls.js`: server-rendered HTML + `htmx` + `EventSource` client for live row swaps and `409` conflict self-healing, plus `/app/leads/stream` listener on `/app/leads`.
- `api/coldCalls.js`: JSON endpoints matching Web rules and returning `lib/errorText.js` messages automatically via `api/index.js` `withMessages()`.
- Update `docs/app-parity.json` (`"coldCalls.js": { "app": "ColdCalls" }`) and `tests/parity/web-app-parity.json` (`/cold-calls`, `/cold-calls/:id`, `/cold-calls/import` as `web-only: cold call sheet imports`, `/cold-calls/stream` as `web-only: live SSE stream`).

- [ ] **Step 4: Run tests + full server fast/parity/ci suite**

Run (from `WehdatHub-Server`):
`node --experimental-vm-modules node_modules/jest/bin/jest.js tests/web/cold-calls.test.js tests/api/cold-calls.test.js tests/parity/web-app-parity.test.js tests/unit/docs.test.js --runInBand`
Then run `npm run test:fast` (and `npm run test:ci` before finishing server repo).
Expected: PASS across all suites.

- [ ] **Step 5: Commit**

```bash
cd WehdatHub-Server
git add lib/liveEvents.js web/routes/coldCalls.js web/views/coldCalls.js web/static/coldcalls.js api/coldCalls.js services/coldCalls.js services/leads.js web/index.js api/index.js docs/app-parity.json tests/parity/web-app-parity.json tests/web/cold-calls.test.js tests/api/cold-calls.test.js
git commit -m "feat(cold-calling): add live SSE sync, web UI, /api/v1/cold-calls, and parity checks"
```

---

### Task 7: Shared TypeScript Client & Lead Filter Types (`WehdatHub-App/packages/shared`)

**Files:**
- Modify: `WehdatHub-App/packages/shared/src/api.ts`
- Modify: `WehdatHub-App/packages/shared/src/index.ts`
- Modify: `WehdatHub-App/packages/shared/src/api.test.ts`

**Interfaces:**
- Consumes: `/api/v1/cold-calls/*`, `/api/v1/leads`, `/api/v1/today`
- Produces:
  - Types: `ColdCallStatus`, `ColdCallSheet`, `ColdCallRow`, `ColdCallSheetPage`, `ColdCallCallbackTask`, updated `ApiLead` (`createdById`, `createdByName`), updated `TodayData` (`coldCallCallbacks`)
  - Client methods: `api.coldCallSheets`, `api.coldCallRows`, `api.assignColdCallSheet`, `api.assignColdCallRow`, `api.updateColdCallStatus`, `api.convertColdCallRow`
  - Updated `api.leads` / `api.leadCounts` query params (`source?: string`, `createdBy?: string`)

- [ ] **Step 1: Write the failing test**

In `WehdatHub-App/packages/shared/src/api.test.ts`:
- Assert `api.leads({ source: 'Cold Call', createdBy: 'broker-1' })` encodes `?source=Cold+Call&createdBy=broker-1`.
- Assert `api.updateColdCallStatus` and `api.convertColdCallRow` send `version`, handle `409` conflict response payload cleanly, and parse `ColdCallRow`.

- [ ] **Step 2: Run test to verify it fails**

Run (from `WehdatHub-App`): `pnpm --filter @wehdathub/shared test`
Expected: FAIL.

- [ ] **Step 3: Implement shared types & API methods in `packages/shared/src/api.ts` and `index.ts`**

Add Cold Call types/endpoints, `source` & `createdBy` filter params, and `createdById` / `createdByName` on `ApiLead`.

- [ ] **Step 4: Run tests & typecheck**

Run (from `WehdatHub-App`): `pnpm --filter @wehdathub/shared test && pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
cd WehdatHub-App
git add packages/shared/src/api.ts packages/shared/src/index.ts packages/shared/src/api.test.ts
git commit -m "feat(shared): add cold calling API client and lead source/creator filters"
```

---

### Task 8: Mobile Cold Calls Screens, Today Callbacks, Attribution & Lead Filter Parity (`WehdatHub-App/apps/mobile`)

**Files:**
- Create: `WehdatHub-App/apps/mobile/src/screens/ColdCallsScreen.tsx`
- Create: `WehdatHub-App/apps/mobile/src/screens/ColdCallSheetScreen.tsx`
- Modify: `WehdatHub-App/apps/mobile/src/navigation.tsx`
- Modify: `WehdatHub-App/apps/mobile/src/screens/LeadsScreen.tsx`
- Modify: `WehdatHub-App/apps/mobile/src/screens/LeadScreen.tsx`
- Modify: `WehdatHub-App/apps/mobile/src/components/TodayCards.tsx`
- Modify: `WehdatHub-App/apps/mobile/src/components/TodayDetails.tsx`
- Modify: `WehdatHub-App/apps/mobile/src/screens/UnitsScreen.tsx` (show `data_entry` Cold Call callbacks strip if present)
- Modify: `WehdatHub-App/apps/mobile/src/screens/SettingsHubScreen.tsx` (owner toggle for `dataEntryColdCallManage`)
- Modify: `WehdatHub-App/apps/mobile/src/i18n.ts`
- Test: `WehdatHub-App/apps/mobile/__tests__/coldCalls.test.tsx` (or Jest unit test following `apps/mobile/__tests__/`)

**Interfaces:**
- Consumes: `@wehdathub/shared` Cold Call & Lead APIs, `useRights()`, `ChoiceSheet`, `Toast`, `useTheme()`
- Produces:
  - Stack routes `ColdCalls` and `ColdCallSheet: { id: string; title?: string }` in `RootStackParams` & `navigation.tsx`
  - 1-tap outcome buttons, callback date/time picker, cross-sheet badge (`In N sheets · Last: ...`), sheet/row assignment picker, **Add as lead** modal (`Keep for me` / `Round-Robin` toggle; `data_entry` always Round-Robin), and `409` conflict cache refresh
  - `LeadsScreen` `source` & `createdBy` filter chips/pickers matching Web; `LeadScreen` displaying `"Added by [Name] · Source"`

- [ ] **Step 1: Write the failing test**

In `WehdatHub-App/apps/mobile/__tests__/coldCalls.test.ts`:
- Test `data_entry` role hides CRM Lead navigation/Keep-for-me option and always passes `route: 'round_robin'`.
- Test `409` conflict handler updates cached row state with server's latest row and surfaces localized `message`.
- Test `LeadsScreen` filter state builds `{ source, createdBy }` query keys matching `api.leads`.

- [ ] **Step 2: Run test to verify it fails**

Run (from `WehdatHub-App`): `pnpm --filter @wehdathub/mobile test` (or `cd apps/mobile && pnpm exec jest __tests__/coldCalls.test.ts`).
Expected: FAIL.

- [ ] **Step 3: Implement Mobile screens, navigation, Today callbacks, Settings toggle, Lead attribution & filter parity, and i18n**

- Build `ColdCallsScreen.tsx` & `ColdCallSheetScreen.tsx` using `@wehdathub/shared` tokens, `FlashList`, React Query invalidation (`coldCalls`, `leads`, `today`, `dashboard`), and `409` conflict cache replacement.
- Register `ColdCalls` and `ColdCallSheet` in `navigation.tsx` (`lazyScreens` + `RootStackParams`).
- Update `LeadsScreen.tsx` & `LeadScreen.tsx` with `source` + `createdBy` filters and `"Added by [Name] · Source"` attribution.
- Update `TodayCards.tsx` / `TodayDetails.tsx` / `UnitsScreen.tsx` for Cold Call callbacks and `SettingsHubScreen.tsx` for the owner-only `dataEntryColdCallManage` toggle.
- Add bilingual AR/EN strings in `i18n.ts`.

- [ ] **Step 4: Run full Mobile checks**

Run (from `WehdatHub-App`): `pnpm typecheck && pnpm lint && pnpm test`
Expected: PASS (0 type errors, 0 lint errors, all unit tests green).

- [ ] **Step 5: Commit**

```bash
cd WehdatHub-App
git add apps/mobile/src/screens/ColdCallsScreen.tsx apps/mobile/src/screens/ColdCallSheetScreen.tsx apps/mobile/src/navigation.tsx apps/mobile/src/screens/LeadsScreen.tsx apps/mobile/src/screens/LeadScreen.tsx apps/mobile/src/components/TodayCards.tsx apps/mobile/src/components/TodayDetails.tsx apps/mobile/src/screens/UnitsScreen.tsx apps/mobile/src/screens/SettingsHubScreen.tsx apps/mobile/src/i18n.ts apps/mobile/__tests__/coldCalls.test.ts
git commit -m "feat(mobile): add cold calls screens, today callbacks, attribution, and lead filters"
```

---

### Self-Review Checklist (Verified Against Spec)

1. **Spec coverage:** All spec sections (`5.1` schema & RLS, `5.2` role matrix & PDPL scrub, `5.3` shared browser-grid import + cross-sheet highlight, `5.4` 1-tap outcomes, callbacks on Today/reminders, notifications for `data_entry`, atomic conversion + Round-Robin rules, attribution & Web/Mobile filter parity, `5.5` `409` locking + SSE + Dashboard/Sources + `operation_logs` + `lib/errorText.js`) map 1:1 to Tasks 1–8.
2. **Type & interface consistency:** Column names (`data_entry_cold_call_manage`, `source_label`, `callback_reminded_at`), authz helpers (`canWorkColdCallRow`, `canManageColdCallSheet`), notification kinds (`cold_call_assignment`, `cold_call_callback`), and API fields (`createdById`, `createdByName`, `source`, `createdBy`) match across Server, Shared, and Mobile tasks.
3. **Review Focus coverage:** Every item in Review Focus (#1–#5) has an explicit failing-first test in Tasks 2, 3, and 4.
