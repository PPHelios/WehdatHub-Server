# Ad Studio — Prepare ad + Ads page + compound ad library

Status (2026-11-28): phase 1 (library, owner editor, warnings) in PR #276; phase 2 (Prepare ad, ad photos with the logo,
logo switch on Send photos, usage events, Adoption tab row) built on `feat/ad-studio`; phase 3 (Ads page: Compounds, Ad style, Logo tabs; owner and managers only) and 2b (post and listing formats from real Facebook, Dubizzle, Bayut, Property Finder and Nawy ads) built too; phase 4 (owner review queue: adopt, edit then adopt, dismiss) built. Phase 5 (the app) next. Web first; the mobile app follows in phase 5.

## 1. What the broker gets

From a unit, **Prepare ad**: pick the platform, get ready text and photos, edit the text, copy or share. One minute instead of
Canva + typing. Owners and managers set the logo look and the compound descriptions once, on one **Ads** page.

Decisions already taken with the owner:

| Topic | Decision |
|---|---|
| Surface | Web (`/app`) first, app later |
| Language (AR / EN / both) | Broker's choice per ad, remembered per platform |
| Logo on photos | Broker's choice per ad, remembered per platform; on by default everywhere except portals (Dubizzle accepts watermarked photos) |
| Hide price | Broker's choice per ad (show / "on request" / down payment only) |
| Compound text | One paragraph per compound (short + long, AR + EN), not phrase lists |
| Library | WehdatHub default; each agency may keep **one** own version per compound |
| Sharing | Agency versions go to the owner's review queue automatically, no consent switch; only the owner approves what enters the library |
| Where ad settings live | One **Ads** page with tabs, not the Catalogue (Catalogue stays for primary sales) |
| Seed | `db/data/compound-ads-2026-11-28.json`: 266 compounds, 176 ad-ready, 90 held (no paragraph) |

## 2. Screens

### 2.1 Prepare ad — `/app/units/:code/ad` (any role that may share the unit; active units only)

```
[Facebook] [Instagram] [WhatsApp status] [Dubizzle] [Property portal]   ← platform chips
Language: (AR) (EN) (Both)    Logo on photos: [on/off]    Price: (show) (on request) (down payment)
Contact: (my number) (agency number) (none)
Hook:  [استلام فوري] [متشطب] [تقسيط]  ← only hooks the unit's data supports
┌ photos: tap to pick, drag to order, first = cover ┐   (preview shows the logo when on)
┌ text (editable textarea, live from the choices)   ┐
[📋 Copy text]  [📤 Share photos + text]  [⬇️ Download photos]
✏️ Edit agency version of <compound>                (owner/manager/solo only → Ads page)
```

- Entry: a new **📣 Prepare ad** button on the unit page next to Flyer / Send photos.
- Platform presets (defaults only, broker can change everything):

| Platform | Lang | Logo | Contact | Compound text | Hashtags | Photo crop | Max photos |
|---|---|---|---|---|---|---|---|
| Facebook | AR | on | my number | short | 3 | original | 10 |
| Instagram | both | on | my number | one-liner | all (≤ 15) | 4:5 | 10 |
| WhatsApp status | AR | on | my number | one-liner | none | original | 4 |
| Dubizzle | AR | on | none (own field) | long | none | landscape | 10 |
| Property portal | both | off | none | long | none | landscape | 10 |

- The broker's last choice per platform is remembered (cookie `aq_ad_prefs`, same style as `aq_client_lang`).

### 2.2 Ads page — `/app/ads` (owner, manager, solo: edit; team lead: read; others: 404)

Tabs:

1. **Logo** — corner (4) + centre, size S/M/L, opacity 30–100 %, live on a sample photo of the agency's own units.
   Uploading the logo stays owner-only (`services/agencyLogo.js`); a manager without a logo sees "Ask the owner to add the logo in Settings".
2. **Ad style** — blocks on/off and order (hook, unit facts, payment, compound, agency line, contact, hashtags), a free
   intro and outro (AR/EN), a one-line agency bio, extra default hashtags.
3. **Compounds** — search (AR / EN / Franco, existing place matching), filters **Our units** (default) / **Customized** /
   **No description**, a status chip per row: `WehdatHub` · `Ours` · `WehdatHub updated` · `Missing`.
   Detail `/app/ads/compounds/:placeId`: WehdatHub version read-only with **Copy to ours**, our version (short + long, AR/EN
   tabs, hashtags), a live preview on one of our units, **Back to WehdatHub version**, a compare view when `WehdatHub updated`.

### 2.3 Owner — `/app/owner/library` (existing page, new **Compound ads** tab)

- Edit the WehdatHub version of any compound (bumps its `version`).
- Queue: agency versions not yet reviewed, newest first, "used by N agencies", **Adopt** (copies into the library, optional
  edit first) / **Dismiss**. Agency name hidden in the queue.
- Missing compounds written by agencies (no library row) are in the same queue.

## 3. How the text is built (`domain/adText.js`, pure)

`buildAd(listing, { library, agencyText, settings, broker, agency }, { platform, lang, price, contact, hooks })` → `{ text, hashtags }`.

1. Blocks in the agency's order; a block with no data is dropped, never `N/A`.
2. Unit facts and payment come from `Describe` (`domain/describe.js`, the same client-safe lines as `clientCopy`):
   never the owner's phone, the address, the unit number, the floor or secret details.
3. Compound block: agency version → WehdatHub version (`ad_ready` only) → a one-liner built from data
   (`<name> by <developer> · <district>`) → nothing.
4. `lang: "both"` = the Arabic ad, a blank line, then the English ad. Free text is never machine-translated: a missing
   language falls back to the other only for names; paragraphs are dropped.
5. Hooks offered only when the data backs them (delivery ready → استلام فوري, finishing set → متشطب, plan present →
   تقسيط, resale → ريسيل). No free-form claims from the list.
6. Hashtags: compound (library/agency) + unit type + purpose (`#شقة_للبيع`) + agency extras, deduped, platform cap.
7. Price: `show` = formatted price + currency (`domain/fx.js` rules), `request` = "السعر عند التواصل", `down` = down payment
   only, hidden when there is no down payment data.

## 4. Photos with the logo (`lib/watermark.js`)

- `GET /app/units/:code/photos/:id?brand=1&fit=square|portrait|landscape` — same access check as the current photo route.
- `sharp` composite in memory (no disk, no storage write): resize to ≤ 1600 px, crop for `fit`, logo per agency settings.
- Logo buffer cached in memory by URL (small Map, cleared on logo change). `Cache-Control: private, max-age=3600`.
- Rate limit per broker (reuse `RateLimit`), like the flyer.
- No logo → clean photo + notice; never an error.
- **Send photos to a client** gets the same **Logo on photos** switch (broker's choice, remembered).

## 5. Data

| Change | Where |
|---|---|
| `compound_ad_texts` — WehdatHub library: `place_id` PK → `map_places`, `short_en/ar`, `long_en/ar`, `developer_ar`, `district_en/ar`, `hashtags text[]`, `ad_ready`, `version int`, `source jsonb`, `updated_at` | migration 153, RLS on, no grants |
| `agency_compound_ad_texts` — PK (`agency_id`, `place_id`): same text fields, `based_on_version`, `updated_by`, `updated_at`, `reviewed_at`, `review` (`pending`/`adopted`/`dismissed`) | migration 153, RLS on |
| `agencies.ad_settings jsonb DEFAULT '{}'` — logo position/size/opacity, blocks, intro/outro, bio, extra hashtags | migration 153 |
| Seed loader: `db/data/compound-ads-2026-11-28.json` → `compound_ad_texts`, match `map_places` by `id`, then `name_key`; unmatched rows (12 new compounds) skipped and logged | migration 154 (`.js`, re-runnable, like 115) |
| Cleaning script kept for the next export | `scripts/clean-compound-ads.js <seed.json> <out.json>` |

Hard limits on any compound text: ≤ 600 chars short / 1,500 long, ≤ 20 hashtags, HTML escaped. Everything else is a
**warning, never a block** (section 5.1).

### 5.1 Private / stale data warnings (`domain/adWarnings.js`, pure)

- `scan(text, { mode, privateValues, allowedPhones })` → `[{ kind, start, end, match }]`; `segments(text, warnings)` splits
  the text so the page can show the same text with `<mark>` on each flagged part, plus one line per warning.
- Never blocks: the save or copy always goes through; the warnings show after save (editors) or live under the textarea (Prepare ad).
- Kinds and tight rules (built to avoid false flags):

| Kind | Flags | Does **not** flag |
|---|---|---|
| `phone` | Egyptian mobiles `01[0125]` + 8 digits (spaces/dashes, `+20`/`0020`, Arabic digits), Cairo/Alex landlines `02`/`03` + 8 digits | areas (`18,306 sqm`), road numbers (`Road 90`), `R7`, counts, years |
| `price` | a number next to a currency (`EGP`, `جنيه`, `ج.م`, `$`, `USD`, `دولار`, `€`), or a number right after `سعر`/`price`/`starting from`/`يبدأ من` | `6.5 million sqm`, `1,250 feddans`, `80%` green area |
| `payment` (compound mode) | `مقدم 10%`, `10% down payment`, `تقسيط على 8 سنين`, `installments over 8 years` | percentages not tied to payment words |
| `date` (compound mode) | a year 2020–2049 within a few words of `تسليم`/`استلام`/`delivery`/`handover` | `Vision 2030`, years with no delivery word |
| `status` (compound mode) | `ready to move`, `جاهز للسكن`, `استلام فوري`, `immediate delivery` | `delivered`, `established` |
| `contact` | emails, links (`http`, `www.`) | — |
| `private` (ad mode) | an exact match of this unit's owner phone, address, unit number or floor, and any phone not in `allowedPhones` (broker + agency numbers) | the broker's or agency's own number |

- Ad mode skips `price`/`payment`/`date`/`status`: prices and payment plans belong in an ad.
- Every rule has a "should flag" and a "must not flag" test (seed texts are the must-not-flag corpus: the 176 ad-ready
  compounds produce zero warnings).

### 5.2 Analytics, errors and performance (reuse what exists)

| Need | Where | What |
|---|---|---|
| Adoption / usage | `usage_events` via `lib/usageLog.record` (channel `web` / `server`) | `ad_open`, `ad_copy`, `ad_share`, `ad_download`, `ad_photo_brand`, `ads_settings_save`, `compound_ad_save` (agency), `compound_ad_library_save` (owner), `compound_ad_adopt`, `compound_ad_dismiss`; meta: `platform`, `lang`, `logo`, `price`, `warnings` (count), `edited` (bool), `photos` (count), `source` (agency/library/none) — never text, names or phones |
| Browser-side events (copy, share) | new `POST /app/usage-events` (same CSRF + rate limit as `/app/client-error`), web allowlist only | Copy and share happen in the browser |
| Errors | `lib/errorReports.capture` (server errors via the error handler; browser errors via `/app/client-error`, already automatic) | `source: "ads"` on Ad Studio failures (watermark, build) with `{ platform, step }` |
| Performance | `lib/slowRequests` (already logs pages > `SLOW_REQUEST_MS`) + `ms` on `ad_photo_brand` / `ad_open` | watermark time per photo, page build time |
| Bugs from brokers | existing **Report a problem** link on every page | — |
| Owner view | Owner board **Adoption** tab: add `ad_studio` (brokers who copied/shared an ad) next to search/unit/import; **Health** tab already lists errors by source | weekly: ads made per platform, logo on %, warnings shown vs. kept |

`logOperation(... "ad_prepared", { platform, lang, logo, price })` stays as the audit trail per unit (no client data); it
feeds the later "sold unit still advertised" reminder.

## 6. Phases (each one a PR, green on `test:ci`)

| # | Scope | Done when |
|---|---|---|
| 1 | Migrations 153/154, `services/compoundAds.js` (library read, agency override, resolve), owner **Compound ads** tab (edit library) | Seed loaded in the test DB; owner edits bump version |
| 2 | `domain/adText.js`, Prepare ad page, `lib/watermark.js`, logo switch on Send photos | A broker posts a Facebook ad end to end on a seeded unit |
| 3 | Ads page: Logo, Ad style, Compounds tabs + compare view | Manager customizes Mivida; Prepare ad uses it |
| 4 | Owner queue (adopt / dismiss), "WehdatHub updated" chip | Adopted text appears for other agencies |
| 5 | App parity: `/api/v1` endpoints + screens in `WehdatHub-App` | Same flows in the app |

Later (not in this plan): lead tracking per platform (short link per ad), "sold unit still advertised" reminder,
multi-unit posts, repost reminder, enriching the 90 held compounds.

## 7. Repo rules this touches

- New tables → `ENABLE ROW LEVEL SECURITY`; migration filenames in `ARCHITECTURE_MANIFEST.md`; `npm run schema:reference`.
- New routes file `web/routes/ads.js` → `docs/app-parity.json`; new pages → `tests/parity/web-app-parity.json`
  (`web-only: phase 5` until the app ships).
- No new env vars planned. No AI calls, no credits.
- `FEATURE_REGISTRY.md`: new rows for Prepare ad, Ads page, compound library.
- Role checks through `lib/authz` (`isManager`, `isAgencyOwner`, `isCrmOwner`); no `plan.id` checks (feature open to every tier).
- User text in Egyptian Arabic + English per the `documento` skill; a manual page for Prepare ad after phase 2.

## 8. Tests

- `tests/unit/ad-text.test.js`: empty blocks vanish; `both` order; price modes; hooks only with data; no owner phone,
  address or secret details in any platform output (privacy guard); hashtag cap/dedupe.
- `tests/unit/watermark.test.js`: logo lands in the chosen corner on a generated image; no logo → same bytes size class, no throw.
- `tests/web/ads.test.js`: roles (broker 404 on `/app/ads`, team lead read-only, manager edit); compound text with a phone refused;
  agency version wins over library; reset to WehdatHub version.
- `tests/web/prepare-ad.test.js`: page renders for each platform; inactive unit 404; `ad_prepared` logged without PII.
- Migration test: seed loads, re-run is a no-op, unmatched rows logged.

## 9. Risks and answers

| Risk | Answer |
|---|---|
| CPU on the free Render plan (logo on 10 photos) | ≤ 1600 px, in memory, per-broker rate limit, browser cache 1 h; photos fetched one by one (serial, like uploads) |
| Wrong or stale compound facts | Only 176 verified compounds have paragraphs; prices/phones/"ready to move" refused; owner approval for the library |
| Bold claims rejected by portals | Softened in the seed; the review queue is the gate for new text |
| Agency text leaking another agency's identity | Queue hides the agency; the phone/price filter runs on save |
| Ad text exposing private unit data | Built only from `Describe` client-safe lines; privacy test on every platform |

## 10. Seed file notes (from the 2026-11-28 cleaning)

- 23 hand edits: "ready to move" removed (unit-level fact), 5 bold claims softened (Badya, Hyde Park, IL Monte Galala,
  Sarai, Allegria). "Africa's tallest" (Iconic Tower) kept as a public fact.
- 90 base-facts compounds held: one-liner + hashtags only until enriched.
- 19 ad-ready compounds keep brand names in Latin inside Arabic text (R7, Club S, O West): normal in Egyptian ads.
- Arabic developer name found for 200 of 253 compounds with a developer; the rest show the English name.
- Area normalized to feddans where the source had a number (144 of 266).
- Left for the location data, not this feature: 4 compounds without a pin, 8 shared pins, the 12 new and 8 renamed
  compounds, the "كمبوند لاميرادا" alias on IL Bosco City, 5 current compounds missing from the export
  (Palm Hills New Cairo (PK1), The Allegria, Dyar (Sabbour), Garden City New Cairo, La Nuova Vista).
