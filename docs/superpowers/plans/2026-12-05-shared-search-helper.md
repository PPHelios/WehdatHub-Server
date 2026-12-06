# Shared Search Helper implementation and acceptance plan

Scope covers lead status, lead stages and history, arrivals, personal work, follow-ups, calls, viewings, and urgent lead work. It also covers commands that act on those records and the boundary with unit search. Each catalog entry defines a family of equivalent questions. Add aliases as fixtures without creating new behavior for each wording.


## Implementation baselines

| Repository | Supplied reference | Local branch | Baseline commit |
|---|---:|---|---|
| Server | 15 | fix/drilldown-match | 2ced33b (Merge feat/commands-credits) |
| App | 17 | fix/drilldown-match | 84b0042 (Merge feat/commands-credits) |

Use these checked-out branches and preserve existing working-tree changes. Verify the baseline before editing. Build and accept Android first, then build the website against the same server contract and shared acceptance fixture. Recheck the existing website on server changes.
## Question catalog

| Family | Egyptian Arabic / English examples | Meaning and behavior | Display |
|---|---|---|---|
| Open funnel | الفانل عامل إيه؟ / Show the lead pipeline | Current open leads by stage. Include future opportunity. | Horizontal bars with exact totals and stage links |
| Overall status | إيه وضع الليدز؟ / What’s the overall lead status? | All visible leads by current stage, including won, lost and junk. | Total and horizontal stage bars |
| Current stage | كام ليد عندي في التفاوض؟ / How many of my leads are in negotiation? | Current stage and requested scope. Support new, contacted, interested, viewing, negotiation, reservation, won, lost, future opportunity and junk. | Text count and list link |
| People in a stage | مين عندي مهتم؟ / Who are my interested leads? | Same current-stage filter, with identities. | List preview and full-list link |
| Stage entries | مين دخل التفاوض الأسبوع ده؟ / Who entered negotiation this week? | Distinct leads with a matching stage transition in the window, even if they moved on. “How many times” counts transition events and opens an event list. | Text and list; dated bars only for an explicit trend |
| Arrivals | كام ليد جالنا النهارده؟ / How many leads came in today? | Created within the selected Cairo window, regardless of current stage. Cover today, yesterday, this/last week, last N days, this/last month and explicit dates. | Text count and list; linked stage bars when requested |
| New-stage ambiguity | كام ليد جديد؟ / How many new leads? | If context leaves both meanings plausible, offer “اتضافوا في فترة” and “لسه في مرحلة جديد”. Ask for a date if the arrival path needs one. | Choice buttons |
| My day | ورايا إيه النهارده؟ / What’s on my plate today? | My calls, follow-ups and viewings due today or overdue. Separate the queues, including overdue viewings awaiting a result. | Linked count rows with next item where available |
| Follow-ups due | عندي متابعات إيه النهارده؟ / What follow-ups are due today? | Open follow-ups due today. Support future dates when the list can represent them. | List ordered by due time |
| Late follow-ups | إيه المتابعات المتأخرة عندي؟ / What are my overdue follow-ups? | Open follow-ups due before the current instant. An item due earlier today may appear in both views. | Oldest-first list |
| Completed follow-ups | خلصت كام متابعة النهارده؟ / How many follow-ups did I complete today? | Count recorded completion events by performer and period. If there is no reliable completion event, explain the limitation. | Count and event list when available |
| Calls due | أكلم مين النهارده؟ / Who should I call today? | Calls scheduled for today using the CRM call queue. | Ordered list |
| Calls overdue | إيه المكالمات المتأخرة عندي؟ / Which calls are overdue? | Overdue open call queue. Preserve personal scope for managers and team leads. | Oldest-first list |
| Calls made or outcomes | كلمت كام عميل النهارده؟ / How many clients did I call today? | Distinct leads for “clients” and call events for “how many calls”. Apply the saved answered/no-answer outcome when asked. | Count and matching lead or activity list |
| Viewings by date | عندي معاينات إمتى بكرة؟ / What viewings do I have tomorrow? | Scheduled appointments scoped to viewer or authorized named broker. | Agenda with Cairo times |
| Next viewing | إمتى معاينتي الجاية؟ / When is my next viewing? | Earliest eligible future appointment in scope. | One appointment with link |
| Overdue viewings | إيه المعاينات اللي عدت من غير نتيجة؟ / Which past viewings need an outcome? | Past appointments awaiting the required result. | Oldest-first agenda |
| Needs action | إيه اللي محتاج تدخلي؟ / What needs my attention? | Brokers get personal actionable queues. Team leads get eligible team queues. Managers and owners get authorized company queues, including unassigned, waiting for first contact, and overdue work. Each queue opens separately. | Priority list with counts and links |
| First-contact queues | مين محدش كلمه؟ / Who hasn’t been contacted? | Distinguish never contacted, waiting more than an hour, first contact delayed more than 24 hours, approaching SLA, and unassigned. Use the authoritative queue rules and state the threshold. | Count and oldest-first list |
| Opened with no follow-up | مين فتح العرض ومحدش تابعه؟ / Who opened an offer without a follow-up? | Use the existing offer-open and follow-up definition and name it on the result. | Count and list |
| Unit or client match | شقة 3 أوض في زايد / 3-bedroom apartment in Zayed; مين من الليدز عايز شقة في زايد؟ / Which leads want an apartment in Zayed? | First query searches units. Second searches eligible leads with saved matching requirements. Both use only validated clues and filters. | Matching cards and exact filtered list |
| Follow-up question | طب الأسبوع اللي فات؟ / What about last week? | Change only the date in a compatible previous intent. Ask which metric when context is missing. Explicit topic changes start a new query. | Same display as resolved family |

Use stage bars for breakdowns and line graphs for trends. Use Home’s semantic colours and motion, respect reduced motion, and give each value a text equivalent. Single counts, next actions, timelines with individual appointments, clarifications and confirmations use text or lists. Every chart includes a readable text equivalent and an accessible link for each value. Apply the selected scope and period visibly. A dashboard shortcut may supply an explicit scope, and wording such as «عندي» overrides a default.

## Command catalog

Use the existing lead-action and CRM write paths. Verify support and permissions against their owning services before enabling each proposed command. A sentence that describes an outcome can offer a draft action, and the user confirms the target and changes before save.

| Command | Egyptian Arabic / English examples | Confirmation and effect |
|---|---|---|
| Open lead | افتح ملف العميل Omar Fathy / Open the client card for Omar Fathy | Read-only. Resolve the client by name within the authorized scope. Ask which record when several match. |
| Open queue or switch search scope | وريني الليدز من غير بروكر / Show unassigned leads | Read-only. Activate the authorized queue or scope and show its filter. |
| Add note | ضيف ملاحظة لـ Omar Fathy: عايز خصم / Add note to Omar Fathy: wants a discount | Preview target and note as typed. Append exactly one note. |
| Move stage | انقل Omar Fathy للتفاوض / Move Omar Fathy to negotiation | Preview current and requested stage. Use existing transition validation for every stage. |
| Stage with note or loss reason | انقل Omar Fathy لضاعت بسبب السعر / Mark Omar Fathy lost because of price | Preview stage, note and normalized loss reason. Use the existing action’s transaction and required fields. |
| Log call outcome | كلمت Omar Fathy ومردش / I called Omar Fathy and got no answer | Preview target and answered/no-answer outcome. Log one call. A preview by itself changes nothing. |
| Schedule or move follow-up | فكرني أكلم Omar Fathy بكرة الساعة 3 العصر / Remind me to call Omar Fathy tomorrow at 3 pm | Show resolved Cairo date, time and task type. Ask for a missing or ambiguous time. |
| Complete follow-up | خلصت متابعة Omar Fathy / Mark the follow-up for Omar Fathy done | Preview the lead’s single open follow-up and check it still matches on confirmation. If absent, say so. Confirm and record completion through the owning workflow. |
| Schedule or resolve viewing | حدد معاينة لـ Omar Fathy بكرة الساعة 3 العصر / Schedule a viewing for Omar Fathy tomorrow at 3 pm | Ask for required missing fields. Confirm the appointment and any result through the viewing workflow. |
| Assign or reassign | عيّن Omar Fathy لسارة / Assign Omar Fathy to Sara | Require permission and one eligible broker. Preview the old and new assignees. |
| Add lead | ضيف ليد جديد / Add a new lead | Open the existing form with validated fields already supplied. Enforce its duplicate and permission checks before save. |

Use a text confirmation with the record, effective change, and confirm/cancel actions for every write. Multiple targets get a chooser only if one target was intended. Bulk requests open an existing authorized bulk interface when available. Unrecognized writes get safe, specific choices. Check current authorization and record version on confirmation. Rejection or cancellation leaves state intact. A retry with the same request ID returns the original result without repeating the operation.

## Seed fixture and expected results

Freeze the clock at **2026-12-05 12:00 Africa/Cairo** and run each write case against a reset fixture. “This week” uses Home’s current Cairo day and six preceding days, starting Nov 29. Display «آخر 7 أيام». “Previous 7 days” means Nov 22–28 in this fixture. Use the preceding seven Cairo dates for bare last week and show the range. Clarify when the wording also suggests a calendar week. Dates below are Cairo local. Use the companion immutable fixture IDs across both surfaces, mapping them to test DB keys centrally. Use real domain fields and events to construct the tasks below.

| Lead ref | Agency | Assignee | Current stage | Created | Fixture detail |
|---|---|---|---|---|---|
| L-0101 | A | Mona | contacted | Dec 5 00:00 | Open call follow-up today 10:00; answered call at 09:00 |
| L-0102 | A | Mona | new | Dec 4 23:59 | Overdue call from Dec 4; no first contact |
| L-0103 | A | Mona | negotiation | Dec 1 09:00 | Entered negotiation Dec 5 10:00; viewing today 15:00 |
| L-0104 | A | Mona | won | Nov 29 09:00 | Entered negotiation Dec 5 08:00, won at 11:00 |
| L-0105 | A | Sara | interested | Dec 5 08:00 | Open call follow-up today 16:00; no-answer calls at 09:00 and 10:00 |
| L-0106 | A | Sara | reservation | Dec 4 09:00 | Past viewing without result |
| L-0107 | A | Omar | lost | Dec 5 09:00 | Outside the team; same displayed name as L-0103 |
| L-0108 | A | unassigned | new | Dec 5 10:00 | Never contacted |
| L-0109 | A | Mona | viewing | Nov 28 09:00 | One open call follow-up today 13:00 |
| L-0110 | A | Sara | future_opportunity | Nov 27 09:00 | No due work |
| L-0111 | A | Omar | junk | Nov 26 09:00 | Outside the team |
| L-0901 | B | Other broker | new | Dec 5 08:00 | Tenant isolation sentinel |

Use a structured workspace with an owner, manager, team lead Dina with Mona and Sara as members, outside broker Omar, personal broker Mona, and data-entry user. Assert membership explicitly when the view includes Dina’s own records. Give the data-entry user only the access their actual policy permits. Duplicate-name fixtures must use safe synthetic names. For unit routing seed U-0101 as a 3-bedroom sale unit in Zayed, U-0102 as a 2-bedroom sale there, and U-0901 as an otherwise identical unit in Agency B. Add one authorized saved request matching U-0101 and one with no saved request to verify that the latter lead is excluded.

| Acceptance question or scenario | Expected result under frozen fixture |
|---|---|
| Owner open funnel | 8 leads. New 2 and contacted, interested, viewing, negotiation, reservation and future opportunity 1 each. Exact matching stage IDs come from the fixture table. |
| Owner overall status | 11 leads. Open 8, won 1, lost 1, junk 1. |
| Mona overall status | 5 leads, L-0101 through L-0104 and L-0109. |
| Dina team overall status | 8 leads, L-0101 through L-0106, L-0109 and L-0110. |
| Owner currently in negotiation / entered negotiation today | Currently 1, L-0103. Entered today 2, L-0103 and L-0104. |
| Owner arrivals today / yesterday / last 7 days | Today 4, L-0101, L-0105, L-0107, L-0108. Yesterday 2, L-0102 and L-0106. Last 7 days 8, L-0101 through L-0108. |
| Owner previous 7 days / today’s arrivals by stage | Previous 7 days 3, L-0109, L-0110, L-0111. Today’s arrivals show contacted, interested, lost and new at 1 each. |
| Owner New stage / unassigned | New stage 2, L-0102 and L-0108. Unassigned 1, L-0108. |
| Mona’s day | Upcoming calls L-0109; overdue calls L-0101 and L-0102; follow-ups due today L-0101 and L-0109; overdue follow-ups L-0101 and L-0102; today’s viewing L-0103. Five nonempty queues cover four distinct leads. |
| Calls completed today | Owner gets 3 call events for 2 distinct leads. No-answer filter gives 2 events for L-0105. Mona gets 1 call event for L-0101. |
| Next viewing / overdue viewing | Mona opens the L-0103 appointment at 15:00. Dina’s overdue list contains the L-0106 appointment. |
| Role and tenant boundaries | Agency B lead and unit never appear. Mona cannot access Sara’s or Omar’s queues. Owner can see the unassigned queue. Data-entry gets an explicit access response to CRM questions. |
| Read/write collision | «مين عندي مهتم؟» is read-only. «خلي Omar Fathy مهتم» previews one stage update, then confirmation moves only L-0101 and refreshes affected totals. |
| Command safety | Wrong agency, ambiguous name, stale version, cancellation, invalid transition, missing date fields and duplicate confirmation all have explicit outcomes. Assert record state and audit event cardinality for each. |
| Unit gate and recovery | In the base fixture, a 3-bedroom sale search in Zayed returns U-0101. It must also return U-0102 in the two-match variant, where that record has 4 bedrooms. Keep Agency B excluded. The answer and destination must use the same standard search rules, ranking and result set. CRM phrasing with the same clues stays in CRM. Date-only with context changes the date. Date-only without context prompts. A Franco-only request gets supported-language guidance. |
| Empty, unavailable and changed data | Verify genuine zero, denied access, fixture-backed ambiguity, offline AI and failed lookup separately. A changed live list explains the changed total using the answer timestamp. |

Set the scenario page size to 2 where supported so the suite verifies pagination. Where fixed page sizes apply, seed enough extra records in a separate pagination scenario and assert its own exact ordered IDs. For each visual check verify text equivalence, number formatting, RTL, tap targets, and keyboard or screen-reader operation as applicable.

## Additional acceptance cases

Add these events to the shared fixture using domain-valid records. Historical events can coexist with the lead’s single open task.

| Question or action | Exact result and display |
|---|---|
| منى ضافت كام ليد النهارده؟ / How many leads did Mona add today? | Set Mona as creator on L-0101 and L-0105, Omar on L-0107, and intake on L-0108. Mona and Dina’s team each get 2 created by brokers in scope. Company arrivals are 4 including intake. Count and linked list. |
| الفريق حجز كام معاينة؟ / How many viewings did the team book? | Mona books V-01 for L-0103 and Sara books V-02 for L-0106 today. Team gets 2 booking events. A booking count opens the matching event or appointment list. |
| الفريق خلص كام معاينة؟ / How many viewings did the team complete? | Seed completion VC-01 by Sara today on historical viewing V-03 for L-0105. Sara, team and company get 1. Mona gets 0. Count and activity list. |
| سارة عندها معاينة النهارده؟ / Does Sara have a showing today? | Seed V-04 at 17:00 on L-0110 hosted by Sara. Answer with the appointment card. Keep V-02 in the awaiting-result queue. Broker outside the allowed scope receives an access response. |
| منى كسبت كام وخسرت كام؟ / How many did Mona win and lose? | Seed today’s won event on L-0104 by Mona and lost event on L-0107 by Omar. Mona and team get 1 won and 0 lost. Company gets 1 and 1. Use linked counts, or paired bars when comparing groups. |
| افتح ملف العميل Sameer Ali / Open the client card for Sameer Ali | One client card with permitted identity, stage, assignee, latest activity, next action and link. Same-name search returns authorized refs L-0103 and L-0107 for the owner, only L-0103 for Mona. Exclude hidden phones and cross-agency records. |
| مين فتح العرض ومحدش تابعه؟ / Who opened an offer without follow-up? | Create an eligible open on L-0103 and an otherwise identical open already followed up on L-0105. Expected L-0103 only. |
| كام متابعة خلصت؟ / How many follow-ups were completed? | Seed two historical completion events by Mona on L-0101 today. Expected two event IDs and one distinct lead. Its single current open task stays intact. |
| مين مستني أول تواصل؟ / Who is waiting for first contact? | Base never-contacted refs L-0102 and L-0108. Add a separate queue fixture variant with assigned L-0121 aged 25 hours and L-0122 inside the configured approaching-SLA interval. Over 24 hours gives L-0121, approaching gives L-0122. With SLA disabled, create L-0122 at Dec 5 11:10. Waiting over one hour gives L-0102 in the base fixture and L-0102 plus L-0121 in the overlay. Exclude unassigned L-0108. |
| إيه اللي محتاج تدخلي؟ / What needs my attention? | Base owner unassigned queue L-0108, Mona overdue follow-ups L-0101 and L-0102, Dina’s team overdue viewing V-02. Queue variant adds L-0121 and L-0122 to qualifying queues. Pin the full per-role queue IDs and totals before implementation. |
| فكّر سارة تتابع Youssef Kamal / Nudge Sara about Youssef Kamal | Preview authorized recipient and reason. Confirm emits one nudge and audit entry. Cancel, repeated confirm, and wrong agency assert zero extra effects. |
| الغي معاينة Sameer Ali / Cancel the viewing for Sameer Ali | Preview V-01 and Cairo time. Confirm cancels V-01, preserves its record, and removes it from the agenda. Cancel preview, stale version and retry are checked. |
| امسح العميل / Delete the client; ادمج العميلين / Merge the clients | Never delete or merge through Quick Search. Both fixed and AI paths return unsupported with zero writes. |

Every Home and dashboard tile gets a manifest row for each relevant role and period. Include scope, source query, expected total, matching IDs or event IDs, click destination, equivalent Ask phrasing where supported, and visual format. Verify text alternatives, RTL, Home colours and motion, and reduced motion. If tiles and answers have the same scope and window, their lists must agree.

## Six implementation and test phases

1. **Contracts and executable fixture.** Lock the role rules, Home windows, stage versus event definitions, exact priority sets, chart decisions, per-role tile inventory and the matched app, website and server release versions. Build one fixture seed and expectation manifest with exact IDs for both surfaces. Test one open follow-up per lead, event validity, role boundaries, pagination and Cairo cutoffs. Pin the remaining owner-dependent queue expectations here.
2. **Shared interpreter.** Send typed questions and approved transcripts through one server dispatcher. Safe spelling correction precedes fixed Egyptian Arabic and English questions and commands, then validated AI fallback, then actionable choices. Test «متبعات متأخره عندى», «كام ليد دخلو التفاود النهارده؟», and “overdoue folow ups”. Check ambiguous broker spelling opens a chooser, and that refs, amount digits and compounds survive normalization. Check unit clue gating, CRM with property clues, context expiry, and no Franco transliteration.
3. **Android answers and drill-downs.** Build against one filter contract and existing authorization for each count, list, chart and client card. Verify exact IDs, fallback outcomes and changes between answer and list. Preserve existing website behavior while the server changes.
4. **Safe writes on both surfaces.** Wire preview, confirmation and execution through existing CRM actions. Test stage changes, notes, call logs, follow-up changes, viewings, assignment, nudges and cancellation. Include cancel, double tap, stale state, wrong agency and same names. Assert exact audit and write counts and explicit delete/merge refusal.
5. **Pricing, AI and speed.** Charge the fixed search price for the user action regardless of how the server interprets it, using the atomic `helper_actions` reserve/capture + response-replay ledger (serialized at the agency pool, distinguishing captured debits from held reservations, and bypassing duplicate charge paths). Rely on existing monthly agency/broker credit controls plus internal per-minute and concurrent AI limits (no separate daily Cairo-reset user cap). Remove hidden phones from prompts, outputs and traces. Record model, usage, cost and latency without raw client data. Slow, failed, malformed or capped AI returns local choices. Proposed targets on a recorded representative dataset and network are p95 under 800 ms server-side and 2 seconds submit-to-visible for fixed queries, with a 3-second AI provider deadline and visible answer or choices within 5 seconds.
6. **Android acceptance, then website implementation and acceptance.** Test Android first. After Android acceptance, implement website Ask using the same server and fixture. Run both repo CI gates, open every number and compare exact IDs across all pages. iPhone is deferred. **Any wrong number, wrong record, incorrect charge, tenant leak, or unintended change blocks release.**

Implementation starts from the existing assistant router, lead action services, Home query definitions, website Ask, and mobile Search. Preserve unrelated assistant routes through regression checks.

## Audit, errors and name-first acceptance

Apply these requirements in phases 1 through 6. Use one correlation ID across the submission, interpretation, optional provider call, name resolution, preview and outcome. Record structured outcomes for read results, zero matches, denial, clarification, timeouts, provider fallback, candidate selection, confirmation, cancellation, successful writes, rejected writes and deduplicated retries. Reuse existing operational telemetry and append-only CRM audit trails. Persist the committed mutation and its audit record atomically where supported. Tie retry events to the original request and assert one durable mutation and audit record. Test audit-store failure and outbound nudge retry separately. Record tenant and actor IDs, intent, stage, selected internal record ID when authorized, outcome, reason and latency. Record model usage, cost and billing outcome for AI. Exclude raw text, transcripts, client names, phone numbers and note content from logs. Apply agency access controls to log access.

Use stable error categories on both surfaces. Distinguish zero matches, authorization, multiple matches, invalid fields, stale preview, daily allowance reached, dependency failure and unknown write outcome. A failed lookup never renders zero. Preserve input for safe retry. On ambiguous write completion, retry with the same request ID or resolve its status, never create a fresh write. Offer local choices when the AI dependency fails. Assert each user-visible error and its correlated structured event.

Treat client, broker and team names as the normal input. Filter by agency, visibility and operation permissions before matching. Rank normalized exact, prefix/token and conservative typo matches. Never select a write target by fuzzy match or list ordering. Multiple plausible records return a chooser with only authorized context such as stage, assignee, team or recent activity. Hidden candidates never affect the displayed count. Require explicit selection before a write preview and check access and version again on confirm. Support no match, one match, two same-name clients, similar broker or team names, closed clients in historical searches, and a large candidate set with refinement. Test these cases on both surfaces using names as the inputs, with stable IDs used for assertions. Use names in user-facing search examples and acceptance inputs. Use stable IDs in assertions to verify the exact records.

The shared helper's AI fallback uses the existing monthly agency and broker credit controls plus internal per-minute and concurrent AI limits (no separate daily Cairo-reset user allowance). Keep voice transcription and existing Primary or paid actions under their explicit contracts. Phase 1 must verify fixed-price search billing uses the atomic `helper_actions` reserve/capture ledger serialized at the agency pool, with `usedThisMonth` counting captured debits and spending checks counting captured plus unexpired reservations. Verify concurrent overspend prevention, lost-reply replay, reservation expiry, and authz re-checks before release.

## Fixed search prices and Arabic wording

Charge **1 credit for a text request** and **3 credits for a voice request**, for both searches and commands. Charge once when the first usable helper response is durably available to return. A usable response includes an answer, a genuine zero, a chooser, a request for a missing detail, or a write preview with the proposed change. Confirming a preview authorizes the write and adds no charge. Cancelling after the first usable response stops the write and keeps the original charge. A nudge uses the same rule as every other command. Direct CRM actions, tile and list navigation, and manual entry are outside Search Helper billing.

Support multiple natural Egyptian Arabic phrasings per intent. These questions are separate acceptance cases with the same frozen seed and agency scope.

| Intent | Equivalent wording | Exact expected result |
|---|---|---|
| Current open funnel | عندنا كام ليد في الفانل / كام ليد مفتوح عندنا؟ / الفانل فيه كام ليد؟ | 8 open leads, with the same eight IDs as the open-funnel fixture. Open the full open-lead list and keep each stage bar linked to its exact subset. |
| Leads received today | جالنا كام ليد النهارده / كام ليد اتضاف النهارده؟ / النهارده دخل عندنا كام ليد؟ | 4 leads created since Cairo midnight, L-0101, L-0105, L-0107 and L-0108, including the lead that has already moved to lost. |
| Personal or team scope | عندي كام ليد في الفانل؟ / فريقي جاله كام ليد النهارده؟ | Mona has 4 open leads, L-0101, L-0102, L-0103 and L-0109. Dina's team has 2 arrivals, L-0101 and L-0105. Test scope and IDs on both surfaces. |

Test variants as entered, plus punctuation, familiar spelling variants, safe typos and a spoken transcript. Preserve scope words such as «عندي» and time words such as «النهارده». Only ask for clarification when plausible readings change the records or the meaning of the count.

### Billing outcomes and release versions

Reserve credits before paid work and capture once on the first usable response. A preflight rejection, insufficient credit, cancelled voice capture before a usable helper response, or a terminal service error with no usable response does not capture credits. Log provider costs independently, including failed calls. An AI timeout that still yields useful local choices follows normal fixed pricing. Keep one action ID through clarification, name selection, transcript confirmation, preview, confirm, cancel, refresh and retry. Persist the response and charge together before returning it. If the reply is lost, replay the saved response and charge outcome without a second debit. Meter a deliberately submitted new request as a new action even if its wording is identical.

Test simultaneous retries, disconnection after the server saves a response, reopening a chooser on the same account, and expiration. An expired action prompts a fresh submission and shows its price before proceeding. Verify user charge and internal AI cost as separate entries correlated to the same action. Record the exact reason for validation failure, credit denial, dependency failure, refund or duplicate replay.

Verify the Android candidate first. Build and verify web last against the same server contract. Older app and server versions are outside acceptance scope.

### Additional regression assertions

- Seed a history overlay with two transitions into negotiation on L-0103, NEG-01 and NEG-02, and one on L-0104, NEG-03. Keep L-0103 currently in negotiation and L-0104 won. Counting leads that entered today gives two IDs, L-0103 and L-0104. Counting entries today gives three events, NEG-01 through NEG-03. Each count opens the corresponding record or event list.
- Use names directly in zero, one, exact duplicate, similar spelling, hidden duplicate and historical closed-match scenarios. Resolve client and assignee independently in assignment, and client and appointment independently in cancellation. For units offer authorized title, project, beds, size, price and status. For brokers offer authorized name, role and team. Bind selected IDs, agency, action and version to the preview. Reordering a chooser or losing access after preview must never redirect the write. Test a last-name collision between identical visible names on both surfaces.
- Make the phase 1 fixture manifest the answer key for every Home and dashboard tile. Include presentation, graph colour and animation expectations, overlap, empty cases and role-denied cases. Set explicit expected IDs and totals for the remaining role-specific needs-action rows before enabling those answers. Keep the acceptance oracle independent of the query under test.
- Use at least 100 representative submissions per surface and performance scenario. Record fixture size, network, app build and server version. Measure intake-to-response and submit-to-first-usable answer separately. Distinguish cold and warm requests, and report unavailable or slow AI separately.


### Billing acceptance cases

- Text nudge returns a preview and charges 1. Confirm queues one nudge and charges 0 extra. Cancel queues nothing and keeps the original charge. Double confirmation queues nothing extra.
- Voice stage command returns a preview and charges 3. Confirm adds 0 extra and saves exactly once. A failed write after the preview adds no charge and keeps the original response charge.
- Name chooser captures the fixed price once. Selection, preview and completion add 0 extra. An identical new submission has a different action ID and normal pricing.
- Service error without usable response captures 0. A replay after a lost response reproduces the saved response with one total charge. Verify ledger, provider usage and mutation/audit counts independently.


## Later (not started)

- Unify user-visible English wording on "showing" instead of "viewing" (web, app, bot, search answers). Arabic «معاينة» and internal code or database names stay. Both words stay understood in typed and spoken input.
