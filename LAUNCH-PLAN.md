# WehdatHub launch plan

## Before launch

1. **First invite** — Compare active seats with the full allowance, including extras. Open the form when capacity remains. Test a full plan, one free seat, former members and simultaneous requests for the final seat. Keep the transactional seat check.
2. **Small teams** — Give managers routing, manual assignment and away dates on web and mobile. Keep advanced response rules on agency plans. Verify that away agents are skipped and agents cannot change routing. Require owners to confirm a team style before showing it as active. Test shared and structured access with two users and private leads.
3. **Identity and membership** — Distinguish suspension from permanent removal. Revoke old sessions and unlink old channel identities on removal. Preserve agency history. Allow verified reuse of inactive numbers without bypassing trial limits. Require the active solo broker to approve joining, explain data access before consent, preserve solo records separately and test cancellation, retries and concurrent invites. Defer merging data.
4. **Solo experience** — Audit Arabic and English on web and mobile, including right-to-left layouts, menus, errors, empty states and notifications. Distinguish deletion requests from completed deletion. Confirm the actual outcome on screen without promising email.
5. **Authentication and invites** — Preserve WhatsApp signup and login as an alternative to Telegram. Verify each provider independently with the other unavailable, including code expiry and retry. Keep invitation sharing separate from authentication. Offer Telegram or native sharing and include verified app and web links with joining steps. Never send private invitation links to analytics.

## Decisions (2026-12-23)

- One trial per phone number, counting anyone who was ever on a trial team, as owner or member.
- A number with its own live account joins only after that person accepts. They keep their data separate (reopened if they leave) or move units, owners and clients to the team (not reversible).
- A trial or free team owner with members accepts in one tap after a warning: the team closes and each member is told why.
- A paid solo broker's subscription is cancelled with no refund; remaining credits move to the team. A paid team with members, or a pilot, contacts support.
- A team member leaves their team before joining another. Leave team ends access and returns open leads to the managers.
- Dropped for launch: Ask manager (leads have "Needs manager"), My numbers, handover and weekly summaries.
- Android and iPhone apps are required for launch. Invites add them once APP_ANDROID_URL and APP_IOS_URL are set.

Still open: the Arabic and English solo wording audit, the WhatsApp sign-up check with a real number, store publishing and device testing.

## Release checks

Run server and app tests. Exercise a solo owner, a first invite, 2 and 14 members, a 15+ agency and a removed agent in both languages. Check permissions across web and API, then confirm on Android and iOS. Record results before release.

## Next

- Add My numbers and Working with others? for solo users without prices or checkout links.
- Add Ask manager and Leave team. Explain what remains with the team and reassign open work before exit.
- Show owners progress through invite, team style, lead sharing and first lead.

## Later

Plan opt-in data merging with duplicate handling and rollback, a handover summary and an optional weekly Telegram report for owners.
