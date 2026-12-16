# Web Parity To-Do (from Mobile App UX/UI Changes)

Track every UX, UI, and copy improvement made in `WehdatHub-App` (and shared flows) that should be mirrored or verified on the server-rendered web app (`WehdatHub-Server/web/`).

> Note: Server-side assistant/search fixes (`assistantQuery.js`, `assistantRouter.js`, `searchShortcuts.js`, `projectSearch.js`, `projectAnswer.js`) already apply to both surfaces automatically; items below are the **UI / client / copy** changes to bring to web.

## 1. Auth & Onboarding
- [ ] **Arabic RTL text alignment on Login**: Verify `/app/login` labels and helper copy align right when language is Arabic.
- [ ] **Welcome / Onboarding carousel**: Verify Next button advances slides immediately in sync with pagination dots.

## 2. Search Home, Shortcuts & Scope
- [ ] **Shortcuts visual hierarchy**:
  - Group rows that open a submenu keep a side chevron (`>`).
  - Direct-action question rows use a send icon with no chevron.
  - "All questions" (`كل الأسئلة` / `All questions`) renders as a borderless inline link, not a card/button row.
- [ ] **Auto-scroll on opening Search shortcuts**: Clicking "Search shortcuts" opens the list and scrolls so the first question group sits at the top of the screen.
- [ ] **Me vs Agency scope**: When Home scope is toggled between `me` and `agency`, pass the selected scope to shortcuts and assistant requests so owners viewing "Me" see broker-level shortcuts and answers.
- [ ] **Follow-up suggestions separation**: Render "Ask next" (`اسأل كمان`) in its own card/section below the answer card rather than inside it, with send icons (no chevrons) on direct questions.

## 3. Answer Cards, Actions & Buttons
- [ ] **Consistent light action buttons**: Use the light secondary button style consistently for in-card action/link buttons (avoid mixing dark and light green).
- [ ] **Clearer action labels**: Replace literal `"Open"` / `"افتح"` with `"More details"` / `"تفاصيل أكتر"` (and `"Manage leads"` / `"إدارة الليدز"` for queue links); omit the link when count is `0`.
- [ ] **No clipped/ellipsized Arabic button labels**: Ensure 2-word Arabic buttons (e.g. `تفاصيل أكتر`, `جدول الأسعار`) don't wrap or clip with `...`.
- [ ] **Answer footer actions**: Use compact icon buttons for Share / Edit; clicking Edit populates the search box with the query and focuses the input.

## 4. Leads & CRM Cards
- [ ] **Multi-group "Needs attention / Stuck leads" layout**: When multiple groups are returned, show a summary metric grid at the top and collapsible per-group sections to avoid long scrolling; localize lead stage names.
- [ ] **Deduplicate queue headers & remove lead/owner avatars**:
  - Omit repeated queue titles, counts, and duplicate open-list buttons when a single queue already has its main header and bottom `"View all leads"` link.
  - Remove avatars from lead rows, client-match cards, and property owner cards/profiles (keep avatars only for brokers/team members).
  - Style queue & client-match leads as structured mini-cards with stage/match pills, ref caption, single-line broker label + wait duration, and a divider before row actions.

## 5. Prices & Price-per-m² Views
- [ ] **Prices per m² page**: Use a structured 2-line row layout with tabular numbers (`tabular-nums`) for areas/compounds.
- [ ] **Price range chart**:
  - Update quick-search question wording to `الأسعار في {area}`.
  - Show a Min / Median / Max summary strip, 4 rounded plain-word tappable horizontal price brackets (e.g. `أقل من 5 مليون`, `من 5 لـ 8 مليون`, `أكتر من 12 مليون`) with unit counts, and a centered Sale / Rent toggle when not specified.
  - Prioritize units updated/confirmed within the last 90 days, exclude extreme price outliers (`< 1/3×` or `> 3×` median), and show a clickable review note when older or unusual-price units were excluded.
- [ ] **Compound / area breakdown rows**: Stack long compound/area names and average/count values onto 2 lines so names aren't cropped; clicking a row launches the unit search in chat.

## 6. Unit Cards & Unit Details
- [ ] **Restructured unit card**: Single header row (deal + type on start, code + owner tag on end), price + price per m² row, specs row, and logically ordered chips (`finishing` → `furnishing` → `تقسيط` → `استلام فوري / استلام YYYY` → `حديقة خاصة`), keeping full-height photo.
- [ ] **Unit detail payment plan**: Show `Installments` (`تقسيط`) and delivery pills at the top plus the payment plan summary (down payment, installment amount, duration) on unit detail pages.
- [ ] **Symmetric owner contact bar**: Remove the owner avatar and place the WhatsApp button on one side, centered owner name and phone in the middle, and Call button on the other side, with both action buttons using the same light green styling.
- [ ] **Price anomaly warning badge**: Show a warning banner on the unit detail page when its price/m² is 40%+ below or 60%+ above the compound/area median.

## 7. Global Chart Styling
- [ ] **Unified translucent emerald gradients**: Apply soft translucent emerald tracks, capsule proportions (`12px` bars), RTL-aware base-to-tip airy emerald gradients (`0.14 → 0.62`, highlighted `0.26 → 0.90`), and a crisp `2px` leading-edge emerald tip cap across all vertical and horizontal bar, trend, share, pipeline, weekly deal, and stat progress charts.
