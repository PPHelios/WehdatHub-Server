# WehdatHub User Manual (دليل استخدام WehdatHub)

Task-by-task user guides in Egyptian Arabic and plain English for **Web** (`/app`) and **Mobile App**.
Every page follows the `documento` writing rules and is verified against the real app code.

Last updated: `2026-12-23`

## Status overview

- **21 manual pages** written across all 3 batches (Arabic Egyptian colloquial + English).
- **140 fresh phone-size (`375×812` resized to `600px` WebP, `4.32 MB` total — 89.6% smaller) web screenshots** captured in `docs/manual/_assets/` (70 AR + 70 EN), populated with the official **Aqar Prime** test fixture (11 brokers, 25 units, 20 CRM leads, 2 deals, 5 campaigns, 42 campaign leads) on an isolated PGlite database (zero real customer data).
- Existing screenshots reused for Batch 2 pages from `docs/images/add-edit-unit/` and `web/static/guide/`.

### Batch 1 — Core daily workflows

| Section | Page | Surface | Route / Screen | Media |
|---|---|---|---|---|
| Home | [today-follow-ups.md](home/today-follow-ups.md) — إزاي تتابع يومك والليدز الجديدة / How to track your day and new leads | Web & App | `/app/` | `step-1` AR & EN captured |
| Leases | [manage-leases.md](leases/manage-leases.md) — إزاي تتابع عقود الإيجار وتمدّها / How to track and extend leases | Web & App | `/app/leases`, `LeasesScreen` | `step-1` AR & EN captured |
| Cold calls | [work-cold-calls.md](cold-calls/work-cold-calls.md) — إزاي تشتغل على قوائم المكالمات / How to work with cold call sheets | Web & App | `/app/cold-calls`, `ColdCallsScreen` | `step-1` AR & EN captured |
| Deals | [record-deal.md](deals/record-deal.md) — إزاي تسجّل صفقة وتتابع التحصيل / How to record a deal and track collection | Web & App | `/app/deals`, `DealsScreens` | `step-1` AR & EN captured |
| Owners | [manage-owners.md](owners/manage-owners.md) — إزاي تتابع المُلّاك وتنقل وحدة / How to manage owners and move a unit | Web & App | `/app/owners`, `OwnersScreen` | `step-1` AR & EN captured |
| Client requests | [client-requests.md](requests/client-requests.md) — إزاي تحفظ طلب عميل وتلاقي له وحدات / How to save a client request | Web & App | `/app/requests`, `ClientRequestsScreen` | `step-1` AR & EN captured |

### Batch 2 — Migrated pilot & guide workflows

| Section | Page | Surface | Route / Screen | Media |
|---|---|---|---|---|
| Units | [add-edit-unit.md](units/add-edit-unit.md) — إزاي تضيف أو تعدّل وحدة / How to add or edit a unit | Web & App | `/app/units/new` | Uses `docs/images/add-edit-unit/` |
| Units | [to-review.md](units/to-review.md) — إزاي تراجع اللي بعته من واتساب / How to review what you sent from WhatsApp | Web & App | `/app/review`, `ReviewListScreen` | Taken by `tests/browser/role-sheets.test.js` |
| Units | [owner-confirm.md](units/owner-confirm.md) — إزاي تأكد الوحدة مع المالك / How to confirm a unit with its owner | Web & App | `/app/units/confirm`, `UnitsConfirmScreen` | Taken by `tests/browser/role-sheets.test.js` |
| Leads | [client-shortlist.md](leads/client-shortlist.md) — إزاي ترشّح وحدات للعميل / How to send a client a shortlist | Web & App | `/app/compare`, `CompareScreen` | Taken by `tests/browser/role-sheets.test.js` |
| Search | [search-units.md](search/search-units.md) — إزاي تدوّر على وحدة وتصفّي النتايج / How to search for a unit and filter results | Web & App | `/app/search` | Uses `docs/images/add-edit-unit/` |
| Imports | [import-excel-and-chat.md](imports/import-excel-and-chat.md) — إزاي تحمّل وحدات من شيت إكسيل أو شات واتساب / How to import units from Excel or WhatsApp chat | Web (desktop) | `/app/import` | Uses `web/static/guide/` |
| Leads | [manage-leads.md](leads/manage-leads.md) — إزاي تضيف ليد وتتابع مراحله / How to add a lead and track its stage | Web & App | `/app/leads` | Uses `web/static/guide/` |

### Batch 3 — Remaining screens

| Section | Page | Surface | Route / Screen | Media |
|---|---|---|---|---|
| Catalogue | [browse-catalogue.md](catalogue/browse-catalogue.md) — إزاي تتصفح المشاريع وتبعت عرض للعميل / How to browse projects and send to a client | Web & App | `/app/catalogue`, `CatalogueScreens` | `step-1` AR & EN captured |
| Ads | [prepare-ad.md](ads/prepare-ad.md) — إزاي تجهّز إعلان وتظبط شكل إعلانات الشركة / How to prepare an ad and set agency ad style | Web & App | `/app/ads`, `PrepareAdScreen` | `step-1` AR & EN captured |
| Leads | [appointments.md](leads/appointments.md) — إزاي تحجز معاينة وتتابعها / How to book and follow a showing | Web | `/app/calendar` | No screenshots yet |
| Leads | [portal-enquiries.md](leads/portal-enquiries.md) — إزاي تحوّل استفسار من البوابات لليد / How to turn a portal enquiry into a lead | Web & App | `/app/leads?tab=portal`, `PortalEnquiryScreen` | `step-1` AR & EN captured |
| Commissions | [track-commissions.md](commissions/track-commissions.md) — إزاي تتابع العمولات والمبالغ المستحقة / How to track commissions and overdue money | Web | `/app/commissions` | `step-1` AR & EN captured |
| Team | [manage-team.md](team/manage-team.md) — إزاي تدير فريقك وقواعد توزيع الليدز / How to manage your team and lead rules | Web & App | `/app/team`, `TeamScreen`, `LeadRulesScreen` | `step-1` AR & EN captured |
| Settings | [manage-settings.md](settings/manage-settings.md) — إزاي تظبط اللغة والمظهر والتنبيهات / How to change language, theme, and alerts | Web & App | `/app/settings`, `SettingsHubScreen` | `step-1` AR & EN captured |
| Map | [use-map.md](map/use-map.md) — إزاي تدوّر على الوحدات على الخريطة / How to browse units on the map | Web & App | `/app/map`, `MapScreen` | `step-1` AR & EN captured |

## Pending media follow-ups

- Remaining interactive captures (states that need richer seeded records such as active deals, assigned leases, or cold-call runs) and short GIFs (`5–20 s`).
- Mobile app emulator captures against a **local test API** (the installed debug APK was installed on `Medium_Phone_API_37.0`, which is currently running, but we did not sign in against production to keep everything strictly test-data-only).
