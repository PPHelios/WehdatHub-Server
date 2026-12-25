// web/routes/map.js — The map. Brokers (/app/map): a pin per compound that has units they can see, with the number of units,
// a search box with suggestions and filters (sale or rent, rooms, unit type, budget); tapping a pin slides up its unit list.
// The CRM owner (/app/owner/map): places, coordinates (pin drop or a pasted Google Maps link), aliases and the first seed.
// Tiles come from one .pmtiles file in Cloudflare R2 (MAP_TILES_URL); the browser reads only the pieces it shows.
"use strict";
const { roomsOf } = require("../../domain/fieldRules");

const Kit = require("../views/kit");

const { guidedEmpty } = require("../views/empty");
const { icon } = require("../icons");

const fs = require("fs");
const path = require("path");
const Dash = require("../../services/dashboards");
const Maps = require("../../services/mapPlaces");
const Lookup = require("../../services/placeLookup");
const MapRules = require("../../domain/mapPlaces");
const Describe = require("../../domain/describe");
const Store = require("../../lib/listingStore");
const DealRules = require("../../domain/dealType");
const { html, raw } = require("../html");

const { L } = require("../../lib/copy");
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
// The first list: places read from the map file (scripts/build-map-seed.js), and a few the owner supplied by hand that the map file lacks.
const SEED_FILES = ["extra.json", "places.json"].map((f) => path.join(__dirname, "..", "..", "data", "map-seed", f));

const labels = (table, lang) => Object.fromEntries(Object.entries(table).map(([k, v]) => [k, lang === "en" ? v[1] : v[0]]));

/** Words the page script needs, in the viewer's language. */
const words = (lang) => ({
  units: L(lang, "وحدة", "units"),
  none: L(lang, "مفيش وحدات بالفلاتر دي.", "No units match these filters."),
  any: L(lang, "الكل", "Any"),
  more: L(lang, "فيه وحدات أكتر في المكان ده، افتح البحث.", "More units here: open Search."),
  nothing: L(lang, "مفيش نتايج", "No matches"),
  mapOff: L(lang, "الخريطة مش متفعّلة لسه. كلّم مدير الحساب أو الدعم عشان تتفعّل، وفي الوقت ده دوّر على الوحدات من صفحة الوحدات.", "The map is not turned on yet. Ask your account manager or support to turn it on; meanwhile find units from the Units page."),
  loadFail: L(lang, "الخريطة ماحمّلتش. جرّب تاني.", "The map did not load. Try again."),
  egp: L(lang, "ج.م", "EGP"),
  k: L(lang, "ألف", "K"),
  m: L(lang, "مليون", "M"),
  from: L(lang, "من", "From"),
  to: L(lang, "إلى", "to"),
  allBudget: L(lang, "أي ميزانية", "Any budget"),
  types: labels(Describe.TYPE_LABELS, lang),
  finishing: labels(Describe.FINISHING_LABELS, lang),
  furnishing: labels(Describe.FURNISHING_LABELS, lang)
});

const ERRORS = (lang) => ({
  name: L(lang, "اكتب اسم المكان بالعربي أو الإنجليزي.", "Enter the place name in Arabic or English."),
  coords: L(lang, "اكتب الإحداثيات أو الصق رابط جوجل ماب.", "Enter the coordinates or paste a Google Maps link."),
  outside_egypt: L(lang, "الإحداثيات برة مصر.", "These coordinates are outside Egypt."),
  link_short: L(lang, "الرابط مختصر. افتحه في جوجل ماب وانسخ الرابط الكامل.", "That is a short link. Open it in Google Maps and copy the full link."),
  link_unreadable: L(lang, "مش قادر أقرأ الرابط ده.", "I can't read that link."),
  duplicate: L(lang, "المكان ده موجود بالفعل. الأماكن المشابهة تحت، دوس على واحد تعدله.", "That place already exists. The similar places are listed below: tap one to edit it."),
  missing: L(lang, "المكان مش موجود.", "That place was not found."),
  needs_area: L(lang, "اختار المنطقة. كل كمبوند لازم يكون ليه منطقة.", "Pick the area. Every compound needs one."),
  bad_subzone: L(lang, "المنطقة الفرعية مش تابعة للمنطقة دي.", "That sub-zone is not under this area.")
});

// ---- Brokers -------------------------------------------------------------

function filterBar(lang) {
  const rooms = [["", L(lang, "الكل", "Any")], ["1", "1"], ["2", "2"], ["3", "3"], ["4", "4"], ["5", "5+"]];
  return html`<div class="map-filters" data-map-filters>
  <div class="seg-row" role="group" aria-label="${L(lang, "بيع أو إيجار", "Sale or rent")}">
    ${Kit.chip({ text: L(lang, "الكل", "All"), pressed: true, cls: "on", data: { "f-type": "" } })}
    ${Kit.chip({ text: L(lang, "بيع", "Sale"), data: { "f-type": "sale" } })}
    ${Kit.chip({ text: L(lang, "إيجار", "Rent"), data: { "f-type": "rent" } })}
  </div>
  <div class="seg-row" role="group" aria-label="${L(lang, "الغرف", "Rooms")}"><span class="muted ui-small">${L(lang, "غرف", "Rooms")}</span>
    ${rooms.map(([v, t]) => Kit.chip({ text: t, pressed: v === "", cls: v === "" ? "on" : "", data: { "f-rooms": v } }))}
  </div>
  <label class="map-field"><span class="muted ui-small">${L(lang, "نوع الوحدة", "Unit type")}</span><select data-f-ptype><option value="">${L(lang, "الكل", "Any")}</option></select></label>
  <label class="map-field"><span class="muted ui-small">${L(lang, "التشطيب", "Finishing")}</span><select data-f-fin><option value="">${L(lang, "الكل", "Any")}</option>${Object.entries(labels(Describe.FINISHING_LABELS, lang)).map(([k, t]) => html`<option value="${k}">${t}</option>`)}<option value="none">${L(lang, "مش محدد", "Not stated")}</option></select></label>
  <label class="map-field"><span class="muted ui-small">${L(lang, "الفرش", "Furnishing")}</span><select data-f-furn><option value="">${L(lang, "الكل", "Any")}</option>${Object.entries(labels(Describe.FURNISHING_LABELS, lang)).map(([k, t]) => html`<option value="${k}">${t}</option>`)}<option value="none">${L(lang, "مش محدد", "Not stated")}</option></select></label>
  <label class="map-field"><span class="muted ui-small">${L(lang, "نوع الصفقة", "Deal type")}</span><select data-f-deal><option value="">${L(lang, "الكل", "Any")}</option>${DealRules.DEALS.map((d) => html`<option value="${d}">${DealRules.label(d, lang)}</option>`)}</select></label>
  <div class="map-budget" data-budget hidden>
    <div class="row between"><span class="muted ui-small">${L(lang, "الميزانية", "Budget")}</span><output data-budget-text></output></div>
    <div class="row budget-boxes">
      <label class="map-field"><span class="muted ui-small">${L(lang, "من", "From")}</span><input data-pmin-box inputmode="text" dir="ltr" autocomplete="off" placeholder="${L(lang, "مثلا 3m", "e.g. 3m")}"></label>
      <label class="map-field"><span class="muted ui-small">${L(lang, "إلى", "To")}</span><input data-pmax-box inputmode="text" dir="ltr" autocomplete="off" placeholder="${L(lang, "مثلا 6m", "e.g. 6m")}"></label>
    </div>
    <div class="dual"><div class="dual-fill" data-dual-fill></div>
      <input type="range" data-f-pmin min="0" max="100" value="0" aria-label="${L(lang, "أقل ميزانية", "Minimum budget")}">
      <input type="range" data-f-pmax min="0" max="100" value="100" aria-label="${L(lang, "أعلى ميزانية", "Maximum budget")}">
    </div>
  </div>
</div>`;
}

function mapPage(lang, tilesUrl) {
  const heading = Kit.pageHeading({ title: L(lang, "الخريطة", "Map"), glyph: "pin" });
  if (!tilesUrl) return html`${heading}${guidedEmpty({
    symbol: "pin", title: words(lang).mapOff,
    text: L(lang, "تقدر تدور على الوحدات من المخزون.", "You can still browse and filter units in inventory."),
    href: "/app/units", label: L(lang, "افتح الوحدات", "Browse units")
  })}`;
  return html`${heading}<section class="mapapp" data-mapapp data-pins="/app/map/pins" data-place="/app/map/place/" data-tiles="${tilesUrl}" data-lang="${lang}" data-i18n="${JSON.stringify(words(lang))}">
  <div class="map-top map-toolbar">
    <div class="map-search">
      ${icon("search", 18)}
      <input type="search" data-map-q autocomplete="off" inputmode="search" placeholder="${L(lang, "ابحث عن كمبوند…", "Search a compound…")}" aria-label="${L(lang, "ابحث عن كمبوند", "Search a compound")}" role="combobox" aria-expanded="false" aria-controls="map-suggest">
      <ul id="map-suggest" class="map-suggest" data-map-suggest role="listbox" hidden></ul>
    </div>
    ${Kit.button({ label: L(lang, "فلاتر", "Filters"), type: "button", variant: "quiet", size: "sm", data: { "map-filter-toggle": true }, attrs: { "aria-expanded": "false" } })}
  </div>
  ${filterBar(lang)}
  <p class="muted ui-small map-count" data-map-count aria-live="polite"></p>
  <div class="map-view" data-map role="application" aria-label="${L(lang, "خريطة المشاريع", "Projects map")}"></div>
  <aside class="ui-card map-drawer" data-map-drawer hidden aria-live="polite">
    <header class="row between"><strong data-drawer-title></strong>${Kit.button({ label: "✕", type: "button", variant: "quiet", size: "sm", data: { "drawer-close": true }, attrs: { "aria-label": L(lang, "إغلاق", "Close") } })}</header>
    <div data-drawer-body></div>
  </aside>
  <p class="muted ui-small map-credit">© OpenStreetMap contributors · Protomaps</p>
</section>`;
}

function drawerBody(lang, units, place, covers = new Map()) {
  if (!units.length) return html`<p class="muted">${words(lang).none}</p>`;
  return html`<ul class="map-units">${units.map((u) => {
    const price = Describe.money(u.price_value, lang) || u.price_display || "—";
    const facts = [Describe.typeLabel(u, lang), roomsOf(u) != null ? `${roomsOf(u)} ${L(lang, "غرف", "bd")}` : "", u.area_value ? `${Math.round(u.area_value)} ${L(lang, "م²", "m²")}` : ""].filter(Boolean).join(" · ");
    const kind = u.listing_type === "rent" ? "rent" : "sale";
    const cover = covers.get(u.id);
    return html`<li data-unit="${u.code}"><a href="/app/units/${encodeURIComponent(u.code)}" class="map-row">${cover ? html`<img class="map-thumb" src="${cover.thumb}" alt="" loading="lazy" width="88" height="66">` : ""}<span class="map-body"><span class="map-top"><strong dir="ltr">${u.code}</strong><span class="badge ${kind}" data-listing-type="${kind}">${kind === "rent" ? L(lang, "إيجار", "Rent") : L(lang, "بيع", "Sale")}</span></span><span class="map-facts">${facts}</span><span class="map-price">${price}</span></span></a></li>`;
  })}</ul>${place ? "" : ""}`;
}

// ---- The CRM owner ---------------------------------------------------------

function placeForm(lang, p, areas = []) {
  const v = p || {};
  const tops = areas.filter((a) => !a.parent_id);
  const name = (a) => a.name_en || a.name_ar;
  const subs = areas.filter((a) => a.parent_id);
  return html`<form method="post" action="${v.id ? `/app/owner/map/${v.id}` : "/app/owner/map"}" class="ui-card stack" data-place-form>
  <h2>${v.id ? L(lang, "تعديل مكان", "Edit place") : L(lang, "إضافة مكان", "Add a place")}</h2>
  <div class="grid">
    <label>${L(lang, "الاسم بالإنجليزي", "English name")}<input name="name_en" value="${v.name_en || ""}" maxlength="120" dir="ltr"></label>
    <label>${L(lang, "الاسم بالعربي", "Arabic name")}<input name="name_ar" value="${v.name_ar || ""}" maxlength="120"></label>
    <label>${L(lang, "المطور", "Developer")}<input name="developer" value="${v.developer || ""}" maxlength="120"></label>
    <label>${L(lang, "المنطقة *", "Area *")}<select name="area_id" required><option value="">—</option>${tops.map((a) => html`<option value="${a.id}"${v.area_id === a.id ? raw(" selected") : ""}>${name(a)}</option>`)}</select></label>
    <label>${L(lang, "منطقة فرعية (اختياري)", "Sub-zone (optional)")}<select name="subzone_id"><option value="">—</option>${tops.map((t) => html`<optgroup label="${name(t)}">${subs.filter((s2) => s2.parent_id === t.id).map((a) => html`<option value="${a.id}"${v.subzone_id === a.id ? raw(" selected") : ""}>${name(a)}</option>`)}</optgroup>`)}</select></label>
    <label>${L(lang, "الحي (نص قديم)", "District (old text)")}<input name="district" value="${v.district || ""}" maxlength="120"></label>
    <label>${L(lang, "خط العرض", "Latitude")}<input name="lat" value="${v.lat ?? ""}" inputmode="decimal" dir="ltr" data-lat></label>
    <label>${L(lang, "خط الطول", "Longitude")}<input name="lng" value="${v.lng ?? ""}" inputmode="decimal" dir="ltr" data-lng></label>
  </div>
  <label>${L(lang, "أو الصق رابط جوجل ماب الكامل", "Or paste the full Google Maps link")}<input name="maps_link" inputmode="url" dir="ltr" placeholder="https://www.google.com/maps/…@30.01,31.49"></label>
  <label>${L(lang, "أسماء تانية (بفاصلة)", "Other names (comma separated)")}<input name="aliases" value="${(v.aliases || []).join(", ")}" maxlength="400"></label>
  <label class="row"><input type="checkbox" name="verified" ${v.verified ? raw("checked") : ""}> ${L(lang, "راجعت الإحداثيات", "Coordinates checked")}</label>
  <p class="muted ui-small">${L(lang, "ممكن تدوس على الخريطة تحت عشان تحط الدبوس.", "You can also tap the map below to drop the pin.")}</p>
  ${Kit.button({ label: L(lang, "حفظ", "Save") })}${v.id ? html` ${Kit.button({ href: "/app/owner/map", label: L(lang, "إلغاء", "Cancel"), variant: "quiet" })}` : ""}
</form>`;
}

/** The approval queue: unit names that are not on the approved list yet (own page, CRM owner only). */
async function queuePage(req, pool, lang) {
  const unmatched = await Maps.unmatched(pool, 30);
  const msg = String(req.query.msg || "");
  const err = ERRORS(lang)[String(req.query.err || "")];
  const notice = err ? html`<p class="warn" role="alert">${err}</p>` : msg ? html`<p class="ok" role="status">${L(lang, { alias: "اتضاف الاسم.", approved: "اتعتمد.", dismissed: `اتشالت من ${req.query.n || 0} وحدة.` }[msg] || "تمام.", { alias: "Name added.", approved: "Approved.", dismissed: `Removed from ${req.query.n || 0} units.` }[msg] || "Done.")}</p>` : "";
  return html`${Kit.pageHeading({ title: L(lang, "طابور الاعتماد", "Approval queue"), glyph: "check" })}
${notice}
<section class="ui-card stack" id="unmatched"><h2>${L(lang, "أسماء عليها وحدات ومالهاش مكان", "Unit names with no place")}</h2>
  ${unmatched.length
    ? html`<ul class="stack">${unmatched.map((r) => html`<li data-unmatched><strong>${r.name}</strong> <span class="muted">${r.other} · ${r.n} ${L(lang, "وحدة", "units")} · ${r.agencies} ${L(lang, "مكتب", "agencies")}</span>
      ${r.hint ? html`<form method="post" action="/app/owner/map/${r.hint.id}/approve" class="row">${Kit.button({ label: L(lang, `اعتمد "${r.hint.name}"`, `Approve "${r.hint.name}"`), size: "sm" })}</form>` : ""}
      <form method="post" action="/app/owner/map/alias" class="row"><input type="hidden" name="alias" value="${r.name}"><input name="place" aria-label="${L(lang, "اسم المكان", "Place name")}" placeholder="${L(lang, "اسم المكان", "Place name")}" required maxlength="80">${Kit.button({ label: L(lang, "اربط", "Link"), variant: "quiet", size: "sm" })}</form>
      <form method="post" action="/app/owner/map/dismiss" class="row" data-confirm="${L(lang, "الاسم ده مش كمبوند؟", "Not a compound?")}"><input type="hidden" name="name" value="${r.name}">${Kit.button({ label: L(lang, "مش كمبوند", "Not a compound"), variant: "quiet", size: "sm" })}</form></li>`)}</ul>`
    : html`<p class="muted">${L(lang, "مفيش.", "None.")}</p>`}
</section>
`;
}

async function ownerPage(req, pool, lang, tilesUrl) {
  const q = String(req.query.q || "").trim().slice(0, 80);
  const filter = req.query.v === "1" ? true : req.query.v === "0" ? false : null;
  const pageNo = Math.max(1, Math.floor(Number(req.query.p) || 1));
  const [list, editing, allPins, areaList] = await Promise.all([
    Maps.list(pool, { q, verified: filter, limit: 50, offset: (pageNo - 1) * 50 }),
    req.query.edit ? Maps.place(pool, req.query.edit) : null,
    Maps.allPlaces(pool),
    require("../../services/areas").approvedAreas(pool)
  ]);
  const msg = String(req.query.msg || "");
  const err = ERRORS(lang)[String(req.query.err || "")];
  const notice = err ? html`<p class="warn" role="alert">${err}</p>` : msg ? html`<p class="ok" role="status">${L(lang, { saved: "اتحفظ.", deleted: "اتمسح.", alias: "اتضاف الاسم.", pinned: `اتحط ${req.query.n || 0} دبوس.`, moved: `اتنقل ${req.query.n || 0} دبوس.`, approved: "اتعتمد.", master: `اتعتمد ${req.query.n || 0} مكان.`, dismissed: `اتشالت من ${req.query.n || 0} وحدة.`, rechecked: `اتصلحت ${req.query.n || 0} وحدة.`, wouldfix: `هيتصلح ${req.query.n || 0} وحدة.`, seed: `اتضاف ${req.query.n || 0} مكان من القايمة.` }[msg] || "تمام.", { saved: "Saved.", deleted: "Deleted.", alias: "Name added.", pinned: `${req.query.n || 0} pins saved.`, moved: `${req.query.n || 0} pins moved.`, approved: "Approved.", master: `${req.query.n || 0} places approved from the master list.`, dismissed: `Removed from ${req.query.n || 0} units.`, rechecked: `${req.query.n || 0} units fixed.`, wouldfix: `${req.query.n || 0} units would be fixed.`, seed: `${req.query.n || 0} places added from the seed.` }[msg] || "Done.")}</p>` : "";
  const next = list.rows.length === 50 ? html`${Kit.button({ href: `/app/owner/map?q=${encodeURIComponent(q)}&p=${pageNo + 1}`, label: L(lang, "التالي", "Next"), variant: "quiet" })}` : "";
  return html`${Kit.pageHeading({ title: L(lang, "أماكن الخريطة", "Map places"), glyph: "pin" })}
${notice}
<p>${Kit.button({ href: "/app/owner/map/find", label: L(lang, "دوّر على الأماكن اللي من غير دبوس", "Find missing pins"), variant: "quiet", size: "sm" })}</p>
<p class="muted">${L(lang, `${list.total} مكان، ${list.verified} منهم مراجَع.`, `${list.total} places, ${list.verified} checked.`)}</p>
${placeForm(lang, editing, areaList)}
<div class="map-view map-pick" data-map data-pick data-places="${JSON.stringify(allPins.places.filter((x) => x.approved && x.lat != null && x.id !== editing?.id).map((x) => ({ id: x.id, n: x.name_en || x.name_ar, lat: x.lat, lng: x.lng })))}" role="application" aria-label="${L(lang, "اختار مكان الدبوس", "Pick the pin")}" data-tiles="${tilesUrl}" data-i18n="${JSON.stringify(words(lang))}" data-lang="${lang}"></div>
<section class="ui-card stack" id="places"><h2>${L(lang, "الأماكن", "Places")}</h2>
  <form method="get" action="/app/owner/map" class="row"><input type="search" name="q" value="${q}" aria-label="${L(lang, "ابحث", "Search")}" placeholder="${L(lang, "ابحث", "Search")}"><select name="v"><option value="">${L(lang, "الكل", "All")}</option><option value="1"${filter === true ? raw(" selected") : ""}>${L(lang, "مراجَع", "Checked")}</option><option value="0"${filter === false ? raw(" selected") : ""}>${L(lang, "لسه", "Not yet")}</option></select>${Kit.button({ label: L(lang, "ابحث", "Search"), variant: "quiet" })}</form>
  <div class="scroll"><table><thead><tr><th>${L(lang, "الاسم", "Name")}</th><th>${L(lang, "المنطقة", "District")}</th><th>${L(lang, "الموقع", "Location")}</th><th></th></tr></thead>
  <tbody>${list.rows.map((p) => html`<tr data-place="${p.id}"><td>${p.name_en || ""}<br><span class="muted">${p.name_ar || ""}</span>${p.verified ? html` ${icon("check", 14)}` : ""}</td><td>${p.district || "—"}</td><td dir="ltr">${p.lat == null ? L(lang, "من غير مكان", "no pin yet") : `${p.lat.toFixed(4)}, ${p.lng.toFixed(4)}`}</td>
    <td class="row">${Kit.button({ href: `/app/owner/map?edit=${p.id}#place-form`, label: L(lang, "تعديل", "Edit"), variant: "quiet", size: "sm" })}
    <form method="post" action="/app/owner/map/${p.id}/delete" data-confirm="${L(lang, "تمسح المكان ده؟", "Delete this place?")}">${Kit.button({ label: L(lang, "امسح", "Delete"), variant: "quiet", size: "sm" })}</form></td></tr>`)}</tbody></table></div>
  ${next}
</section>`;
}

function register(web, { pool, page, assets }) {
  const ownerOnly = (fn) => async (req, res, next) => {
    try {
      if (!Dash.isOwner(req.session.broker)) return res.status(404).send("Not found");
      return await fn(req, res, langOf(req));
    } catch (e) {
      return next(e);
    }
  };
  const tiles = () => require("../../config").getConfig().map.tilesUrl;
  const mapHead = () =>
    html`<link rel="stylesheet" href="${assets.url("leaflet.css")}"><script src="${assets.url("leaflet.js")}" defer></script><script src="${assets.url("protomaps-leaflet.js")}" defer></script><script src="${assets.url("map.js")}" defer></script>`;
  const goOwner = (res, q) => res.redirect(303, `/app/owner/map?${q}`);
  const goQueue = (res, q) => res.redirect(303, `/app/owner/queue?${q}`);

  // Brokers
  web.get("/map", async (req, res) => {
    const lang = langOf(req);
    if (Dash.isOwner(req.session.broker)) return res.redirect(303, "/app/owner/map");
    return page(req, res, { title: L(lang, "الخريطة", "Map"), nav: "map", head: tiles() ? mapHead() : null, body: mapPage(lang, tiles()) });
  });

  web.get("/map/pins", async (req, res) => {
    const broker = req.session.broker;
    if (Dash.isOwner(broker)) return res.status(404).json({ error: "not_found" });
    const [p, facets] = await Promise.all([Maps.pins(pool, broker, req.query), Maps.facets(pool, broker, req.query)]);
    return res.json({ pins: p.pins, idle: p.idle, total: p.total, unmapped: p.unmapped, facets });
  });

  web.get("/map/place/:id", async (req, res) => {
    const lang = langOf(req);
    const broker = req.session.broker;
    if (Dash.isOwner(broker)) return res.status(404).send("Not found");
    const place = await Maps.place(pool, req.params.id);
    if (!place) return res.status(404).send("Not found");
    const units = await Maps.unitsAt(pool, broker, place.id, req.query);
    return res.type("html").send(String(html`<div data-place-title="${L(lang, place.name_ar || place.name_en, place.name_en || place.name_ar)}">${drawerBody(lang, units, null, await Store.coverImages(pool, broker.agency_id, units))}</div>`));
  });

  // The CRM owner
  // The master list and the unit re-check run once per process, the first time the owner opens these pages (never at start-up).
  let synced = null;
  const syncOnce = () => (synced ||= Maps.syncApproved(pool).catch((e) => { synced = null; console.warn("Places sync failed:", e.message); }));
  web.get("/owner/queue", ownerOnly(async (req, res, lang) => {
    await syncOnce();
    return page(req, res, { title: L(lang, "طابور الاعتماد", "Approval queue"), nav: "ownerqueue", body: await queuePage(req, pool, lang) });
  }));
  web.get("/owner/map", ownerOnly(async (req, res, lang) => {
    await syncOnce();
    return page(req, res, { title: L(lang, "أماكن الخريطة", "Map places"), nav: "ownermap", head: tiles() ? mapHead() : null, body: await ownerPage(req, pool, lang, tiles()) });
  }));

  const savePlace = (id) => ownerOnly(async (req, res) => {
    const out = await Maps.save(pool, id, req.body || {});
    return goOwner(res, out.ok ? "msg=saved" : `err=${out.error}${id ? `&edit=${id}` : out.error === "duplicate" ? `&q=${encodeURIComponent(String(req.body.name_en || req.body.name_ar || "").slice(0, 80))}` : ""}`);
  });
  web.post("/owner/map", savePlace(null));

  web.post("/owner/map/:id/delete", ownerOnly(async (req, res) => {
    await Maps.remove(pool, req.params.id);
    return goOwner(res, "msg=deleted");
  }));

  web.post("/owner/map/alias", ownerOnly(async (req, res) => {
    const id = await Maps.findByName(pool, req.body.place);
    if (!id) return goQueue(res, "err=missing");
    await Maps.addAlias(pool, id, req.body.alias);
    await Maps.recheck(pool, { apply: true });
    return goQueue(res, "msg=alias");
  }));

  // What Google answered, in words the owner can act on.
  const googleStatusText = (s) => ({
    ZERO_RESULTS: "no match",
    REQUEST_DENIED: "key rejected (check the key and its restrictions)",
    OVER_QUERY_LIMIT: "quota used up",
    outside_egypt: "result outside Egypt",
    no_key: "no key set",
    error: "request failed"
  })[s] || (String(s || "").startsWith("HTTP_") ? `HTTP error ${String(s).slice(5)}` : s || "no answer");
  // A slow page opens at once with a spinner; app.js then fetches the same address with ?part=1 and fills it in.
  const lazyShell = (lang, title, url) => html`${Kit.pageHeading({ title, glyph: "pin" })}
<div class="ui-card row" data-lazy="${url}" role="status"><span class="spinner"></span> <span>${L(lang, "بندوّر على الأماكن… ممكن ياخد دقيقة.", "Looking the places up… this can take about a minute.")}</span></div>`;
  const reviewHead = () =>
    html`<link rel="stylesheet" href="${assets.url("leaflet.css")}"><script src="${assets.url("leaflet.js")}" defer></script><script src="${assets.url("protomaps-leaflet.js")}" defer></script><script src="${assets.url("pinreview.js")}" defer></script>`;
  const gm = (p) => `https://www.google.com/maps?q=${p.lat},${p.lng}`;
  // Links that open each pin in Google Maps (satellite is one tap away there).
  const pinLinks = (lang, r) => html`<span class="ui-small">${r.saved ? html`<a href="${gm(r.saved)}" target="_blank" rel="noopener">${L(lang, "المحفوظ", "Saved")}${icon("link", 12)}</a> ` : ""}${r.osm ? html`<a href="${gm(r.osm)}" target="_blank" rel="noopener">OpenStreetMap${icon("link", 12)}</a> ` : ""}${r.google ? html`<a href="${gm(r.google)}" target="_blank" rel="noopener">Google${icon("link", 12)}</a>` : ""}</span>`;
  // One map above the list: tap a place in the list to see its saved, OpenStreetMap and Google pins; tap the map to set your own spot.
  const reviewMap = (lang, rows) => tiles()
    ? html`<div class="map-view" data-review data-tiles="${tiles()}" data-lang="${lang}" data-sat-key="${process.env.GOOGLE_MAPS_BROWSER_KEY || ""}" data-i18n="${JSON.stringify({ saved: L(lang, "المحفوظ", "Saved"), osm: "OpenStreetMap", google: "Google", mine: L(lang, "مكانك", "Your spot") })}" data-rows="${JSON.stringify(rows.map((r) => ({ id: r.id, name: r.name, saved: r.saved || null, osm: r.osm || null, google: r.google || null })))}" role="application" aria-label="${L(lang, "خريطة المراجعة", "Review map")}"></div>
<img class="sat" data-sat alt="" hidden>
<p class="muted ui-small">${L(lang, "اختار مكان من القايمة عشان يظهر على الخريطة. دوس على الخريطة لتحديد مكانك بإيدك.", "Pick a place in the list to see it on the map. Tap the map to set your own spot.")}</p>`
    : "";
  // Missing pins: 20 places at a time; OpenStreetMap suggests, Google fills the gaps and checks; the owner approves each.
  web.get("/owner/map/find", ownerOnly(async (req, res, lang) => {
    const offset = Math.max(0, Math.floor(Number(req.query.offset) || 0));
    const title = L(lang, "الأماكن من غير دبوس", "Missing pins");
    if (req.query.part !== "1") {
      return page(req, res, { title, nav: "ownermap", head: tiles() ? reviewHead() : null, body: lazyShell(lang, title, `/app/owner/map/find?part=1&offset=${offset}`) });
    }
    const found = await Lookup.missing(pool, { offset, limit: 20 });
    const rows = await Lookup.suggest(found.rows);
    const hasKey = Boolean(process.env.GOOGLE_MAPS_API_KEY);
    const badge = (r) => (r.apart_km == null ? (r.source === "google" ? L(lang, "من جوجل بس", "Google only") : hasKey ? `Google: ${googleStatusText(r.google_status)}` : "") : r.apart_km < 0.5 ? L(lang, "جوجل موافق", "Google agrees") : L(lang, `جوجل مختلف ${r.apart_km} كم`, `Google differs by ${r.apart_km} km`));
    const fragment = html`<p class="muted">${found.total} ${L(lang, "مكان من غير دبوس. اختار اللي تعتمده.", "places have no pin. Tick the ones you approve.")}<br>${L(lang, "الخدمات:", "Services:")} OpenStreetMap ✓ · Google ${hasKey ? "✓ (key set)" : "✗ (no GOOGLE_MAPS_API_KEY)"} <a href="/app/owner/map/check">${L(lang, "راجع الدبابيس المحفوظة", "Check saved pins")}</a></p>
${reviewMap(lang, rows)}
<form method="post" action="/app/owner/map/find" class="stack">
  <ul class="stack">${rows.map((r) => html`<li class="ui-card row" data-row="${r.id}"><input type="checkbox" name="pick" value="" hidden data-custom="${r.id}">${r.pos ? html`<label><input type="checkbox" name="pick" value="${r.id},${r.pos.lat},${r.pos.lng}"> <strong>${r.name}</strong></label> <span class="muted">${r.units != null ? r.units + " " + L(lang, "وحدة", "units") + " · " : ""}${r.source === "osm" ? "OpenStreetMap" : "Google"} · ${badge(r)}</span> ${pinLinks(lang, r)} ${r.google_address ? html`<span class="muted ui-small">${r.google_address}</span> ` : ""}${Kit.button({ label: L(lang, "اعتمد ده بس", "Approve this one"), name: "pick", value: `${r.id},${r.pos.lat},${r.pos.lng}`, size: "sm" })}` : html`<strong>${r.name}</strong> <span class="muted">${L(lang, "ملقيناش مكان. دوس على الخريطة أو حطه بإيدك.", "Not found. Tap the map to set a spot, or place it by hand.")} <a href="/app/owner/map?q=${encodeURIComponent(r.name)}">${L(lang, "تعديل", "Edit")}</a></span>`} <span class="muted ui-small" data-custom-note="${r.id}" hidden></span></li>`)}</ul>
  <div class="row">${Kit.button({ label: L(lang, "اعتمد المحدد", "Approve ticked") })}
  ${offset + 20 < found.total ? html`${Kit.button({ href: `/app/owner/map/find?offset=${offset + 20}`, label: L(lang, "العشرين اللي بعدهم", "Next 20"), variant: "quiet" })}` : ""}</div>
</form>`;
    return res.type("html").send(String(fragment));
  }));
  // One-time double check of the pins already saved: how far each is from what OpenStreetMap and Google find.
  web.get("/owner/map/check", ownerOnly(async (req, res, lang) => {
    const title = L(lang, "مراجعة الدبابيس المحفوظة", "Check saved pins");
    if (req.query.part !== "1") {
      return page(req, res, { title, nav: "ownermap", head: tiles() ? reviewHead() : null, body: lazyShell(lang, title, "/app/owner/map/check?part=1") });
    }
    const found = await Lookup.unchecked(pool, { limit: 20 });
    const rows = (await Lookup.suggest(found.rows)).map((r) => {
      const dOsm = r.saved && r.osm ? Math.round(Lookup.km(r.saved, r.osm) * 10) / 10 : null;
      const dGoogle = r.saved && r.google ? Math.round(Lookup.km(r.saved, r.google) * 10) / 10 : null;
      const known = [dOsm, dGoogle].filter((d) => d !== null);
      return { ...r, dOsm, dGoogle, ok: known.length > 0 && Math.min(...known) < 1, unknown: known.length === 0 };
    }).sort((a, b) => Number(a.ok) - Number(b.ok));
    const fragment = html`<p class="muted">${found.total} ${L(lang, "مكان لسه ماتراجعش. الدبوس بيفضل مكانه إلا لو اخترت تنقله.", "places not checked yet. A pin stays where it is unless you choose to move it.")} <a href="/app/owner/map/compare">${L(lang, "راجع الكل مرة واحدة", "Check all at once")}</a></p>
${reviewMap(lang, rows)}
<form method="post" action="/app/owner/map/check" class="stack">
  <ul class="stack">${rows.map((r) => html`<li class="ui-card stack" data-row="${r.id}"><input type="hidden" name="ids" value="${r.id}">
    <strong>${r.name}</strong> <span class="muted">${r.units != null ? r.units + " " + L(lang, "وحدة", "units") + " · " : ""}${r.ok ? L(lang, "مطابق", "Looks right") : r.unknown ? L(lang, "ملقيناش للمقارنة", "Nothing to compare") : L(lang, "مش مطابق", "Does not match")}</span>
    <span class="muted ui-small">${r.dOsm !== null ? html`OSM ${r.dOsm} km · ` : ""}${r.dGoogle !== null ? html`Google ${r.dGoogle} km · ` : ""}${pinLinks(lang, r)}${r.google_address ? html` · ${r.google_address}` : ""}</span>
    <label class="row"><input type="radio" name="c_${r.id}" value="keep" checked> ${L(lang, "سيبه", "Keep")}</label>
    ${r.osm ? html`<label class="row"><input type="radio" name="c_${r.id}" value="${r.osm.lat},${r.osm.lng}"> ${L(lang, "انقل لـ OSM", "Move to OSM")}</label>` : ""}
    ${r.google ? html`<label class="row"><input type="radio" name="c_${r.id}" value="${r.google.lat},${r.google.lng}"> ${L(lang, "انقل لجوجل", "Move to Google")}</label>` : ""}
    <input type="radio" name="c_${r.id}" value="" hidden data-custom="${r.id}"><span class="muted ui-small" data-custom-note="${r.id}" hidden></span></li>`)}</ul>
  ${Kit.button({ label: L(lang, "تمام، خلّص الدفعة دي", "Done with this batch") })}
</form>`;
    return res.type("html").send(String(fragment));
  }));
  web.post("/owner/map/check", ownerOnly(async (req, res) => {
    const ids = [].concat(req.body.ids || []).slice(0, 50);
    const choices = ids.map((id) => {
      const v = String(req.body[`c_${id}`] || "keep");
      const [lat, lng] = v === "keep" ? [null, null] : v.split(",");
      return { id, lat, lng };
    });
    const out = await Lookup.finishCheck(pool, choices);
    Maps.clearCache();
    return goOwner(res, `msg=moved&n=${out.moved}`);
  }));
  // Check all: compares every unchecked pin with OpenStreetMap and Google, 10 places at a time, in the page with a progress bar.
  // Nothing is saved until the owner applies: places that look right are marked checked, confident moves are ticked.
  web.get("/owner/map/compare", ownerOnly(async (req, res, lang) => {
    const total = (await Lookup.unchecked(pool, { limit: 1 })).total;
    const hasKey = Boolean(process.env.GOOGLE_MAPS_API_KEY);
    const title = L(lang, "مراجعة كل الدبابيس", "Check all pins");
    const i18n = {
      start: L(lang, "ابدأ المراجعة", "Start"), stop: L(lang, "وقف", "Stop"), running: L(lang, "بنراجع", "Checking"), done: L(lang, "خلصنا", "Done"),
      ok: L(lang, "الدبوس مظبوط", "Looks right"), move: L(lang, "نقل مؤكد (الخدمتين متفقين)", "Confident moves (both services agree)"), review: L(lang, "محتاج مراجعتك", "Needs your review"),
      apply: L(lang, "طبّق", "Apply"), applied: L(lang, "اتطبق", "Applied"), units: L(lang, "وحدة", "units"), saved: L(lang, "المحفوظ", "Saved"), fail: L(lang, "حصلت مشكلة. جرب تاني.", "Something went wrong. Try again."),
      none: L(lang, "مفيش حاجة تتراجع.", "Nothing left to check.")
    };
    return page(req, res, { title, nav: "ownermap", head: html`<script src="${assets.url("compare.js")}" defer></script>`, body: html`${Kit.pageHeading({ title, glyph: "pin" })}
<p class="muted">${total} ${L(lang, "مكان لسه ماتراجعش. الترتيب: القاهرة الأول، وبعدين الأكتر وحدات.", "places not checked yet, Cairo first, then by number of units.")}<br>${L(lang, "الخدمات:", "Services:")} OpenStreetMap ✓ · Google ${hasKey ? "✓ (key set)" : "✗ (no GOOGLE_MAPS_API_KEY)"}</p>
<p class="muted ui-small">${L(lang, "الدبوس بيتنقل بس لو الخدمتين متفقين على مكان بعيد أكتر من 1 كم. أي حاجة تانية بتفضل مكانها.", "A pin moves only when both services agree on a spot over 1 km away. Everything else stays where it is.")}</p>
<section data-compare data-batch="/app/owner/map/compare/batch" data-apply="/app/owner/map/compare/apply" data-csrf="${req.session.csrf}" data-total="${total}" data-i18n="${JSON.stringify(i18n)}">
  <div class="row">${Kit.button({ label: i18n.start, type: "button", data: { start: true } })} ${Kit.button({ label: i18n.stop, type: "button", variant: "quiet", data: { stop: true }, attrs: { hidden: true } })} <span class="spinner" data-spin></span></div>
  <progress data-bar max="1" value="0" hidden></progress>
  <p class="muted ui-small" data-status role="status"></p>
  <div data-results></div>
</section>` });
  }));
  web.get("/owner/map/compare/batch", ownerOnly(async (req, res) => {
    const offset = Math.max(0, Math.floor(Number(req.query.offset) || 0));
    const found = await Lookup.unchecked(pool, { limit: 10, offset });
    const rows = await Lookup.suggest(found.rows);
    const d = (a, b) => (a && b ? Math.round(Lookup.km(a, b) * 10) / 10 : null);
    return res.json({
      total: found.total,
      count: found.rows.length,
      rows: rows.map((r) => ({ id: r.id, name: r.name, units: r.units, saved: r.saved, osm: r.osm, google: r.google, dOsm: d(r.saved, r.osm), dGoogle: d(r.saved, r.google), verdict: Lookup.verdict(r), google_status: r.google_status }))
    });
  }));
  web.post("/owner/map/compare/apply", ownerOnly(async (req, res) => {
    const ok = String(req.body.ok || "").split(",").filter(Boolean).slice(0, 500).map((id) => ({ id }));
    const moves = [].concat(req.body.move || []).slice(0, 500).map((v) => {
      const [id, lat, lng] = String(v).split(",");
      return { id, lat, lng };
    });
    const out = await Lookup.finishCheck(pool, [...ok, ...moves]);
    Maps.clearCache();
    return res.json({ ok: true, checked: ok.length + moves.length, moved: out.moved });
  }));
  web.post("/owner/map/find", ownerOnly(async (req, res) => {
    const picks = [].concat(req.body.pick || []).slice(0, 50);
    let n = 0;
    for (const v of picks) {
      const [id, lat, lng] = String(v).split(",");
      if (await Lookup.setPosition(pool, id, lat, lng)) n += 1;
    }
    Maps.clearCache();
    return goOwner(res, `msg=pinned&n=${n}`);
  }));
  web.post("/owner/map/recheck", ownerOnly(async (req, res) => {
    const out = await Maps.recheck(pool, { apply: req.body.apply === "1" });
    return goQueue(res, `msg=${req.body.apply === "1" ? "rechecked" : "wouldfix"}&n=${out.fixed}`);
  }));
  web.post("/owner/map/dismiss", ownerOnly(async (req, res) => {
    const n = await Maps.dismiss(pool, req.body.name);
    return goQueue(res, `msg=dismissed&n=${n}`);
  }));
  web.post("/owner/map/:id/approve", ownerOnly(async (req, res) => {
    await Maps.approve(pool, req.params.id);
    await Maps.recheck(pool, { apply: true });
    return goQueue(res, "msg=approved");
  }));

  web.post("/owner/map/master", ownerOnly(async (req, res) => {
    let rows = [];
    try {
      rows = JSON.parse(await fs.promises.readFile(path.join(__dirname, "..", "..", "data", "map-seed", "master.json"), "utf8"));
    } catch {
      return goOwner(res, "err=missing");
    }
    const out = await Maps.importMaster(pool, rows);
    await Maps.recheck(pool, { apply: true });
    return goOwner(res, `msg=master&n=${out.updated + out.added}`);
  }));

  web.post("/owner/map/import", ownerOnly(async (req, res) => {
    let rows = [];
    try {
      rows = (await Promise.all(SEED_FILES.map(async (f) => JSON.parse(await fs.promises.readFile(f, "utf8"))))).flat();
    } catch {
      return goOwner(res, "err=missing");
    }
    const out = await Maps.importSeed(pool, rows);
    return goOwner(res, `msg=seed&n=${out.added}`);
  }));

  // Last, so "alias" and "import" are not read as an id.
  web.post("/owner/map/:id", (req, res, next) => savePlace(req.params.id)(req, res, next));
}

module.exports = { register, drawerBody, words, MapRules };
