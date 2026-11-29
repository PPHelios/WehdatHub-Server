# Cold calling v2

Build on the merged cold-calling owner flow from PR #277. Ship the same behavior in the web app and React Native app. Follow the current mobile colors, cards, chips and bottom sheets. Use existing web components for the web feature while the broader web redesign is pending.

## Sheets and campaigns

- A sheet is a reusable contact list. A campaign has a free-text name and can have multiple dated runs, each tied to a sheet. Starting a run does not reset previous results or CRM links.
- Sheet and campaign inputs suggest matching workspace names and offer to create a new name. Search by sheet, campaign or compound. Disambiguate similar names with compound and last-run date. Group sheets by campaign or compound, including sheets that cover multiple compounds.
- Before starting a run, show eligible contacts, excluded numbers and outstanding callbacks. Keep outstanding callbacks attached to their original run and prevent duplicate follow-ups for the same contact. Carry do-not-contact and known wrong-number exclusions forward. Preserve prior results after reassignment or sheet archival.
- Record each attempted call and result with its run, dialed number, caller and timestamp. Record lead, owner and unit attribution independently, with the actor, time and source run. A listing created later from Owners credits the run that identified it. Capture the eligible cohort at run start for comparable coverage. Keep the current assignment count live for the broker's working queue.

- Allow one open run per sheet. Closing a run stops new calls from that run and preserves its recorded cohort. Outstanding callbacks remain actionable under their original run. Late outcomes are reported separately from results at close.
- At each new attempt check for an existing open callback or other active work on the same number across sheets. Keep assignment live, and handle a stale row or two callers working it without recording duplicate outcomes or advancing twice.

## Upload and assign

- Owners and managers get two audited workspace settings, **Allow data entry to upload sheets** and **Allow data entry to assign rows to others**. These are independent. Migrate the existing combined grant into both settings so existing agencies retain access.
- Data entry can revisit sheets they uploaded. With assignment enabled they can assign and reassign eligible rows on those sheets to active callers in the same agency. With both switches off they can still work rows assigned to them. Existing note and CRM visibility rules apply. Enforce the same permissions through web and API, including any assignee included in the file.
- On both clients, use **Add sheet → Preview → Import unassigned** or **Import & assign**. Preview valid rows, duplicates, existing contacts, recognized unit columns, excluded rows and assignment counts. Use the same server import flow for both clients.
- The sheet list shows **Needs assignment**, **Partially assigned** or **Assigned**, alongside calling progress. Open a sheet to see **Rows**, **Assignments** and **Results**. Support selecting eligible rows and reviewing the destination and count before applying a bulk assignment. Keep conversion links and historical caller credit. Record who changed assignments and when.

- Commit the exact reviewed import once. Revalidate permissions, targets and newly suppressed numbers at commit time. If review totals change, show the difference before confirming. A repeated submission returns the original import result.

## Calling

- In **Start calling**, show one number, the last outcome and date, a callback date when scheduled, and access to permitted history across runs. Keep assigned progress and due work distinct, for example **37 of 120 assigned rows worked · 12 due now · 8 scheduled**. Count unique rows in progress and each logged attempt in activity.
- Dial with **Call** and provide an explicit **Log outcome** on return or cancellation. Supported outcomes include No answer, Call back, Not interested, Wrong number, and Do not contact. Add lead and Add owner accept optional notes. A person can be both a lead and an owner and the UI shows both links when visible.
- Save simple outcomes before advancing. Give lead and owner actions **Save and next** and **Save and stay** so callers can record both roles. **Has a unit** offers **Create unit now** or **Save for later**. Advance only after the unit is saved or the user chooses to defer it. On a save failure keep the row and inputs. On a confirmed concurrent reassignment explain what happened and fetch the next eligible row.
- Use the same server eligibility for the queue and Home. Prioritize overdue and due callbacks, then due retries, then unworked rows with stable ordering. Show scheduled work under **To call** alongside **Done** and **Dropped**. Retry no-answer outcomes from the next Cairo calendar day and drop after three no-answer outcomes in the run. Initialize legacy retry state explicitly and use optimistic versions to avoid double submissions.
- Enforce **Do not contact** for the normalized number across active sheets, future imports and contact actions. Keep this distinct from a declined pitch. Never surface client names or phones in Home or push summaries.

- **Wrong number** applies only to the number dialed on that sheet. Move it out of the queue and offer Undo. If an alternate number is available, keep the row callable through that number; otherwise show it in Dropped. Cancel any callback for the invalid number with a visible warning. Flag matches on other sheets for review instead of suppressing them.
- **Request removal** lets an assigned caller flag a number for owner or manager review. Owners and managers can also start removal from the row menu. Keep the row visible in Review while pending and pause that number in the queue. Rejecting the request rechecks its queue eligibility. Deduplicate open requests for the same sheet and number.
- In **Review**, use a red **Remove number** button and a confirmation that identifies the number and scope and lists affected callbacks or pending units. Approval fully detaches the number from the sheet and its future runs. A valid alternate number can remain. If none remains, the contact leaves the callable sheet. Cancel affected callbacks, keep authorized pending units available from Owners, and preserve historical counts and CRM links. Removal from this sheet does not change the number on other sheets or suppress future imports. Use the separate do-not-contact and privacy-erasure workflows for those purposes. Preserve audit history without copying the removed number into logs.
- On both clients, use labeled action buttons with icons. Keep Call primary, offer common outcomes directly, and keep removal in the row menu. Show a saving state and avoid submitting the same action twice.

## Unit details and pending units

- Preview and retain supported structured fields from the import, including compound, unit type, area, bedrooms and asking price with currency. Show them as **From the sheet** on the call row. Leave missing or ambiguous fields blank and validate editable prefill through the normal listing form.
- Reuse the same prefill for immediate creation and **Owners → From cold calls · No unit yet**. The filter resolves pending call rows, including existing owners and owners who already have unrelated listings. If several rows are pending for an owner, choose the relevant row. Record the listing on that row after a successful save. Enforce one listing per pending row using the existing unit save path with an idempotent request. If a save response is lost, reopen the recorded listing instead of creating another.
- Offer **Include property summary** using approved structured fields. Exclude phone numbers, names, private remarks and raw spreadsheet notes from this summary. Keep contact information in authorized owner fields and preserve call notes with their existing visibility.

## Results, Home and Ask

- Report eligible contacts, unique contacts attempted, attempts, unique contacts reached, reach rate, unassigned rows, active callbacks, overdue callbacks, last call, new leads, owners added, units created and pending units. Count existing CRM links separately. For completed runs show results at close and late conversions to date.
- Show a stacked outcome bar, an activity trend and side-by-side run comparisons over equivalent periods. Include counts alongside percentages and define reach as answered contacts divided by attempted contacts. Treat an explicit decline as answered and a wrong number as unreached. Show no rate when there are zero attempts. Keep archived or corrected outcomes traceable and preserve closed-run totals. Preserve calling credit after reassignment and expose who called, converted and created each unit at the appropriate permission level.
- Home gives brokers a due-call shortcut and managers a campaign summary with attempted/eligible, results, and overdue or stalled indicators. Link each card to the run that produced it.
- Owners and managers can ask in Arabic or English about campaign progress, performance, comparison, results and per-person contribution. Resolve the run and date range before reporting, suggest dated choices for ambiguous matches, and link to the corresponding results. Report from the same server data and access rules as Home and Results. Filter candidates and aggregates by authorization.
- Use downstream deal and viewing visibility for any later attribution. Defer commission reporting until Deals v2 provides a reporting basis. Aggregate downstream records independently so multiple viewings cannot multiply deal or commission figures.

## Review and outcome drill-down

- Owners and managers see **Review** on both the sheet and the individual campaign run. The sheet view can filter by run; both show the same requests and approval state. Show pending removals first and provide a history of approved and rejected requests.
- Show clickable outcome totals for no answer, callbacks, not interested, wrong numbers, do not contact, leads, owners and units. A selection opens authorized rows and caller totals for the same sheet or run and date range. Label whether each total counts call outcomes, unique contacts, or created records so repeated attempts and dual conversions are understandable. Show who logged the outcome and when, distinct from who currently owns the assignment.

## Logging and action feedback

- Use existing audit and operation logs for imports, runs, settings, assignment, call outcomes, notes changes, conversions, removals, approvals and rejections. Include actor, action, entity IDs, timestamp, result and safe error code. Audit successful changes and record failed or denied actions through the existing operation reporting. Approval and the removal it authorizes must have consistent audit and data state. Restrict audit access by workspace and role.
- Use existing analytics for feature usage and adoption, including uploads, run starts, callers active, outcomes completed, unit creation and use of Results or Ask. Use existing error reporting with safe error codes and latency where available. Count successful actions once after server confirmation. Keep names, phone numbers, call notes, filenames and raw Ask text out of telemetry and audit metadata. Distinguish a dialer launch from a confirmed call outcome.
- Reuse existing React Native busy, mutation, errorText and reportError patterns and existing web busy/htmx, localized ErrorText and error feedback. Every action displays loading and success or failure, including uploads, assignments, approvals, filters and drill-downs. Disable duplicate submissions, keep user input on recoverable failure, show retry where safe and handle stale data, lost responses, permission changes, empty results and offline states. Confirm removal only after the server accepts it.

## Delivery and verification

1. Build shared campaign/run history, settings and import/assignment flows. Verify old grant migration, upload-only and assign-only access, agency isolation, file-assignee bypass, version conflicts and reassignment.
2. Build the calling and pending-unit workflow on web and mobile. Verify repeat runs, callback carryover, alternate numbers, wrong-number undo, removal review permissions, alternate-number removal, audit records, retry and loading states, suppression, Cairo retry boundaries, dual conversion, failed saves and late unit attribution. Exercise device dialer return, Arabic layout and long names on both platforms.
3. Build Results, Home and Ask on the shared aggregation. Test coverage and reach denominators, closed and late results, date ranges, rank ties and ambiguous names, reassigned callers and restricted metrics. Run the server offline and browser checks and mobile typecheck, lint and tests. Maintain parity records for new routes and pages.

Keep existing API responses compatible with installed clients when introducing new states. Use the next migration after the merged base and update the manifest and schema reference.

## Implementation status · 29 November 2026

Work is in the isolated Server and App worktrees on `feat/cold-calling-v2`. Changes are uncommitted. Finance is in local Server main at `41879f9` and App main at `880f2bb`. Neither v2 branch has integrated those revisions. The server v2 branch includes the Cold Calling Owners baseline from PR #277. Migration 159 is drafted for v2, after 157 for Cold Calling Owners and 158 for finance. Regenerate the schema reference after integrating main.

| Phase | In the worktrees | Remaining |
|---|---|---|
| 1. Campaign setup and assignment | Agency-scoped campaign names and run history, one open run per sheet, audited start and close, independent data-entry upload and assignment settings, and web/mobile import preview. The same server apply path handles unassigned imports, prevents duplicate application, and rechecks permissions, active assignees, and prior erasures. | Workspace-wide name suggestions and grouping, assignment previews by caller, selective bulk reassignment and its reviewed flow, and a frozen eligible cohort per run. Verify mobile file selection and import on devices. |
| 2. Calling and unit capture | Web/mobile Start calling uses a shared server queue and displays assigned, worked and due counts. Due callbacks take priority. The draft queue uses Cairo-day retry eligibility and per-run no-answer events. Mobile passes the source row through the listing save API, and explicit linking checks assignment, agency and owner/phone correspondence. | Verify the latest queue and listing changes. Complete run-specific row lifecycle, callback carryover, alternate-number handling, wrong-number undo, removal Review and approval, do-not-contact enforcement, outcome-sheet UX, structured property prefill and safe notes, and resuming the specific pending unit from Owners. Verify dialer return, save recovery and late unit attribution. |
| 3. Results, Home and Ask | Campaign history records outcomes and lead/owner conversion events when a run is open. Managers can expand outcome totals to see per-caller counts on web and mobile. | Full results with row detail, coverage and reach denominators, unit attribution, late outcomes, comparisons, charts, Home tiles and bilingual Ask. Complete usage/adoption telemetry and consistent loading/error handling across all actions. |

### Verification to date

- The PR #277 baseline passed the full local server offline and browser checks before the v2 work.
- Focused v2 checks passed for campaign lifecycle, permission separation, import preview and idempotent apply, existing web behavior, API contracts, schema/RLS and parity at earlier checkpoints. The latest observed API/web/contracts run passed 18 tests before the queue and listing changes.
- Mobile typecheck passed after the queue UI was added. Earlier mobile cold-call tests passed and lint completed without errors. The last listing-link verification results were unavailable. Run focused queue and listing tests and mobile checks on the current worktrees, then run the full suites against the combined main before merging.
