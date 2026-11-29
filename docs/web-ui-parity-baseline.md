# Website and mobile parity baseline

Phase 0 source inventory. Web baseline is Server commit eee5913 plus the local carousel changes. Observations below describe repository code. Verify visibility and behavior in the browser before marking an action complete.

| Web modules | Mobile workflow | First acceptance checks |
|---|---|---|
| auth, passkeys, home, dashboard | Login, Today, More | Confirm returning-user login, passkey fallback, role-specific shortcuts and direct links. |
| search, assistant, searchReview, placeSuggest | Search, Saved Searches | Compare Auto, Resale, Primary and Reports, voice review, follow-up, retry, applied filters and saved results. Preserve explicit browser controls and result URLs. |
| units, unitForm, compare, map, gallery, publicUnit, viewing | Units, Unit, Add Unit, Compare, Map, sharing | Match list and edit actions by role. Verify private fields, conflict handling, currency, photo navigation, public link and return to filtered results. |
| catalogue, globalProjects, catalogueUpdates, priceSheets, brochure | Projects, Catalogue, Project Form | Verify project create and edit through both normal entry points. Preserve price-sheet review, plans, calculator, downloads and client presentation. The registry's project form entry needs rechecking against the app. |
| leads, requests, portalEnquiries, owners | Clients, Leads, Pipeline, Requests, Portal Enquiries, Owners | Compare stage move, assign, history, follow-up and contact access across shared and structured teams. Verify the website's existing pipeline before adding actions. |
| deals, commissions | Deals, Leases | Compare stage and deal changes, commission figures, lease dates and permission checks. |
| openedLinks, notifications | Tracking, Inbox, Notifications | Verify links and open history, leases, saved searches, inbox and notification settings. Preserve notification history. |
| report, insights, market, winLoss, sources, usage | Reports and Insights | Match date ranges, definitions and totals where both surfaces expose the same metric. Check export and credit visibility. |
| imports, matchPhotos, leadImports | WhatsApp ZIP import and unit workflows | Compare row decisions, matching, restore and retry. Preserve web spreadsheet templates, error downloads and undo. |
| settings, team, plan, accessRequests | Settings, Team, Invite, Lead Rules, Telegram linking for existing accounts | Confirm account and workspace actions, role visibility and existing connection links. |
| activityLog, failures, adminBoard, testRole | Admin and owner workflows | Verify access as platform owner and agency owner separately. Preserve investigation and export tools. Treat test-role routes as test infrastructure. |
| guide, legal | Help and legal | Confirm logged-out access, direct links, language and readable content width. |
| landing, signup, self-onboarding entry points | Deferred | Record the route boundary and check for shared shell or stylesheet side effects. |

Use web/routes/index.js and web/index.js for mount coverage. Use tests/parity/web-app-parity.json for individual routes and its API mappings. Compare actions against mounted mobile destinations before changing the registry. For each missing action, record the web route, mobile entry, role and plan, shared service or API, and expected outcome. Route or API presence alone does not establish action parity.

## Browser baseline pending

- Capture Today, Search, Unit, public unit link, Add/Edit, Catalogue, CRM, import review and Settings at 390, 768 and 1440 CSS pixels. Check Arabic RTL and English LTR, plus light and dark theme on representative pages.
- Use fixture accounts for broker, team lead, manager, agency owner, data entry and platform owner. Include solo and structured team coverage and an anonymous session for public links.
- Begin with Today → Search → Unit → Share. Record screenshots and reproduce Back navigation, touch and keyboard controls, permission failures and loading states. This is the entry criterion for estimating the first implementation wave.

## Verified broker path

Chromium at 390 CSS pixels passed Today → typed search → unit → client link in a separate anonymous browser context. The saved results URL reopened the same unit result, and another agency's unit stayed out of the results. The navigation check passed for English light and Arabic dark at 320 pixels, with the desktop rail visible at 1280 pixels. Phase 1 adds a keyboard skip link and applies the shared green gradient to Today.

## Verification recorded during implementation

- The shared carousel passed Chromium touch input across both loop boundaries in LTR and RTL. Five original slides were marked eager on entry and the next neighbor was warmed after the wrap. ADB shows an emulator only. Physical-phone and Safari flicker remain unverified.
- Catalogue project layout and client tools, Clients and Tracking navigation, keyboard pipeline stage change, WhatsApp import review layout, and public reading layouts each passed targeted Chromium workflows.
- The remaining broad verification includes the role and workspace matrix above, report and import action parity, real devices, and full ready-PR checks.

## Broad verification

- The full Playwright browser suite passed all 73 tests across 14 suites. A later focused run verified browser Back and the carousel hash handling. The web assistant suite separately verified the mode-switch controls.
- The fast server suite passed all 3,554 Jest tests across 243 suites, plus 33 parser and pipeline checks. Jest reported that it force-exited a worker during teardown.
- Chromium captured Today, Search, Unit and anonymous public unit at 390, 768 and 1440 pixels in the workspace QA folder (qa/evidence/web-parity). These English screenshots use synthetic data.
- Chromium also captured the same four pages in Arabic RTL with dark device preference at all three widths. Visual inspection found a reversed Arabic carousel count, which now uses LTR number order.

## Phase verification summary

| Phase | Observed in the worktree | Verification still open |
|---|---|---|
| 0 · Baseline | Route inventory, automated role and workspace checks, English and Arabic broker screenshots at three widths | Screenshot sweep for the remaining page families |
| 1 · Shell and Today | Green Today header, desktop overview, keyboard skip link, existing tab bar and rail | Authenticated Telegram and passkey use on physical devices |
| 2 · Search, inventory and sharing | Typed scope, editable voice transcript, four assistant modes, follow-ups, result links, Back, anonymous sharing and bilateral carousel wrap in Chromium | Compare remaining assistant actions and rich cards with mobile. Check physical touch, motion and flicker on unit and client pages |
| 3 · Projects | Projects hub, Primary shortcut, responsive facts and media, create/edit parity, presentation and calculator entry points | Browser checks for plan files and price-sheet review |
| 4 · Clients and deals | Clients hub, stage-control write, structured team lead access, solo owner navigation, and focused tests for assignment, privacy, viewings, deals and commissions | Compare remaining CRM actions and contact states across roles in the browser |
| 5 · Tracking, reporting and imports | Tracking hub, daily chart data, ZIP-to-review, review layout and apply/undo, and focused tests for invalid rows and apply recovery | Compare report periods, totals and exports across both clients using the same fixtures |
| 6 · Settings, administration and public reading pages | Notification deep link, settings role tests, owner access tests, reading width and public access | Broader browser walkthrough for owner operations and support settings |

The full Jest stage ran 418 suites and reported one outdated sidebar assertion. All six sidebar tests passed after the assertion was updated for Clients and Tracking. The ZIP suite passed both existing browser scenarios with independent test setup. Landing and trial-signup tests passed, and their route files are outside the diff.
