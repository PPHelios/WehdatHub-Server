# Cold Calling Module & Shared Browser-Grid Import Design

**Date:** 2026-11-29  
**Repositories:** `WehdatHub-Server` (schema, services, authz, web, `/api/v1`, SSE) + `WehdatHub-App` (`@wehdathub/shared` + mobile Cold Calls & Leads screens)  
**Status:** Updated with design decisions (ready for final approval before implementation plan)

---

## 1. Intent & Why

Add a **Cold Calling** workflow without VoIP/telephony integration as a fast commercial stepping stone matching WhispyRAI's core call-sheet workflow while preserving WehdatHub's strict multi-tenant security, PDPL privacy, and role separation:

- Managers/Owners upload prospect number sheets, organize them by sheet/campaign, and assign whole sheets or individual rows to brokers or `data_entry` callers (plus an owner-only agency switch enabling `data_entry` to upload and manage their own Cold Call sheets).
- Callers log WhispyRAI-style 1-tap outcomes (`Unworked`, `No answer`, `Call back later`, `Not interested`, `Wrong number`) and convert interested prospects via **Add as lead**:
  - `broker` (and `team_lead` / `manager`) defaults to **Keep for me**, with an optional **Send to round-robin** toggle.
  - `data_entry` defaults to **Round-Robin** closer assignment and remains strictly blocked from viewing/editing CRM Leads.
  - Every converted lead records `source` (`Cold Call` or sheet `source_label`) and `created_by_broker_id` (sender), surfaced and filterable across Web and Mobile for everyone permitted to view that lead.
- All status updates, assignments, and conversions reflect immediately across open sessions and surfaces without stale overwrites (`version` conflict locking + real-time sync).
- Both Cold Calling import and existing Lead Import (`/app/leads/import`) share the enhanced browser-side `.xlsx` / grid parsing pipeline built for Units Import (`xlsxread.js` + `sheetGrid.js` patterns).
- Full operational observability (`operation_logs` with zero PII) and clear bilingual Arabic/English error handling (`lib/errorText.js`) ship as first-class parts of the feature.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
1. **Sheet Upload & Browser-Grid Upgrade:** Share the browser-side multi-tab `.xlsx` parser (`web/static/xlsxread.js` + `zipread.js`) and content-aware grid profiler (`lib/sheetGrid.js` pattern: multi-tab support, vertical merged-cell fill, content-based phone/name/column detection, interactive column re-mapping) across both **Cold Call Import** and **Lead Import**.
2. **Role-Separated Sheet & Row Operations:** Enforce strict role boundaries across Web, `/api/v1`, and Mobile App.
3. **1-Tap Calling, Callbacks & Atomic Lead Conversion:** Fast row dispositioning, `call_back` reminders + Today integration, cross-sheet duplicate highlighting, and transactional `Add as lead` conversion with automatic round-robin routing, SLA deadline (`response_due_at`), notifications, and attribution (`source` + `created_by_broker_id`).
4. **Concurrency Safety, Instant Sync & Lead Filter Parity:** Optimistic `version` locking (`409 Conflict` + latest row payload), atomic double-conversion prevention, sub-second SSE updates on open browser views alongside `/api/v1` and Dashboard/Sources updates, and identical `source` + `createdBy` (`Added by`) lead filters on Web and Mobile.
5. **Observability & Clear Error UX:** Track adoption, usage, conversion performance, and failures in `operation_logs` (no PII), and surface clear bilingual AR/EN error messages for every failure mode.

### Non-Goals
- No VoIP, SIP, WebRTC dialer, auto-dialer, or call-recording integration.
- No automated WhatsApp bulk campaigns or cold SMS blasting from cold-call sheets.
- No changes to `data_entry`'s exclusion from CRM Leads, Deals, Leases, or Portfolio.

### Anti-Goals
- **Never store unworked cold-call rows in `leads`:** Pollutes `L-XXXX` refs, SLA timers, `brokers_see_all_leads`, `match_sweep`, and `lead_sources` counts, and weakens `data_entry` isolation.
- **Never leak colleague leads or broker notes:** If a cold-call phone already belongs to a colleague's CRM lead, another sheet, or was PDPL-erased, never reveal the colleague's name, lead ref, or private notes.
- **Never log client names or phone numbers** in `operation_logs` or server stdout (PDPL compliance).
- **Never write uploaded files to Render disk**; parse in-browser or in-memory buffers only.

---

## 3. Architectural Constraints (Repo Rules)

- **Multi-tenancy & RLS:** Every table has `agency_id`, every query scopes by `agency_id`, and `db/migrations/155_cold_calling.sql` must `ENABLE ROW LEVEL SECURITY` with no `anon`/`authenticated` grants (`public-api-lockdown.test.js`). Update `ARCHITECTURE_MANIFEST.md` and run `npm run schema:reference`.
- **No Frontend Bundler:** Web UI uses `web/html.js` + `htmx` 2 + vanilla JS/CSS in `web/static/`.
- **Navigation, Segments & Parity:** Register all routes/screens in `lib/navSpec.js`, `lib/entitlements.js`, `docs/app-parity.json`, and `tests/parity/web-app-parity.json`. Cold Calling works across tiers (with teammate assignment & Cold-Call Round-Robin gated by `assignLeads`, `leadRules` gating custom routing/SLA on `agency` tier, and `dataEntry` gating `data_entry` as today).
- **Testing & Harness:** Integration tests run against in-process `PGlite` (`tests/harness/app.js`). Real-time SSE/event broadcasting must work both with Postgres `LISTEN/NOTIFY` in production and an in-process `EventEmitter` fallback when running under `PGlite`.

---

## 4. Approaches Considered

| Approach | Summary | Trade-offs | Decision |
| :--- | :--- | :--- | :--- |
| **1. Dedicated Tables + Shared Browser-Grid + Live SSE Sync** | Separate `cold_call_sheets` / `cold_call_rows` tables with RLS, shared `xlsxread.js` + `sheetGrid`-style parser for Cold Calls & Lead Import, `version` locking (`409`), and SSE + `/api/v1` + Mobile UI. | Medium multi-surface project (migration + Web + API + Mobile + parity), but cleanest data model, airtight `data_entry` privacy, and instant sync. | **Chosen** |
| **2. Phased Split (Web/Polling First, Mobile/SSE Later)** | Same clean tables & parser, deferring SSE and React Native screens to Phase 2. | Faster initial Web launch, but fails "reflect everywhere immediately" across Mobile and concurrent Web tabs at launch. | Rejected |
| **3. Store Cold Calls in `leads` (`stage = 'cold'`)** | Reuse `leads` table and filter out cold rows from lead views and `data_entry`. | Fewer tables, but pollutes `L-XXXX` refs/metrics/SLA and risks accidental CRM lead exposure to `data_entry`. | Rejected |

---

## 5. System Design (Chosen Approach)

### 5.1 Database Schema (`db/migrations/155_cold_calling.sql`)

1. **Agency Toggle on `agencies`:**
   - `data_entry_cold_call_manage BOOLEAN NOT NULL DEFAULT false` (owner-only toggle via `isAgencyOwner`, matching `brokers_see_all_leads`, `data_entry_owners`, and `brokers_edit_colleague_units`; audited via `Audit.recordStrict` + `logOperation`).
2. **`cold_call_sheets`:**
   - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
   - `agency_id uuid NOT NULL REFERENCES agencies(id) ON DELETE CASCADE`
   - `title text NOT NULL` (max 120 chars; e.g., file/campaign name)
   - `source_label text NOT NULL DEFAULT 'Cold Call'` (max 60 chars; carried onto converted leads as `source`, e.g., `'Cold Call'` or custom sheet/campaign label)
   - `created_by_broker_id uuid REFERENCES brokers(id) ON DELETE SET NULL`
   - `default_assignee_id uuid REFERENCES brokers(id) ON DELETE SET NULL`
   - `status text NOT NULL DEFAULT 'active'` (`'active' | 'archived'`)
   - `total_rows integer NOT NULL DEFAULT 0`
   - `version integer NOT NULL DEFAULT 1`
   - `created_at timestamptz NOT NULL DEFAULT now()`, `updated_at timestamptz NOT NULL DEFAULT now()`
3. **`cold_call_rows`:**
   - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
   - `agency_id uuid NOT NULL REFERENCES agencies(id) ON DELETE CASCADE`
   - `sheet_id uuid NOT NULL REFERENCES cold_call_sheets(id) ON DELETE CASCADE`
   - `row_num integer NOT NULL`
   - `name text` (nullable, max 60 chars)
   - `phone_e164 text NOT NULL`
   - `phone2_e164 text` (nullable)
   - `area_or_compound text` (nullable, max 120 chars)
   - `notes text` (nullable, max 1000 chars)
   - `assigned_broker_id uuid REFERENCES brokers(id) ON DELETE SET NULL`
   - `status text NOT NULL DEFAULT 'unworked'` (`'unworked' | 'no_answer' | 'call_back' | 'not_interested' | 'wrong_number' | 'existing_lead' | 'converted'`)
   - `callback_at timestamptz` (nullable)
   - `callback_reminded_at timestamptz` (nullable; stamped by reminder scheduler with `FOR UPDATE SKIP LOCKED`)
   - `last_called_at timestamptz`
   - `last_called_by uuid REFERENCES brokers(id) ON DELETE SET NULL`
   - `converted_lead_id uuid REFERENCES leads(id) ON DELETE SET NULL`
   - `converted_at timestamptz`
   - `converted_by uuid REFERENCES brokers(id) ON DELETE SET NULL`
   - `version integer NOT NULL DEFAULT 1`
   - `created_at timestamptz NOT NULL DEFAULT now()`, `updated_at timestamptz NOT NULL DEFAULT now()`
4. **Indexes & Constraints:**
   - `CREATE INDEX cold_call_rows_sheet_idx ON cold_call_rows (agency_id, sheet_id, status, row_num);`
   - `CREATE INDEX cold_call_rows_assignee_idx ON cold_call_rows (agency_id, assigned_broker_id, status);`
   - `CREATE INDEX cold_call_rows_phone_idx ON cold_call_rows (agency_id, phone_e164);`
   - `CREATE INDEX cold_call_rows_callback_idx ON cold_call_rows (agency_id, status, callback_at) WHERE status = 'call_back' AND callback_at IS NOT NULL;`
   - `ENABLE ROW LEVEL SECURITY` on both `cold_call_sheets` and `cold_call_rows` with `REVOKE ALL ON ... FROM anon, authenticated`.

---

### 5.2 Role Separation, Security & Privacy (`lib/authz.js` & `lib/navSpec.js`)

| Role | View Sheets & Rows | Upload & Organize Sheets | Assign / Reassign | Convert (`Add as lead`) | Post-Conversion Visibility |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`owner` / `manager`** | All agency sheets & rows | Yes | Whole sheet or per row | Defaults to **Keep for me** (optional Round-Robin if `assignLeads` allowed) | Full CRM Lead access |
| **`team_lead`** | Own rows + rows assigned to brokers in their pod (`team_lead_id = actor.id`) | No | Rows within their pod (or return to unassigned) | Defaults to **Keep for me** (optional Round-Robin) | Pod CRM Lead access |
| **`broker`** | **Only** rows where `assigned_broker_id = actor.id` (never colleagues' or unassigned pool rows) | No | No | Defaults to **Keep for me** (optional Round-Robin if `assignLeads` allowed) | Sees own lead (or team leads if `brokers_see_all_leads` is on) |
| **`data_entry`** | Rows where `assigned_broker_id = actor.id`; if `data_entry_cold_call_manage = true`, also **sheets they uploaded themselves** (`created_by_broker_id = actor.id`), including row call status after broker assignment | Only when `agencies.data_entry_cold_call_manage = true` | On **sheets they uploaded** when `data_entry_cold_call_manage = true` (can reassign un-converted rows; cannot see broker-written private notes) | **Always Round-Robin** (no Keep-for-me option) | Sees **only** `"Converted"` + timestamp on the cold-call row; **zero access** to CRM Leads (`canViewLead` remains `false`), closer name, or lead ref |

- **`canWorkColdCallRow(actor, row)`** mirrors `canWorkLead` (`owner`/`manager` work any agency row, `team_lead` works own + pod rows, `broker`/`data_entry` work only rows assigned to them).
- **PDPL Erasure (`services/privacy.js`):** `eraseInTx` also deletes/scrubs matching phone numbers in `cold_call_rows` for that agency so erased clients never linger in cold-call sheets.
- **Nav Placement (`lib/navSpec.js`):** Add `"coldcalls"` item (`ar: "مكالمات باردة"`, `en: "Cold calls"`, `web: "/app/cold-calls"`, `app: "ColdCalls"`, `roles: [...WORK, "data_entry"]`) under `clients` (or `listings` for `data_entry` drawer) and include in `data_entry` More/menu without exposing `"leads"` or `"leadimport"` to `data_entry`.

---

### 5.3 Shared Browser-Grid Import Pipeline (Cold Calling + Lead Import Upgrade)

Upload `.xlsx` / `.csv` sheets on **Web** (matching `/app/import` & `/app/leads/import`; Mobile focuses on viewing, calling, assigning, and converting):

1. **Client-Side (`web/static/xlsxread.js` + `zipread.js` + shared sheet-upload helper):**
   - Browser parses `.xlsx` workbooks tab-by-tab (up to 60 visible tabs, 30,000 rows total, `fillMergedDown` for vertical merges) and sends compact JSON tab grids to the server; `.csv` files continue through `lib/sheets.js` (`csvGrid`) for UTF-8/UTF-16/Windows-1256 support.
   - Supports **whole-sheet assignee** selection on upload as well as a per-row `Assigned to` column.
2. **Server-Side People-Grid Mapper (`lib/peopleGrid.js` + `domain/leadImport.js` / `domain/coldCallImport.js`):**
   - Scans all visible tabs (`max 5,000 rows` per apply batch).
   - Uses header matching first (`LeadImport.columnFor` extended with cold-call aliases like `area/compound`), then falls back to **content-based column profiling** (reusing `sheetGrid.js`'s `phone` profiler + Arabic-Indic digit normalization `toAsciiDigits`, detecting `phone`, `phone2`, `name`, `notes`, `assigned` even in headerless sheets).
   - Supports interactive **column re-mapping** on the preview screen (identical UX to `importEditor` / raw-tab overrides in `web/routes/imports.js`) before committing.
3. **Preview, Cross-Sheet Duplicates & Privacy Checks (Before Saving):**
   - **PDPL Erasure Check:** Numbers matching `lead_erasures` (`Leads.phoneHash`) are blocked/counted as `erased_before` and never inserted.
   - **In-File Dedupe:** Duplicate phone rows within the uploaded file are marked `repeated` and skipped.
   - **Existing CRM Lead Check (Cold Call Import):** Checks `leads.phones` for agency matches, shows them in the preview count, and **skips them by default** (with an opt-in checkbox to import them flagged as terminal `existing_lead`, never exposing colleague names or lead details).
   - **Cross-Sheet Duplicate Check & Highlighting:** Checks active `cold_call_rows` on other agency sheets. Preview shows a *"Already in another sheet (N)"* warning group and **imports & highlights** them by default (with an opt-in checkbox to *Skip numbers already in active sheets*). In sheet views (Web & Mobile), duplicate numbers display an `"In N sheets · Last: <status>"` badge (`owner`/`manager` see the other sheet title + status; `broker`/`data_entry` see the neutral badge + latest status without colleague names or private notes).
   - **Lead Import (`/app/leads/import`):** Upgraded to use this exact browser-grid + preview + override pipeline while preserving its `new / merge / colleague / erased_before / repeated / invalid` semantics.

---

### 5.4 Quick Call Outcomes, Callbacks, Notifications & Atomic "Add as Lead"

1. **1-Tap Quick Statuses (`POST /app/cold-calls/rows/:id/status` & `POST /api/v1/cold-calls/rows/:id/status`):**
   - Allowed statuses: `unworked`, `no_answer`, `call_back`, `not_interested`, `wrong_number`. (`existing_lead` and `converted` are terminal and refuse status overwrites with `409`.)
   - Every update sends `version` (and optional `notes` / `callback_at` Cairo timestamp; `callback_at` is required and must be a valid future/scheduled timestamp when status is `call_back`), checks `canWorkColdCallRow(actor, row)`, increments `version`, stamps `last_called_at = now()` and `last_called_by = actor.id`, and emits an instant update event.
2. **Callbacks on Today & Reminders (`services/today.js`, `services/followUpReminders.js`, `lib/notifications.js`):**
   - **Today:** Due and overdue `call_back` rows assigned to the viewer appear in a dedicated **Cold Call callbacks** section/count on Today (Web & `/api/v1/today` + Mobile), visually separated from CRM Leads so `data_entry` sees their callbacks without seeing Leads.
   - **Notifications & Reminders:** Add dedicated Cold Call notification kinds (`cold_call_assignment`, `cold_call_callback`) to `lib/notifications.js`, enabled for all caller roles **including `data_entry`** (`KINDS_BY_ROLE.data_entry`), while keeping all CRM Lead kinds strictly excluded from `data_entry`. A scheduler pass claims due `call_back` rows (`FOR UPDATE SKIP LOCKED`, stamping `callback_reminded_at`) and notifies the assignee (or managers if the assignee is away). Assigning a sheet or row sends a `cold_call_assignment` alert.
3. **Atomic Conversion (`POST /app/cold-calls/rows/:id/convert` & `POST /api/v1/cold-calls/rows/:id/convert`):**
   - Runs inside `withTransaction(pool, ...)`:
     1. `SELECT ... FROM cold_call_rows WHERE id = $1 AND agency_id = $2 FOR UPDATE`.
     2. Verify `canWorkColdCallRow(actor, row)`.
     3. Verify `row.version === expectedVersion` and `row.status` is not terminal (`converted` or `existing_lead`); otherwise return `409` with the latest row state.
     4. Verify phone is not in `lead_erasures` (never bypassed on cold calls → return `409` `erased_before`).
     5. **Check existing CRM Lead (`leads.phones && ... FOR UPDATE`):**
        - If an existing CRM lead is **already assigned to a colleague** (`assigned_broker_id IS NOT NULL && assigned_broker_id !== actor.id`): treat **uniformly as `existing_lead`** across all roles (including `manager` / `team_lead`), mark `cold_call_rows.status = 'existing_lead'` (`version + 1`), log/alert managers if appropriate, and return a neutral `existing_lead` notice (*"Already handled in CRM"*—never merging into a colleague's active lead or exposing colleague/lead details).
        - If an existing CRM lead is **unassigned (`assigned_broker_id IS NULL`)** or already belongs to `actor.id`: assign it (via Round-Robin or Keep-for-me when unassigned), merge cold-call source/notes/phone2, and mark the cold-call row **`converted`** (`converted_lead_id = lead.id`).
     6. **Determine `assignTo` for new (or unassigned-merged) lead:**
        - If `actor` is `data_entry`, OR (`broker`/`team_lead`/`manager` selected `route = 'round_robin'` and `assignLeads` is allowed): call `LeadRules.nextBroker(client, agencyId, { advance: true, now })`. If `lead_routing.round_robin` is explicitly `false` (OFF) or no eligible active non-away broker exists, `assignTo = null` (creates an unassigned lead and notifies managers).
        - Otherwise (`broker`/`team_lead`/`manager` default): `assignTo = actor.id`.
     7. Call `Leads.captureLead` (transactional path using `client`) with `phones`, `name`, `source: sheet.source_label || "Cold Call"`, combined `notes`, `lawfulBasis: "client_request"`, `assignTo`, and `createdByBrokerId: actor.id`.
     8. Emit real-time `cold_call_updated` + `lead_updated` events, cross-flag any matching phone rows on other active sheets as blocked from duplicate conversion, and send assignment notification to the routed closer (if `assignTo && assignTo !== actor.id`, starting `response_due_at` SLA countdown automatically).
4. **Lead Attribution Display & Filter Parity (Web + `/api/v1` + Mobile):**
   - Extend `LEAD_COLS` in `services/leads.js` with `c.name AS creator_name` (`LEFT JOIN brokers c ON c.id = l.created_by_broker_id AND c.agency_id = l.agency_id`), and expose `createdById` / `createdByName` in `api/leads.js` `leadView` and Web/Mobile lead views (*"Added by [Name] · Source"*).
   - Add `["Cold Call", "مكالمة باردة"]` to `domain/leadStages.js` `SOURCES`.
   - **Identical Filters on Web (`/app/leads`) & Mobile (`/api/v1/leads` + `LeadsScreen`):**
     - `source`: dropdown includes built-in `Stages.SOURCES`, `IntakeUrls.sourcesFor`, and distinct active `cold_call_sheets.source_label` values (supporting filtering by `"Cold Call"` or any custom sheet source).
     - `createdBy` (`"Added by"`): filter `l.created_by_broker_id = $N` (restricted to authorized viewers/managers/team leads within lead visibility rules; `data_entry` still has zero access to `/leads`).

---

### 5.5 Instant Reflection, Concurrency Protection & Observability

1. **Optimistic Locking (`409`):**
   - Every Cold Call row action (status tap, note/callback edit, row assignment, `Add as lead`) and every Lead edit passes `version`.
   - `UPDATE ... WHERE id = $1 AND agency_id = $2 AND version = $3 RETURNING *`.
   - On `0` rows updated: load current row, return HTTP `409` with `{ error: "conflict", message, row }` so the client immediately renders the updated status/assignee/version instead of silently overwriting a colleague's change.
2. **Real-Time Broadcast (`lib/liveEvents.js`):**
   - Lightweight agency-scoped event broadcaster: uses Postgres `LISTEN/NOTIFY` on channel `wh_live` across server instances (falling back automatically to in-process `EventEmitter` when `LISTEN` is unsupported, e.g., `PGlite` tests).
   - Authenticated SSE endpoints:
     - `GET /app/cold-calls/stream?sheetId=...` — streams filtered row/sheet updates only for rows the connected user's role may view (`data_entry` never receives `converted_lead_id`, closer name, or colleague private notes).
     - `GET /app/leads/stream` — streams filtered lead updates (`canViewLead`) so newly converted round-robin leads or stage/assignment changes appear live on open Lead lists/cards.
   - Web UI subscribes via vanilla `EventSource` listener to swap updated row/card fragments via `htmx`/DOM update with a subtle `"Updated just now"` highlight.
3. **Cross-System Reflection & Observability (`operation_logs`, zero PII):**
   - **Lead Sources (`/app/sources` & `/api/v1/deals/sources`):** `"Cold Call"` (and custom sheet sources) appear in lead/deal/commission source breakdowns.
   - **Dashboard (`/app/dashboard`):** Daily/period Cold Call adoption & performance summary per caller/broker (sheets uploaded, rows worked, callbacks scheduled, conversions, conversion rate).
   - **Structured `logOperation` Events (`operation_logs` — never log names or phones):**
     - `cold_call_import_preview` / `cold_call_import_apply` / `lead_import_preview` / `lead_import_apply`: `total_duration_ms`, `db_ms`, `metadata: { tabs, total_rows, inserted, skipped_existing_lead, cross_sheet_dupes, erased_before, invalid }`.
     - `cold_call_sheet_assign` / `cold_call_row_assign`: `total_duration_ms`, `metadata: { count, scope }`.
     - `cold_call_status_update`: `total_duration_ms`, `db_ms`, `metadata: { status, has_callback }` (and `status: "failed"`, `error_code` on `409`/validation errors).
     - `cold_call_convert`: `total_duration_ms`, `db_ms`, `metadata: { route, outcome, assigned }` (tracks conversion latency & errors such as `conflict`, `existing_lead`, `erased_before`).
     - `cold_call_stream_error` / `cold_call_reminder_run`: tracks SSE disconnects/errors and reminder batch timing (`total_duration_ms`, `sent`, `skipped_away`).
4. **Clear Bilingual Error Handling (`lib/errorText.js`):**
   - Every Cold Call and Grid Import error returns a canonical error code mapped in `lib/errorText.js` to concise Egyptian Arabic + English user-facing copy (returned on Web alerts and as `message` on `/api/v1`):
     - `conflict`: already updated by someone else (client refreshes to latest row).
     - `cold_call_already_converted`: row is already converted to a lead and cannot be modified or converted again.
     - `cold_call_existing_lead`: number is already handled in CRM (neutral wording, never naming colleague/lead).
     - `erased_before`: client previously requested PDPL erasure and cannot be imported or converted.
     - `cold_call_invalid_callback`: `call_back` requires a valid future date/time.
     - `cold_call_no_phones`: no valid phone numbers detected in the selected columns/tabs.
     - `cold_call_file_unreadable`: spreadsheet is corrupted, password-protected, or exceeds size/row limits (`max 5,000` rows per batch).
     - `cold_call_row_forbidden`: caller no longer has access to this row (e.g., reassigned to another broker).
     - `version_required` / `assignee_away` / `plan_feature` / `rate_limited`: reused directly from `lib/errorText.js`.

---

## 6. What Is Left to the Builder

- Exact HTML/CSS markup & mobile component layout within existing `web/static/app.css` and `@wehdathub/shared` design tokens.
- Exact SSE heartbeat interval, reconnect jitter, and React Query cache invalidation keys.
- Exact pagination size per sheet view (e.g., 50 rows/page with status tabs: `All`, `Unworked`, `Call back`, `No answer`, `Not interested`, `Converted`).
- Test suite structure covering RLS, `data_entry` isolation, `409` version races, double-convert races, cross-sheet duplicate highlighting/blocking, `LeadRules.nextBroker` round-robin routing, `source` + `createdBy` filter parity across Web & `/api/v1`, `operation_logs` telemetry (zero PII), `lib/errorText.js` coverage, browser-grid parsing for both Cold Calls & Lead Import, and `web-app-parity.json` / `docs/app-parity.json`.
