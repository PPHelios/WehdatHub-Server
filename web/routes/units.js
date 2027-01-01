// web/routes/units.js — Units in the web app: the agency's list and one unit's page (agency-scoped)
"use strict";

const Kit = require("../views/kit");
const { pageHeading, monthPeriods, workspaceSearch, workspaceFilters, menu, openRow } = require("../views/ui");

const Stages = require("../../domain/leadStages");
const Store = require("../../lib/listingStore");
const Dash = require("../../services/dashboards");
const Authz = require("../../lib/authz");
const { PHASE_NAME_COLS } = require("../../lib/unitPhase");
const { appBack } = require("../../lib/appBack");
const Describe = require("../../domain/describe");
const Share = require("../../lib/shareLinks");
const OpenedLinks = require("../../services/openedLinks");
const { linkSummary, previousShare, focusHref } = require("./openedLinks");
const LeadRequests = require("../../services/leadRequests");
const Card = require("../../domain/leadCard");
const Storage = require("../../lib/supabase");
const ReadCaps = require("../../lib/readCaps");
const Flyer = require("../../lib/flyer");
const RateLimit = require("../../lib/rateLimit");
const Insights = require("../../services/priceInsights");
const Catalogue = require("../../services/catalogue");
const PriceSheets = require("../../services/priceSheets");
const Leases = require("../../services/leases");
const LeaseRules = require("../../domain/leases");
const Commission = require("../../domain/commission");
const { icon } = require("../icons");
const Swallow = require("../../lib/swallow");
const Onboarding = require("../../services/onboarding");
const { firstStepsCard } = require("../views/firstSteps");
const OwnerConfirm = require("../../services/ownerConfirm");
const Privacy = require("../../services/unitPrivacy");
const Portfolio = require("../../services/privatePortfolio");
const { unitOwnerBlock } = require("./owners");
const Owners = require("../../services/unitOwners");
const Bulk = require("../../services/bulk");
const { logOperation } = require("../../lib/db");
const { html, raw } = require("../html");
const { emptyState, sampleLink } = require("../views/empty");
const Today = require("../../services/today");
const TodayCards = require("../todayCards");
const { resultItem, factList } = require("../views/units");
const { carousel } = require("../views/carousel");
const Vis = require("../../lib/visibility");

const { L } = require("../../lib/copy");
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const UnitReports = require("../../services/unitReports");
const REPORT_KINDS = { price_change: ["السعر اتغير", "Price changed"], sold: ["اتباعت أو اتأجرت", "Sold or rented"], unavailable: ["مش متاحة حالياً", "Unavailable"] };
const seesReports = (broker) => Authz.isManager(broker) || Authz.isDataEntry(broker);
const STATUSES = ["active", "sold", "archived"];
const UNITS_PAGE = 20;
const { PROPERTY_TYPES } = require("../../domain/fieldRules");
const UnitDelete = require("../../services/unitDelete");
const Recipients = require("../../services/linkRecipients");
const Phone = require("../../domain/phone");
const UnitFilters = require("../../domain/unitFilters");
const { codeKey } = require("../../domain/searchText");
const Deal = require("../../domain/dealType");
const DAY_MS = 24 * 3600 * 1000;
const deletedDaysLeft = (r) => Math.max(0, Math.ceil((new Date(r.deleted_at).getTime() + UnitDelete.RETENTION_DAYS * DAY_MS - Date.now()) / DAY_MS));
const { FURNISHING_STATUSES, FINISHING_STATUSES } = require("../../domain/furnishingStatus");

// photosOnly: leave out contract / unrelated photos (the unit page for other brokers, and anything sent to a client).
async function imagesOf(pool, listing, { photosOnly = false } = {}) {
  const { rows } = await pool.query(`SELECT id, url, position, role FROM listing_images WHERE listing_id = $1 AND agency_id = $2${photosOnly ? " AND (role IS NULL OR role NOT IN ('document', 'unrelated'))" : ""} ORDER BY position`, [
    listing.id,
    listing.agency_id
  ]);
  return rows.map((r) => ({ ...r, url: Storage.photoUrl(r.url) }));
}


/** Wow 1: "N clients want this unit", the broker's own listed with Send (the count is the agency's). */
async function wantedSection(pool, broker, listing, lang, csrf) {
  const w = await LeadRequests.whoWants(pool, broker, listing);
  if (!w.total) return "";
  return html`<section class="ui-card" id="wanted"><h2>${icon("leads", 18)} ${L(lang, `${w.total} ليد عايزين الوحدة دي`, `${w.total} clients want this unit`)}</h2>
  <ul>${w.leads.map(
    (l) => html`<li data-lead="${Card.refLabel(l.ref)}"><a href="/app/leads/${Card.refLabel(l.ref)}">${Card.refLabel(l.ref)} · ${Card.displayName(l, lang)}</a>
    <form method="post" action="/app/leads/${Card.refLabel(l.ref)}/send" class="inline" target="_blank"><input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="code" value="${listing.code}">${Kit.button({ label: L(lang, "ابعت لليد", "Send to client"), variant: "quiet", size: "sm", icon: "chat" })}</form></li>`
  )}</ul>
  ${w.others ? html`<p class="muted">${icon("team", 16)} ${L(lang, `و${w.others} مع زملائك.`, `And ${w.others} with your colleagues.`)}</p>` : ""}
</section>`;
}

/** "EGP 52,000 per m² · 8% above the median of 12 units in Hyde Park" (sale and rent apart; ≥ 5 other units). */
/** The unit's catalogue project (C1) and its links; internal ones are marked (brokers may use them, clients never see them). */
function projectLine(p, lang, { catalogue = true } = {}) {
  const fresh = PriceSheets.freshness(p);
  const delivery = p.delivery_year ? `${p.delivery_quarter ? `Q${p.delivery_quarter} ` : ""}${p.delivery_year}` : p.delivery_raw || "";
  return html`<p data-project="${p.id}">${icon("building", 16)} <a href="/app/catalogue/projects/${p.id}">${lang === "en" ? p.name_en || p.name : p.name}</a>${p.developer_name ? ` · ${p.developer_name}` : ""}${delivery ? html` · <span data-project-delivery>${icon("key", 16)} ${L(lang, "تسليم المشروع", "project delivery")} <span dir="ltr">${delivery}</span></span>` : ""}${catalogue && p.prices_updated_at ? html` · <span data-prices-fresh="${fresh}">${fresh === "stale" ? "" : ""}${L(lang, "أسعار شيت", "prices of")} <span dir="ltr">${new Date(p.prices_updated_at).toISOString().slice(0, 10)}</span>${fresh === "stale" ? L(lang, " (السعر ممكن يكون اتغير)", " (price may have changed)") : ""}</span>` : ""}</p>
  ${p.materials.length ? html`<p class="muted">${p.materials.map((m, i) => html`${i ? " · " : ""}<a href="${m.url}" target="_blank" rel="noopener noreferrer">${m.label}</a>${m.client_visible ? "" : html` ${icon("lock", 14)}`}`)}</p>` : ""}`;
}

/** The unit's price history (C2), when its price changed at least once. */
function historyLine(rows, lang) {
  if (rows.length < 2) return "";
  return html`<details data-price-history><summary>${icon("trend", 16)} ${L(lang, "تاريخ السعر", "Price history")}</summary><ul>${rows.map((r) => html`<li><span dir="ltr">${new Date(r.changed_at).toISOString().slice(0, 10)}</span>: ${Commission.money(r.price, lang)}</li>`)}</ul></details>`;
}

function marketLine(m, listing, lang) {
  const n = (x) => Number(x).toLocaleString("en-US");
  const diff = m.diffPct === null || Math.abs(m.diffPct) < 3
    ? L(lang, "قريب من", "close to")
    : m.diffPct > 0 ? L(lang, `أعلى ${m.diffPct}% من`, `${m.diffPct}% above`) : L(lang, `أقل ${-m.diffPct}% من`, `${-m.diffPct}% below`);
  // Same thresholds as the app's unit screen: far enough from the median that the price is likely a typo.
  const odd = m.diffPct !== null && (m.diffPct <= -40 || m.diffPct >= 60);
  const warning = odd
    ? Kit.notice({ tone: "warn", data: { "price-warning": true }, text: L(lang, `سعر المتر ${m.diffPct < 0 ? "أقل" : "أعلى"} بـ ${Math.abs(m.diffPct)}% من متوسط ${m.place} — راجع السعر`, `Price/m² is ${Math.abs(m.diffPct)}% ${m.diffPct < 0 ? "below" : "above"} ${m.place} median — check price`) })
    : "";
  return html`${warning}<p class="muted" data-market="${m.diffPct}">${icon("chart", 15)} ${n(m.perM2)} ${L(lang, "ج.م للمتر", "EGP per m²")}${listing.listing_type === "rent" ? L(lang, " في الشهر", " a month") : ""} · ${diff} ${L(lang, `متوسط ${m.units} وحدة${Insights.likeLabel(m, lang) ? ` (${Insights.likeLabel(m, lang)})` : ""} في ${m.place}`, `the median of ${m.units} ${Insights.likeLabel(m, lang) ? `${Insights.likeLabel(m, lang)} ` : ""}units in ${m.place}`)} (${n(m.median)}) · ${Kit.button({ href: "/app/insights", label: L(lang, "أسعار المتر", "Prices per m²"), icon: "chart", variant: "quiet", size: "sm" })}</p>`;
}

/** The lease's buttons: message the tenant or the owner on WhatsApp, and mark the lease handled so the reminders stop. */
function leaseActions(listing, lease, lang, csrf, contacts, write) {
  const wa = (c, ar, en) => (c ? Kit.button({ href: `https://wa.me/${c.phone}`, label: `${L(lang, ar, en)}${c.name ? ` · ${c.name}` : ""}`, icon: "chat", variant: "quiet", cls: "btn-wa", attrs: { target: "_blank", rel: "noopener" }, data: { "lease-wa": true } }) : "");
  const path = `/app/units/${encodeURIComponent(listing.code)}/lease/done`;
  const kinds = [["leaving", "المستأجر ماشي", "Tenant leaving"], ["relist", "هنعرضها تاني", "Re-list"]];
  const post = (action) => `/app/units/${encodeURIComponent(listing.code)}/lease/${action}`;
  const kit = require("../views/kit");
  const end = LeaseRules.ymd(LeaseRules.endDate(lease));
  const csrfField = html`<input type="hidden" name="_csrf" value="${csrf}">`;
  const chat = html`<div class="row actions" data-lease-actions>${wa(contacts.tenant, "واتساب المستأجر", "WhatsApp tenant")}${wa(contacts.owner, "واتساب المالك", "WhatsApp owner")}</div>`;
  if (!write) return chat;
  return html`${chat}
  ${lease.done_at ? "" : html`<form method="post" action="${path}" class="row actions" data-lease-done><input type="hidden" name="_csrf" value="${csrf}">${kinds.map(([k, ar, en]) => kit.button({ label: L(lang, ar, en), name: "kind", value: k, variant: "quiet", icon: "check" }))}</form>`}
  <form method="post" action="${post("extend")}" data-lease-extend>${csrfField}<input type="hidden" name="end" value="${end}">
    ${kit.textInput({ name: "months", label: L(lang, "جدّد كام شهر", "Extend by (months)"), type: "number", value: "12", required: true, width: "sm" })}${kit.button({ label: L(lang, "جدّد العقد", "Extend the lease"), variant: "quiet" })}</form>
  ${lease.done_at ? "" : html`<form method="post" action="${path}" data-lease-dismiss>${csrfField}<input type="hidden" name="end" value="${end}">
    ${kit.textInput({ name: "note", label: L(lang, "سبب الإغلاق من غير تجديد", "Why close it without renewing"), required: true, maxlength: 500 })}${kit.button({ label: L(lang, "اقفل المتابعة", "Stop following up"), variant: "quiet", name: "kind", value: "dismissed" })}</form>`}
  <form method="post" action="${post("note")}" data-lease-note>${csrfField}${kit.textInput({ name: "note", label: L(lang, "ملاحظة المتابعة", "Follow-up note"), required: true, maxlength: 500 })}${kit.button({ label: L(lang, "سجّل الملاحظة", "Save note"), variant: "quiet" })}</form>`;
}

/** N4: the lease card on a rent unit (who may edit it). */
function leaseSection(listing, lease, lang, csrf, notice, tenants = [], contacts = { tenant: null, owner: null }, prefill = {}, extra = null, canRemove = true, write = true) {
  const end = lease ? LeaseRules.ymd(LeaseRules.endDate(lease)) : null;
  const notes = { saved: L(lang, "الإيجار اتحفظ.", "Lease saved."), removed: L(lang, "الإيجار اتمسح.", "Lease removed."), bad_start_date: L(lang, "اختار تاريخ بداية.", "Choose a start date."), bad_months: L(lang, "المدة بالشهور من 1 لـ 120.", "Length in months, 1 to 120."), bad_rent: L(lang, "الإيجار مش مفهوم.", "The rent isn't valid."), bad_increase_pct: L(lang, "الزيادة من 0 لـ 100%.", "Increase from 0 to 100%."), bad_not_rent: L(lang, "الوحدة دي مش إيجار.", "This unit isn't for rent."), bad_bad_tenant: L(lang, "رقم الليد (L-…) مش موجود.", "That lead reference (L-…) doesn't exist."), bad_tenant_phone: L(lang, "رقم المستأجر مش صح.", "The tenant's number isn't valid."), bad_need_phone: L(lang, "محتاجين رقم المستأجر أو رقم المالك.", "Add the tenant's or the owner's number.") };
  return html`<section class="ui-card stack" id="lease" data-lease="${lease ? "yes" : "no"}">
  <h2>${icon("key", 18)} ${L(lang, "عقد الإيجار والتذكير بالتجديد", "Lease and renewal reminders")}</h2>
  ${notice && notes[notice] ? Kit.notice({ tone: notice === "saved" ? "ok" : "info", data: { "lease-notice": notice }, text: notes[notice] }) : ""}
  <p class="muted">${L(lang, "سجل بداية العقد ومدته. التذكير بيوصل تلقائي قبل النهاية بـ 3 شهور وشهرين، لك وللتيم ليد والمديرين، وقبل كل زيادة سنوية بـ 30 يوم.", "Enter the lease start and length. Reminders go out automatically 3 and 2 months before the end to you, your team lead and the managers, and 30 days before each yearly increase.")}</p>
  ${lease ? html`<p data-lease-end>${L(lang, `العقد بيخلص ${end}`, `The lease ends ${end}`)}${lease.done_at ? html` · ${icon("check", 14)} ${L(lang, "تم التعامل", "Handled")}` : html` · ${icon("bell", 14)}`}</p>` : ""}
  ${extra?.dealCancelled ? html`<p data-lease-cancelled><b>${L(lang, "الصفقة بتاعة العقد ده اتلغت.", "The deal behind this lease was cancelled.")}</b></p>` : ""}
  ${lease ? leaseActions(listing, lease, lang, csrf, contacts, write) : ""}
  ${extra?.notes.length ? html`<ul data-lease-notes>${extra.notes.map((n) => html`<li>${n.by ? `${n.by}: ` : ""}${n.note}</li>`)}</ul>` : ""}
  ${extra?.history.length ? html`<details data-lease-history><summary>${L(lang, "عقود سابقة", "Earlier terms")}</summary><ul>${extra.history.map((h) => html`<li><bdi dir="ltr">${h.startDate}</bdi> · ${h.months} ${L(lang, "شهر", "months")}${h.tenantName ? ` · ${h.tenantName}` : ""}${h.rent ? ` · ${h.rent.toLocaleString("en-US")}` : ""}</li>`)}</ul></details>` : ""}
  ${write ? html`<form method="post" action="/app/units/${encodeURIComponent(listing.code)}/lease" class="grid">
    <input type="hidden" name="_csrf" value="${csrf}">
    <label>${L(lang, "المستأجر: رقم الليد (L-0042) أو الاسم (اختياري)", "Tenant: lead ref (L-0042) or name (optional)")}<input name="tenant_name" maxlength="120" list="tenant-leads" autocomplete="off" value="${lease?.tenant_name || prefill.tenant || ""}"></label>
    ${require("../views/kit").phoneField(lang, { name: "tenant_phone", label: L(lang, "رقم المستأجر", "Tenant number"), value: lease?.tenant_phone || "" })}
    <datalist id="tenant-leads">${tenants.map((t) => html`<option value="${t.label}"></option>`)}</datalist>
    <label>${L(lang, "بداية العقد", "Lease start")}<input type="date" name="start_date" required value="${lease ? LeaseRules.ymd(lease.start_date) : prefill.start || Stages.cairoDay()}"></label>
    <label>${L(lang, "المدة (شهور)", "Length (months)")}<input type="number" name="months" min="1" max="120" required value="${lease?.months || 12}"></label>
    <label>${L(lang, "الإيجار الشهري (اختياري)", "Monthly rent (optional)")}<input name="rent" inputmode="numeric" value="${lease?.rent ? Math.round(Number(lease.rent)) : prefill.rent || ""}"></label>
    <label>${L(lang, "الزيادة السنوية % (اختياري)", "Yearly increase % (optional)")}<input name="increase_pct" inputmode="decimal" value="${lease?.increase_pct ?? ""}"></label>
    ${Kit.button({ label: L(lang, "حفظ", "Save") })}
  </form>` : ""}
  ${lease && canRemove && write ? html`<form method="post" action="/app/units/${encodeURIComponent(listing.code)}/lease" data-confirm="${L(lang, "تمسح العقد؟ التذكيرات هتقف.", "Remove the lease? Reminders will stop.")}"><input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="remove" value="1">${Kit.button({ label: L(lang, "امسح العقد", "Remove the lease"), variant: "quiet", danger: true })}</form>` : ""}
</section>`;
}

/** F10: the agency's leads to pick a tenant from (tenants first, then the most recent), as "L-0042 Name". */
// The list shows cards only: the long text and cached-flyer columns are not read (every other column stays, so cards render as before).
const LIST_COLS = "id,code,agency_id,broker_id,status,title,property_type,listing_type,price_value,price_display,area_value,bedrooms,location,features,language,lat,lng,location_name,details,flyer_url,hero_position,is_primary_developer,down_payment_value,installment_years,installment_value,payment_frequency,delivery_date,maintenance_pct,created_at,updated_at,compound,district,city,location_keywords,flyer_wa_media_id,flyer_wa_media_at,project_id,inventory_type,developer_unit_code,payment_terms,bathrooms,compound_en,delivery_year,delivery_quarter,delivery_month,is_ready,delivery_raw,feature_keys,features_other,remaining_amount,installments_end,confirmed_at,market,finishing,furnishing,floor_level,version,code_norm,compound_key,developer_key,area_key,stale_asked_at,stale_hidden_at,phase_id,is_private,owner_id,portal_listing_no,deleted_at,deleted_by,"
  + PHASE_NAME_COLS;

function register(web, { pool, page }) {
  /** The units list; a bulk edit's answer shows on top of it (notice). */
  async function unitsList(req, res, { notice = null, code = 200 } = {}) {
    const lang = langOf(req);
    const { broker } = req.session;
    // Recently deleted (soft delete, services/unitDelete.js) is for managers and the owner only.
    const gone = /^[A-Za-z0-9._-]{1,40}$/.test(String(req.query.deleted || "")) ? String(req.query.deleted) : null;
    const deletedNotice = gone
      ? Kit.notice({ tone: "ok", data: { "unit-deleted": gone }, text: `${L(lang, `الوحدة ${gone} اتحذفت. المدير يقدر يرجعها لمدة ١٠ أيام.`, `Unit ${gone} deleted; a manager can restore it for 10 days.`)}${Authz.isManager(broker) ? ` ${L(lang, "هتلاقيها تحت مع زرار الرجوع.", "Find it below with the Restore button.")}` : ""}` })
      : "";
    const status = req.query.status === "deleted" && Authz.isManager(broker) ? "deleted" : STATUSES.includes(req.query.status) ? req.query.status : "active";
    // Filters: one reader for the website and the app (domain/unitFilters.js).
    const f = UnitFilters.read(req.query, { isOwner: Authz.isAgencyOwner(broker), status });
    const { mine, onlyPrivate, type, furnishing, finishing, deal, pmin, pmax, q } = f;
    const dashboard = status === "active" && ["review", "active"].includes(req.query.dashboard) ? req.query.dashboard : "";
    const review = dashboard === "review";
    const scope = dashboard ? await Dash.drillScope(pool, broker, req.query) : null;
    if (dashboard && !scope) return res.sendStatus(403);
    const canAdd = await require("../../services/unitRights").mayWrite(pool, broker);
    const oldOnly = f.old;
    const missingPhotos = req.query.missingPhotos === "1";
    const missingPhotosSql = "NOT EXISTS (SELECT 1 FROM listing_images i WHERE i.listing_id = listings.id AND i.agency_id = listings.agency_id AND (i.role IS NULL OR i.role NOT IN ('document', 'unrelated')))";
    const pageNo = Math.max(0, Math.min(parseInt(req.query.page, 10) || 0, 10000));
    if (ReadCaps.answerTooDeep(res, broker, pageNo * UNITS_PAGE, 100000, lang)) return;
    const { rows: compounds } = await pool.query(
      `SELECT compound, max(compound_en) AS compound_en, count(*)::int AS n FROM listings WHERE ${Vis.units("listings")} AND agency_id = $1 AND status = $2 AND coalesce(compound, '') <> ''
       GROUP BY compound ORDER BY compound`,
      [broker.agency_id, status]
    );
    const wanted = String(req.query.compound || "").trim().slice(0, 120);
    const listed = wanted ? compounds.find((c) => codeKey(c.compound) === codeKey(wanted))?.compound : "";
    // Part of a name (Arabic or English) filters by it; a name that matches no compound is ignored, never a free-text match.
    const key = codeKey(wanted);
    const part = !listed && key && compounds.some((c) => codeKey(c.compound).includes(key) || codeKey(c.compound_en).includes(key));
    // An area typed here ("Sheikh Zayed") filters the whole area.
    const area = listed ? null : UnitFilters.areaOf(wanted);
    const compound = listed || (part || area ? wanted : "");
    const compoundPart = Boolean(part);
    const placeFilter = area ? { area } : { compound, compoundPart };
    const args = [broker.agency_id, review ? new Date(Date.now() - UnitFilters.OLD_AFTER_DAYS * DAY_MS).toISOString() : status];
    const where = ["agency_id = $1", review ? Dash.staleUnitsSql : "status = $2"];
    if (scope?.ids) where.push(`broker_id = ANY($${args.push(scope.ids)}::uuid[])`);
    UnitFilters.appendTo(where, args, UnitFilters.conditions(f, { brokerId: broker.id, ...placeFilter }));
    if (missingPhotos) where.push(missingPhotosSql);
    const entry = Authz.isDataEntry(broker) && status === "active";
    const added = entry && ["today", "week", "month"].includes(req.query.added) ? req.query.added : "";
    const since = added && require("../../services/leads").windowFilter(added).windowFrom;
    if (since) where.push(`broker_id = $${args.push(broker.id)} AND created_at >= $${args.push(since)}`);
    const cond = where.join(" AND ");
    const total = (await pool.query(`SELECT count(*)::int AS n FROM listings WHERE ${Vis.units("listings")} AND ${cond}`, args)).rows[0].n;
    // Counts for the three status tabs: same visibility and same filters as the list, the status itself aside (as in the app).
    const countArgs = [broker.agency_id];
    const countWhere = ["agency_id = $1", "status IN ('active', 'sold', 'archived')"];
    UnitFilters.appendTo(countWhere, countArgs, UnitFilters.conditions(f, { brokerId: broker.id, ...placeFilter }));
    if (missingPhotos) countWhere.push(missingPhotosSql);
    const statusCounts = dashboard ? {} : Object.fromEntries(
      (await pool.query(`SELECT status, count(*)::int AS n FROM listings WHERE ${Vis.units("listings")} AND ${countWhere.join(" AND ")} GROUP BY status`, countArgs)).rows.map((r) => [r.status, r.n])
    );
    if (added) statusCounts.active = total;
    const { rows } = await pool.query(
      `SELECT ${LIST_COLS} FROM listings WHERE ${Vis.units("listings")} AND ${cond} ORDER BY ${review || oldOnly ? "COALESCE(confirmed_at, updated_at, created_at) ASC, id" : "confirmed_at DESC NULLS LAST, created_at DESC, id DESC"} LIMIT ${UNITS_PAGE} OFFSET ${pageNo * UNITS_PAGE}`,
      args
    );
    if (!(await ReadCaps.allowListRows(res, pool, broker, "units", rows.length, lang, rows.map((r) => r.id)))) return;
    const covers = status === "deleted" ? new Map() : await Store.coverImages(pool, broker.agency_id, rows);
    const link = (over = {}) => {
      const p = new URLSearchParams();
      const all = { status, added, bedrooms: f.bedrooms, staleDays: f.staleDays || "", missingPhotos: missingPhotos ? "1" : "", dashboard, ...scope?.params, mine: mine ? "1" : "", old: oldOnly ? "1" : "", private: onlyPrivate ? "1" : "", q, compound, type, furnishing, finishing, deal, pmin, pmax, ...over };
      for (const [k, v] of Object.entries(all)) if (v !== "" && v !== null && v !== undefined) p.set(k, v);
      return `/app/units?${p.toString()}`;
    };
    const tab = (st, label, n) => html`<a href="${link({ status: st, added: st === "active" ? added : "", page: "" })}"${st === status ? html` aria-current="page"` : ""}>${label}${n !== undefined ? html` <span class="unit-count">${n}</span>` : ""}</a>`;
    const active = [compound, type, furnishing, finishing, deal, pmin, pmax, f.bedrooms !== null, f.staleDays, missingPhotos].filter(Boolean).length;
    const opt = (v, cur, label) => html`<option value="${v}"${v === cur ? html` selected` : ""}>${label}</option>`;
    const lab = (map, key) => (lang === "en" ? map[key][1] : map[key][0]);
    const pages = Math.max(1, Math.ceil(total / UNITS_PAGE));
    const reports = seesReports(broker) ? (await UnitReports.listOpen(pool, broker)).total : 0;
    // A data entry person has no Today: the units nobody has confirmed (agency-wide) sit above their list instead.
    const oldStrip = Authz.isDataEntry(broker) && status === "active" && !(Number(req.query.page) > 0) ? TodayCards.oldUnitsCard({ oldUnits: await Today.oldUnitsFor(pool, broker) }, lang === "en", req.session.csrf, req.originalUrl) : "";
    const unfiltered = !(active || q || dashboard || mine || onlyPrivate || oldOnly);
    // They have no Home either, so their first steps are here (services/onboarding.js).
    const firstSteps = entry && unfiltered && !pageNo ? firstStepsCard(await Onboarding.checklistFor(pool, broker).catch(Swallow.logged(pool, "units.steps", null)), lang, { sample: broker.sample_ready }) : "";
    return page(req, res, {
      title: L(lang, "الوحدات", "Units"),
      nav: "units",
      body: html`<div class="units-workspace">
${Kit.pageHeading({ title: L(lang, "الوحدات", "Units"), actions: html`${Kit.button({ href: "/app/insights", label: html`<span class="ui-btn-text" aria-hidden="true">${L(lang, "أسعار المتر", "Prices per m²")}</span>`, icon: "chart", variant: "quiet", attrs: { "aria-label": L(lang, "أسعار المتر", "Prices per m²") } })}${Kit.button({ href: "/app/units/confirm", label: L(lang, "محتاجة تأكيد", "To confirm"), variant: "quiet", data: { "units-confirm": true } })}${canAdd ? Kit.button({ href: "/app/units/new", label: L(lang, "إضافة وحدة", "Add unit"), icon: "plus" }) : ""}` })}
${notice || ""}
${deletedNotice}
${firstSteps}
${entry ? html`<div class="row between home-controls"><b>${L(lang, "الوحدات المتاحة اللي ضفتها", "Active units I added")}</b>
  ${monthPeriods(lang === "en", added, w => link({ added: w, page: "" }))}
  ${added ? html`<a href="${link({ added: "" })}">${L(lang, "كل الوحدات", "All units")}</a>` : ""}</div>` : ""}
${oldStrip}
${oldOnly ? Kit.notice({ tone: "info", data: { "old-filter": true }, text: html`${L(lang, "الوحدات اللي محدش أكدها من 21 يوم، الأقدم الأول.", "Units nobody has confirmed for 21 days, oldest first.")} <a href="${link({ old: "", page: "" })}">${L(lang, "اعرض الكل", "Show all")}</a>` }) : ""}
${dashboard ? html`<div class="ui-card" data-dashboard-units><strong>${review ? L(lang, "وحدات قديمة", "Old units") : L(lang, "وحدات متاحة", "Active units")} · ${scope.name || L(lang, "كل الشركة", "Whole agency")}</strong>
${review ? html`<p>${L(lang, "راجع الوحدات اللي عدّى عليها ٢١ يوم والوحدات المخفية تلقائيًا قبل تأكيد الإتاحة.", "Check units unconfirmed for 21 days and automatically hidden units before confirming availability.")}</p>` : ""}
<a href="/app/units">${L(lang, "كل الوحدات", "All units")}</a></div>` : html`<div class="ui-scrollrow"><nav class="units-status ui-filter-links" aria-label="${L(lang, "الحالة", "Status")}">
  ${tab("active", L(lang, "متاحة", "Active"), statusCounts.active || 0)}${tab("sold", L(lang, "مباعة", "Sold"), statusCounts.sold || 0)}${tab("archived", L(lang, "مؤرشفة", "Archived"), statusCounts.archived || 0)}${Authz.isManager(broker) ? tab("deleted", html`${icon("trash", 15)} ${L(lang, "المحذوفة", "Recently deleted")}`) : ""}
</nav><div class="row units-shortcuts ui-small">
    ${Kit.chip({ href: link({ mine: mine ? "" : "1", page: "" }), text: L(lang, "وحداتي بس", "Mine only"), attrs: mine ? { "aria-pressed": "true" } : undefined })}
    ${Authz.isAgencyOwner(broker) ? Kit.chip({ href: link({ private: onlyPrivate ? "" : "1", page: "" }), text: L(lang, "VIP", "VIP"), attrs: onlyPrivate ? { "aria-pressed": "true" } : undefined }) : ""}
    ${reports ? Kit.chip({ href: "/app/unit-reports", text: L(lang, "بلاغات الوحدات", "Unit reports"), count: reports, data: { "unit-reports": true } }) : ""}
  </div></div>`}
<form method="get" action="/app/units" class="workspace-filterbar" data-unit-filters>
  ${dashboard ? Object.entries({ dashboard, ...scope.params }).map(([key, value]) => html`<input type="hidden" name="${key}" value="${value}">`) : ""}
  ${added ? html`<input type="hidden" name="added" value="${added}">` : ""}
  ${oldOnly ? html`<input type="hidden" name="old" value="1">` : ""}
  <input type="hidden" name="status" value="${status}">
  ${mine ? html`<input type="hidden" name="mine" value="1">` : ""}${onlyPrivate ? html`<input type="hidden" name="private" value="1">` : ""}
  ${workspaceSearch({ id: "unit-q", action: "/app/units", lang, value: q, label: L(lang, "بحث بكود الوحدة أو الكمبوند", "Search by unit code or compound"), placeholder: L(lang, "كود الوحدة أو الكمبوند", "Unit code or compound"), ltr: true })}
  ${workspaceFilters({ active, lang, body: html`
  <div class="grid two">
    <label>${L(lang, "الكمبوند أو المنطقة", "Compound or area")}<input name="compound" list="unit-compounds" data-suggest value="${compound}" autocomplete="off" placeholder="${L(lang, "اكتب للبحث", "Type to search")}"><datalist id="unit-compounds">${compounds.map((c) => html`<option value="${c.compound}">${c.n}</option>`)}</datalist><span class="ubox-list area-list" data-suggest-list role="listbox" hidden></span></label>
    <label>${L(lang, "نوع الوحدة", "Unit type")}<select name="type"><option value="">${L(lang, "الكل", "All")}</option>${PROPERTY_TYPES.map((t) => opt(t, type, lab(Describe.TYPE_LABELS, t)))}</select></label>
    <label>${L(lang, "الفرش", "Furnishing")}<select name="furnishing"><option value="">${L(lang, "الكل", "All")}</option>${FURNISHING_STATUSES.map((t) => opt(t, furnishing, lab(Describe.FURNISHING_LABELS, t)))}${opt("none", furnishing, L(lang, "مش محدد", "Not stated"))}</select></label>
    <label>${L(lang, "التشطيب", "Finishing")}<select name="finishing"><option value="">${L(lang, "الكل", "All")}</option>${FINISHING_STATUSES.map((t) => opt(t, finishing, lab(Describe.FINISHING_LABELS, t)))}${opt("none", finishing, L(lang, "مش محدد", "Not stated"))}</select></label>
    <label>${L(lang, "نوع الصفقة", "Deal type")}<select name="deal"><option value="">${L(lang, "الكل", "All")}</option>${Deal.DEALS.map((t) => opt(t, deal, Deal.label(t, lang)))}</select></label>
    <label>${L(lang, "غرف النوم", "Bedrooms")}<input type="number" min="0" max="20" step="1" name="bedrooms" value="${f.bedrooms ?? ""}" placeholder="${L(lang, "أي عدد", "Any")}"></label>
    <label>${L(lang, "من غير تحديث من أكتر من", "Not updated for over")}<select name="staleDays"><option value="">${L(lang, "أي مدة", "Any time")}</option>${[30, 60, 90].map(days => opt(days, f.staleDays, L(lang, `${days} يوم`, `${days} days`)))}</select></label>
    <label>${L(lang, "صور الوحدة", "Unit photos")}<select name="missingPhotos"><option value="">${L(lang, "الكل", "All")}</option>${opt("1", missingPhotos ? "1" : "", L(lang, "من غير صور", "Missing photos"))}</select></label>
    <label>${L(lang, "السعر من", "Price from")}<input name="pmin" value="${pmin}" inputmode="text" dir="ltr" placeholder="${L(lang, "مثلا 3m", "e.g. 3m")}"></label>
    <label>${L(lang, "السعر إلى", "Price to")}<input name="pmax" value="${pmax}" inputmode="text" dir="ltr" placeholder="${L(lang, "مثلا 6m", "e.g. 6m")}"></label>
  </div>
  <div class="row sheet-actions">${Kit.button({ label: L(lang, "تطبيق", "Apply") })}${Kit.button({ href: `${link({ q: "", bedrooms: "", staleDays: "", missingPhotos: "", compound: "", type: "", furnishing: "", finishing: "", deal: "", pmin: "", pmax: "" })}`, label: L(lang, "مسح", "Clear"), variant: "quiet" })}</div>` })}
</form>
${rows.length
  ? html`<p class="muted ui-small" data-total="${total}">${L(lang, `${total} وحدة${pages > 1 ? ` · صفحة ${pageNo + 1} من ${pages}` : ""} · علّم الوحدات عشان تغيّر حالتها مرة واحدة.`, `${total} unit(s)${pages > 1 ? ` · page ${pageNo + 1} of ${pages}` : ""} · tick units to change them together.`)}</p>
${status === "deleted"
  ? html`<ol class="results">${rows.map((r) => html`<li class="ui-card result" data-deleted-code="${r.code}"><div class="row between"><span><b dir="ltr">${r.code}</b> <span class="muted">${Describe.typeLabel(r, lang)}${r.compound ? ` · ${r.compound}` : ""}</span></span><span class="muted ui-small">${L(lang, `تتمسح بعد ${deletedDaysLeft(r)} يوم`, `purged in ${deletedDaysLeft(r)} day(s)`)}</span></div><form method="post" action="/app/units/${encodeURIComponent(r.code)}/restore" class="row">${Kit.button({ label: L(lang, "رجّعها", "Restore"), variant: "quiet", size: "sm", icon: "undo", data: { restore: true } })}</form></li>`)}</ol>`
  : html`<ol class="results">${rows.map((r) => resultItem(r, lang, { selectable: true, mine: r.broker_id === broker.id, thumb: covers.get(r.id), badge: review && r.status === "archived" ? L(lang, "مخفية تلقائيًا", "Auto-hidden") : "", actions: review || oldOnly ? { csrf: req.session.csrf, can: (row) => Authz.canEdit(broker, row), back: req.originalUrl } : null }))}</ol>`}
${Kit.pager({ page: pageNo + 1, pages, lang, link: (n) => link({ page: n - 1 }) })}
<form id="bulk" method="post" action="/app/units/bulk" class="bulkbar">
  <select name="action" aria-label="${L(lang, "للمختار", "Selected")}">
    <option value="available">${L(lang, "لسه متاحة (تأكيد)", "Still available (confirm)")}</option>
    <option value="sold">${L(lang, "اتباعت", "Sold")}</option>
    <option value="archive">${L(lang, "أرشفة", "Archive")}</option>
  </select>
  ${Kit.button({ label: L(lang, "تطبيق على المختار", "Apply to selected"), data: { "no-tg-main": true } })}
  ${Kit.button({ label: L(lang, "رشّحهم لليد", "Send as shortlist"), variant: "quiet", icon: "send", attrs: { formaction: "/app/compare" }, data: { "no-tg-main": true } })}
</form>`
  : emptyState({ lang, total0: true, retry: !unfiltered, text: !unfiltered ? L(lang, "مفيش وحدات بالشروط دي.", "No units match.") : !canAdd ? L(lang, "مفيش وحدات هنا. اطلب من المسؤول يضيف وحدة.", "No units here. Ask a manager to add a unit.") : status === "active" && !pageNo ? L(lang, "وحداتك المتاحة هتظهر هنا، تدوّر فيها وتبعتها لليدز. ابدأ بأول وحدة.", "Your available units show here, ready to search and send to leads. Start with the first one.") : L(lang, "مفيش وحدات هنا.", "No units here."), action: pageNo ? html`${Kit.button({ href: `${link({ page: "" })}`, label: L(lang, "أول صفحة", "First page") })}` : !unfiltered ? html`${Kit.button({ href: "/app/units", label: L(lang, "مسح الفلاتر", "Clear filters") })}` : !canAdd ? html`${Kit.button({ href: "/app/search", label: L(lang, "البحث", "Search") })}` : html`${Kit.button({ href: "/app/units/new", label: L(lang, "ضيف وحدة", "Add a unit") })}${sampleLink(broker, lang)}` })}</div>`
    }, code);
  }
  web.get("/units", (req, res) => unitsList(req, res));

  web.post("/units/:code/report", async (req, res) => {
    const { broker } = req.session;
    const listing = await Store.findByCode(pool, broker.agency_id, req.params.code);
    if (!listing) return res.status(404).send(L(langOf(req), "مش موجود", "Not found"));
    const out = await require("../../services/unitReports").report(pool, broker, listing, {
      kind: req.body.kind,
      suggestedPrice: req.body.suggested_price,
      suggestedCurrency: req.body.suggested_currency,
      note: req.body.note
    });
    if (out.error) return res.status(out.error === "not_found" ? 404 : 422).send(L(langOf(req), "راجع بيانات البلاغ.", "Check the report details."));
    return res.redirect(303, `/app/units/${encodeURIComponent(listing.code)}?reported=1`);
  });
  web.get("/units/:code/wanted", async (req, res) => {
    const { broker } = req.session;
    const lang = langOf(req);
    const listing = await Store.findByCode(pool, broker.agency_id, req.params.code);
    const hx = Boolean(req.get("hx-request"));
    if (!listing || listing.status !== "active" || Authz.isDataEntry(broker)) {
      if (hx) return res.status(listing ? 200 : 404).type("html").send("");
      return res.status(listing ? 200 : 404).send(page(req, res, { title: L(lang, "ليدز عايزين الوحدة", "Matching leads"), nav: "units", body: emptyState({ lang, text: L(lang, "مفيش ليدز مطابقين للوحدة دي دلوقتي.", "No matching leads for this unit right now."), retry: false, action: listing ? Kit.button({ href: `/app/units/${encodeURIComponent(listing.code)}`, label: L(lang, "رجوع للوحدة", "Back to unit") }) : Kit.button({ href: "/app/units", label: L(lang, "رجوع للوحدات", "Back to units") }) }) }));
    }
    const section = await wantedSection(pool, broker, listing, lang, req.session.csrf);
    if (hx) return res.type("html").send(String(openRow(section)));
    return page(req, res, {
      title: L(lang, `ليدز عايزين ${listing.code}`, `Matching leads · ${listing.code}`),
      nav: "units",
      body: html`${Kit.pageHeading({ title: L(lang, "ليدز عايزين الوحدة", "Matching leads"), sub: listing.code, glyph: "leads", back: { href: `/app/units/${encodeURIComponent(listing.code)}`, label: listing.code } })}
      ${section || emptyState({ lang, total0: true, text: L(lang, "مفيش ليدز مطابقين للوحدة دي دلوقتي.", "No matching leads for this unit right now."), retry: false, action: Kit.button({ href: `/app/units/${encodeURIComponent(listing.code)}`, label: L(lang, "رجوع للوحدة", "Back to unit") }) })}`
    });
  });
  web.get("/unit-reports", async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    if (!seesReports(broker)) return res.status(403).send(L(lang, "مش مسموح.", "Not allowed."));
    const pageNo = Math.max(1, Math.min(parseInt(req.query.page, 10) || 1, 1000));
    const { items, total } = await UnitReports.listOpen(pool, broker, { offset: (pageNo - 1) * UnitReports.PAGE });
    const action = (r, status, label, variant, glyph) => html`<form method="post" action="/app/unit-reports/${r.id}/resolve"><input type="hidden" name="_csrf" value="${req.session.csrf}"><input type="hidden" name="status" value="${status}">${Kit.button({ label, variant, size: "sm", icon: glyph })}</form>`;
    return page(req, res, {
      title: L(lang, "بلاغات الوحدات", "Unit reports"),
      nav: "units",
      body: html`${Kit.pageHeading({ title: L(lang, "بلاغات الوحدات", "Unit reports"), glyph: "bell", back: { href: "/app/units", label: L(lang, "الوحدات", "Units") } })}
${items.length
  ? html`<p class="ui-muted">${L(lang, `${total} بلاغ مفتوح. «تمام اتحل» مش بيغيّر حاجة في الوحدة.`, `${total} open report(s). "Resolved" does not change the unit.`)}</p>
<ul class="results">${items.map((r) => html`<li data-report="${r.id}">${Kit.card({ as: "div", cls: "tracking-record", body: html`
  <a class="tracking-title" href="/app/units/${encodeURIComponent(r.code)}"><strong><bdi dir="ltr">${r.code}</bdi>${r.title ? html` · ${r.title}` : ""}</strong></a>
  <span class="ui-pill">${L(lang, ...REPORT_KINDS[r.kind])}</span>
  ${r.suggested_price ? html`<span>${L(lang, "السعر المقترح", "Suggested price")}: ${Describe.money(Number(r.suggested_price), lang, r.suggested_currency || "EGP")}</span>` : ""}
  ${r.note ? html`<span>${r.note}</span>` : ""}
  <span class="ui-muted">${L(lang, "آخر بلاغ من", "Reported by")} <bdi>${r.reported_by_name}</bdi>${r.report_count > 1 ? L(lang, ` · اتبلغ ${r.report_count} مرات`, ` · reported ${r.report_count} times`) : ""}</span>
  <div class="row">${action(r, "resolved", L(lang, "تمام اتحل", "Resolved"), undefined, "check")}${action(r, "dismissed", L(lang, "تجاهل", "Dismiss"), "quiet", "trash")}</div>` })}</li>`)}</ul>
${Kit.pager({ page: pageNo, pages: Math.ceil(total / UnitReports.PAGE), lang, link: (n) => `/app/unit-reports?page=${n}` })}`
  : emptyState({ lang, total0: true, text: L(lang, "مفيش بلاغات مفتوحة.", "No open reports."), action: Kit.button({ href: "/app/units", label: L(lang, "رجوع للوحدات", "Back to units") }) })}`
    });
  });
  web.post("/unit-reports/:id/resolve", async (req, res) => {
    const out = await require("../../services/unitReports").resolve(pool, req.session.broker, req.params.id, { status: req.body.status || "resolved" });
    if (out.error) return res.status(out.error === "forbidden" ? 403 : 404).send(L(langOf(req), "مش مسموح.", "Not allowed."));
    return res.redirect(303, "/app/unit-reports");
  });
  web.post("/units/:code/colleague", async (req, res) => {
    const { broker } = req.session;
    const listing = await Store.findByCode(pool, broker.agency_id, req.params.code);
    if (!listing) return res.status(404).send(L(langOf(req), "مش موجود", "Not found"));
    const out = await Store.editColleagueUnit(pool, broker, listing, req.body);
    if (out.forbidden) return res.status(403).send(L(langOf(req), "مش مسموح", "Not allowed"));
    if (out.conflict) return res.status(409).send(L(langOf(req), "الوحدة دي اتغيرت. حدّث الصفحة وجرب تاني.", "This unit changed. Reload it and try again."));
    if (out.error) return res.status(422).send(out.error);
    return res.redirect(303, `/app/units/${encodeURIComponent(listing.code)}`);
  });

  // Soft delete from the unit page (keeps 10 days); restore for managers and the owner.
  web.post("/units/:code/delete", async (req, res) => {
    const { broker } = req.session;
    const listing = await Store.findByCode(pool, broker.agency_id, req.params.code);
    if (!listing || !Authz.canView(broker, listing)) return res.status(404).type("text/plain").send(L(langOf(req), "مش موجود", "Not found"));
    const out = await UnitDelete.softDelete(pool, broker, listing.id);
    if (out.error) return res.status(out.error === "forbidden" ? 403 : 400).type("text/plain").send(out.error);
    logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, listing_code: listing.code, operation_type: "unit_soft_delete", metadata: {} });
    const q = `deleted=${encodeURIComponent(listing.code)}`;
    return res.redirect(303, Authz.isManager(broker) ? `/app/units?status=deleted&${q}` : `/app/units?${q}`);
  });

  web.post("/units/:code/restore", async (req, res) => {
    const { broker } = req.session;
    const listing = await Store.findByCode(pool, broker.agency_id, req.params.code);
    if (!listing) return res.status(404).type("text/plain").send(L(langOf(req), "مش موجود", "Not found"));
    const out = await UnitDelete.restore(pool, broker, listing.id);
    if (out.error) return res.status(out.error === "forbidden" ? 403 : 400).type("text/plain").send(out.error);
    logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, listing_code: listing.code, operation_type: "unit_restore", metadata: {} });
    return res.redirect(303, `/app/units/${encodeURIComponent(out.code)}`);
  });

  /* Status from the unit page: active, sold or archived. Brokers change their own units; managers and data entry change any non-VIP unit. */
  web.post("/units/:code/status", async (req, res) => {
    const { broker } = req.session;
    const listing = await Store.findByCode(pool, broker.agency_id, req.params.code);
    if (!listing || !Authz.canView(broker, listing)) return res.status(404).type("text/plain").send(L(langOf(req), "مش موجود", "Not found"));
    const status = String(req.body.status || "");
    // Back to the page that posted (the review lists), only inside the app.
    const back = appBack(req.body.back);
    if (!["active", "sold", "archived"].includes(status)) return res.status(400).type("text/plain").send(L(langOf(req), "حالة مش معروفة", "Unknown status"));
    if (listing.status === "deleted") return res.status(400).type("text/plain").send(L(langOf(req), "الوحدة محذوفة", "Unit is deleted"));
    if (!Authz.canEdit(broker, listing)) return res.status(403).type("text/plain").send(L(langOf(req), "مش مسموح", "Not allowed"));
    if (!(await require("../../services/unitRights").mayWrite(pool, broker))) return res.status(403).type("text/plain").send(L(langOf(req), "مش مسموح: مالك الشركة قفل تعديل الوحدات للبروكرز.", "Not allowed: the agency owner switched off unit changes for brokers"));
    // "Still available" on an active unit: an empty patch still sets confirmed_at (same as the app).
    if (listing.status !== status || status === "active") {
      const changed = listing.status !== status;
      const out = await Store.applyListingPatch(pool, broker, { listing, patch: changed ? { status } : {} });
      if (out.conflict) return res.status(409).type("text/plain").send(L(langOf(req), "اتعدلت من شخص تاني، جرب تاني.", "Changed by someone else, try again"));
      logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, listing_code: listing.code, operation_type: changed ? `listing_status_${status}` : "listing_confirmed", metadata: { from: listing.status } });
    }
    return res.redirect(303, back || `/app/units/${encodeURIComponent(listing.code)}?saved=1`);
  });

  /* Bulk edit from the units list: the answer shows on the list itself. */
  web.post("/units/bulk", async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    let out;
    try {
      out = await Bulk.bulkUpdate(pool, broker, { codes: [].concat(req.body.code || []), action: req.body.action, pct: req.body.pct });
    } catch (err) {
      if (err.code !== "INVALID_BULK") throw err;
      return unitsList(req, res, { code: 422, notice: Kit.notice({ tone: "bad", text: L(lang, "اختار وحدات وإجراء صحيح (النسبة من -50% لـ +100%).", "Pick units and a valid action (percent from -50% to +100%).") }) });
    }
    logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, operation_type: "web_bulk_edit", metadata: { action: req.body.action, pct: req.body.pct || null, updated: out.updated.length, forbidden: out.forbidden.length, conflicts: out.conflicts.length } });
    const line = (label, list) => (list.length ? html`<li data-outcome>${label}: ${list.length} <span class="muted">${list.join("، ")}</span></li>` : "");
    return unitsList(req, res, {
      notice: html`<div class="ui-card ui-notice ok" role="status" data-bulk-result>
  <ul>
    ${line(L(lang, "اتعدلت", "Updated"), out.updated)}
    ${line(L(lang, "مش من حقك تعدلها", "Not yours to change"), out.forbidden)}
    ${line(L(lang, "أسعار مطور (بتتعدل بشيت الأسعار)", "Developer prices (change them with the price sheet)"), out.skipped)}
    ${line(L(lang, "اتغيرت في نفس اللحظة، جرب تاني", "Changed at the same moment, try again"), out.conflicts)}
    ${line(L(lang, "مش موجودة", "Not found"), out.missing)}
  </ul>
</div>`
    });
  });

  /** Share section: a new client link (public page) and the broker's earlier links with their opens. */
  async function shareSection(broker, listing, lang, fresh = null, clientLang = "ar", { to = "", note = "", previous = null } = {}) {
    const { rows: links } = await OpenedLinks.unified(pool, broker, { kind: "unit", unit: listing.code, mine: true, status: "active", sort: "sent" });
    const copyIn = (l) => `${Describe.clientCopy(listing, broker, { lang: l })}

🔗 ${fresh.url}`;
    const waBase = fresh ? (fresh.recipientPhone && Phone.waMeUrl(fresh.recipientPhone, copyIn(fresh.lang))) || `https://wa.me/?text=${encodeURIComponent(copyIn(fresh.lang))}` : "";
    const shareForm = html`<form method="post" action="/app/units/${encodeURIComponent(listing.code)}/share" class="ui-compact-form share-form" data-share-form>
    <label>${L(lang, "موبايل الليد أو كود الليد (اختياري)", "Client phone or lead reference (optional)")}
      <input name="to" dir="ltr" inputmode="tel" maxlength="40" placeholder="01xxxxxxxxx · L-0042" autocomplete="off" value="${to}"></label>
    <label>${L(lang, "لغة الرابط", "Link language")}<select name="lang"><option value="ar">العربية</option><option value="en"${clientLang === "en" ? raw(" selected") : ""}>English</option></select></label>
    <label class="share-note">${L(lang, "ملاحظة (اختياري)", "Note (optional)")}<input name="note" maxlength="200" value="${note}"></label>
    ${Kit.button({ label: previous ? L(lang, "ابعت تاني", "Send again") : L(lang, "اعمل رابط جديد", "Create link"), icon: "link", name: previous ? "sendAgain" : undefined, value: previous ? to : undefined })}
  </form>`;
    return html`<section class="ui-card ui-form-page share-card" id="share">
  <h2>${icon("link", 18)} ${L(lang, "رابط لليد", "Link for a client")}</h2>
  <p class="ui-muted">${L(lang, "الصفحة بتظهر لليد الصور والمواصفات بس، مفيش بيانات داخلية. هيوصلك تنبيه لما الليد يفتحها.", "The client sees the photos and facts only, nothing internal. You get an alert when they open it.")}</p>
  ${previous ? previousShare(previous, lang) : ""}
  ${fresh
    ? html`<p class="share-url" dir="ltr" data-share-url>${fresh.url}</p>
  <div class="stack ui-compact-form" data-msg-box data-copy-scope>
    <label class="share-lang">${L(lang, "لغة الرسالة", "Message language")}<select data-msg-lang><option value="ar"${fresh.lang === "en" ? "" : raw(" selected")}>العربية</option><option value="en"${fresh.lang === "en" ? raw(" selected") : ""}>English</option></select></label>
    <label>${L(lang, "الرسالة (تقدر تعدلها قبل الإرسال)", "The message (edit it before sending)")}<textarea rows="8" data-share-copy data-copy-src data-ar="${copyIn("ar")}" data-en="${copyIn("en")}">${copyIn(fresh.lang)}</textarea></label>
    <div class="ui-row share-actions">${Kit.button({ href: waBase, label: L(lang, "ابعته على واتساب", "Send on WhatsApp"), icon: "chat", cls: "btn-wa", attrs: { rel: "noopener" }, data: { "wa-base": waBase, "send-whatsapp": true } })}${Kit.button({ label: L(lang, "انسخ الرسالة", "Copy message"), type: "button", variant: "quiet", icon: "send", data: { copy: "self", "copy-fail": L(lang, "مقدرتش أنسخ. حدد الرسالة وانسخها بإيدك.", "Couldn't copy. Select the message and copy it yourself.") } })}${Kit.button({ label: L(lang, "انسخ اللينك", "Copy link"), type: "button", variant: "quiet", icon: "link", data: { copy: "[data-share-url]", "copy-fail": L(lang, "مقدرتش أنسخ اللينك. حدده وانسخه بإيدك.", "Couldn't copy the link. Select it and copy it yourself.") } })}</div>
  </div>`
    : ""}
  ${fresh ? Kit.toggle({ label: L(lang, "اعمل رابط لليد تاني", "Make a link for another client"), glyph: "plus", small: false, cls: "share-more", body: shareForm }) : shareForm}
  ${links.length
    ? html`<h3>${L(lang, "روابط قبل كده", "Earlier links")}</h3><ul class="share-links">${links.map(
        (k) => html`<li data-link-opens="${k.open_count}"><span>${k.recipient_phone ? html`<bdi dir="ltr">${k.recipient_phone}</bdi>` : L(lang, "من غير مستلم", "No recipient")}${k.note ? html` · ${k.note}` : ""}</span><span class="ui-muted">${new Date(k.created_at).toISOString().slice(0, 10)} · <a href="${focusHref(k, { unit: listing.code })}">${L(lang, `اتفتح ${k.open_count} مرة`, `opened ${k.open_count} time(s)`)}</a>${k.devices > 1 ? html` · ${L(lang, `من ${k.devices} أجهزة`, `from ${k.devices} devices`)}` : ""}</span></li>`
      )}</ul>`
    : ""}
</section>`;
  }

  // Making a client link has its own page, opened from More on the unit page.
  web.get("/units/:code/share", async (req, res, next) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const listing = await Store.findByCode(pool, broker.agency_id, req.params.code);
    if (!listing || !Authz.canView(broker, listing) || Share.unshareable(listing)) return next();
    return page(req, res, { title: listing.code, nav: "units", body: html`<div class="ui-form-col">${Kit.pageHeading({ title: html`<bdi dir="ltr">${listing.code}</bdi>` })}${await shareSection(broker, listing, lang, null, req.cookies.aq_client_lang)}</div>` });
  });

  web.post("/units/:code/share", async (req, res, next) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const listing = await Store.findByCode(pool, broker.agency_id, req.params.code);
    if (!listing || !Authz.canView(broker, listing) || Share.unshareable(listing)) return next();
    const linkLang = req.body.lang === "en" ? "en" : "ar";
    const to = String(req.body.to || "").trim().slice(0, 40);
    const note = String(req.body.note || "").trim();
    const recipient = await Recipients.resolveRecipient(pool, broker, to);
    if (recipient.error) {
      const msg = recipient.error === "lead_not_found" ? L(lang, "الليد ده مش موجود عندك.", "No lead with that reference.") : L(lang, "رقم مش مظبوط (01xxxxxxxxx أو L-0042).", "That number isn't valid (01xxxxxxxxx or L-0042).");
      return page(req, res, { title: listing.code, nav: "units", body: html`${Kit.pageHeading({ title: html`<bdi dir="ltr">${listing.code}</bdi>` })}${Kit.notice({ tone: "bad", text: msg })}${await shareSection(broker, listing, lang, null, req.cookies.aq_client_lang)}` }, 400);
    }
    if (recipient.leadId && req.body.sendAgain !== to) {
      const { rows } = await OpenedLinks.unified(pool, broker, { kind: "unit", unit: listing.code, leadId: recipient.leadId, sort: "sent" });
      if (rows[0]) return page(req, res, { title: listing.code, nav: "units", body: html`<div class="ui-form-col">${Kit.pageHeading({ title: html`<bdi dir="ltr">${listing.code}</bdi>` })}${await shareSection(broker, listing, lang, null, linkLang, { to, note, previous: rows[0] })}</div>` });
    }
    const fresh = await Share.createShareLink(pool, broker, listing, { channel: "web", lang: linkLang, recipient, source: "web", note: note || null });
    return page(req, res, { title: listing.code, nav: "units", body: html`<div class="ui-form-col">${Kit.pageHeading({ title: html`<bdi dir="ltr">${listing.code}</bdi>` })}${await shareSection(broker, listing, lang, { ...fresh, lang: linkLang }, req.cookies.aq_client_lang)}</div>` });
  });

  // Photos to a client in one tap: the browser's share sheet (navigator.share with files) opens WhatsApp with the
  // pictures; Telegram can't forward several photos without its own captions and timestamps.
  // The unit's flyer on the web: made on the first call, then cached. "Without brand" drops the agency logo and contact details.
  web.get("/units/:code/flyer", async (req, res, next) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const listing = await Store.findByCode(pool, broker.agency_id, req.params.code);
    if (!listing || !Authz.canView(broker, listing) || listing.status !== "active" || Authz.isDataEntry(broker)) return next();
    const theme = req.query.theme === "light" ? "light" : "dark";
    const unbranded = req.query.unbranded === "1";
    const code = encodeURIComponent(listing.code);
    // Nothing is made until a style is picked: the first visit only shows the choices.
    const make = req.query.make === "1";
    let out = null;
    if (make) {
      const gate = await RateLimit.hit(pool, `flyer:broker:${broker.id}`, RateLimit.LIMITS.searchBroker);
      out = gate.allowed ? await Flyer.flyerUrlFor(pool, broker, listing, { theme, lang, unbranded }) : { error: "rate" };
    }
    const link = (t, u, label) => Kit.button({ href: `/app/units/${code}/flyer?make=1&theme=${t}${u ? "&unbranded=1" : ""}`, label, variant: make && theme === t && unbranded === u ? "main" : "quiet", cls: make && theme === t && unbranded === u ? "active" : "" });
    return page(req, res, {
      title: listing.code,
      nav: "units",
      body: html`${Kit.pageHeading({ title: L(lang, `فلاير ${listing.code}`, `Flyer ${listing.code}`), glyph: "photos" })}
<section class="ui-card stack" data-flyer>
  <div class="row wrap">
    ${link("dark", false, L(lang, "غامق", "Dark"))}${link("light", false, L(lang, "فاتح", "Light"))}${link("dark", true, L(lang, "غامق من غير بيانات الشركة", "Dark, no brand"))}${link("light", true, L(lang, "فاتح من غير بيانات الشركة", "Light, no brand"))}
  </div>
  ${!out ? html`<p class="muted">${L(lang, "اختار الشكل. الفلاير بيتعمل لما تدوس على واحد.", "Pick a style. The flyer is made when you tap one.")}</p>${Kit.button({ href: `/app/units/${code}`, label: L(lang, "رجوع للوحدة", "Back to the unit"), variant: "quiet" })}` : out.url
    ? html`<a href="${out.url}" target="_blank" rel="noopener" data-no-lock><img src="${out.url}" alt="" class="flyer-img" data-flyer-image></a>
  <div class="row wrap">${Kit.button({ label: L(lang, "شارك الفلاير", "Share flyer"), type: "button", icon: "send", data: { "share-image": out.url, "share-name": `${listing.code}-flyer.jpg` } })} ${Kit.button({ href: out.url, label: L(lang, "نزّل الفلاير", "Download flyer"), variant: "quiet", icon: "import", attrs: { download: `${listing.code}-flyer.jpg`, target: "_blank", rel: "noopener" }, data: { "download-image": true, "download-name": `${listing.code}-flyer.jpg` } })}
  ${Kit.button({ href: `/app/units/${code}`, label: L(lang, "رجوع للوحدة", "Back to the unit"), variant: "quiet" })}</div>`
    : Kit.notice({ tone: "bad", text: out.error === "busy" || out.error === "rate" ? L(lang, "الفلاير مشغول دلوقتي. جرب بعد شوية.", "The flyer maker is busy. Try again in a moment.") : L(lang, "معرفناش نعمل الفلاير. جرب تاني.", "The flyer could not be made. Try again.") })}
</section>`
    });
  });

  web.get("/units/:code/share-media", async (req, res, next) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const listing = await Store.findByCode(pool, broker.agency_id, req.params.code);
    if (!listing || !Authz.canView(broker, listing) || listing.status !== "active") return next();
    const images = (await imagesOf(pool, listing, { photosOnly: true })).slice(0, 10);
    const code = encodeURIComponent(listing.code);
    const messageLang = req.cookies.aq_client_lang === "en" || req.cookies.aq_client_lang === "ar" ? req.cookies.aq_client_lang : lang;
    const text = Describe.clientCopy(listing, broker, { lang: messageLang });
    const copies = { ar: Describe.clientCopy(listing, broker, { lang: "ar" }), en: Describe.clientCopy(listing, broker, { lang: "en" }) };
    const agency = (await pool.query("SELECT logo_url, ad_settings FROM agencies WHERE id = $1", [listing.agency_id])).rows[0] || {};
    const hasLogo = Boolean(agency.logo_url);
    const v = require("../../lib/watermark").logoVersion(agency.logo_url, agency.ad_settings || {});
    const plainSrc = (i) => `/app/units/${code}/photos/${i.id}`;
    return page(req, res, {
      title: listing.code,
      nav: "units",
      body: html`${Kit.pageHeading({ title: L(lang, `صور ${listing.code} لليد`, `${listing.code} photos for a client`), glyph: "photos" })}
<section class="ui-card stack" id="share-media" data-share-text="${text}">
  ${images.length
    ? html`${hasLogo ? html`<label><input type="checkbox" data-photo-logo> ${L(lang, "لوجو الشركة على الصور", "Agency logo on photos")}</label>` : ""}
  <div class="photos">${images.map((i) => html`<img src="${plainSrc(i)}" alt="" loading="lazy" data-share-photo data-plain="${plainSrc(i)}" data-branded="/app/units/${code}/ad/photos/${i.id}?logo=1&v=${v}">`)}</div>
  <label class="stack">${L(lang, "وصف الوحدة (بيتبعت مع الصور، وبيتنسخ لو التطبيق شال النص)", "Unit description (sent with the photos, and copied in case the app drops the text)")}<textarea rows="8" data-share-copy data-ar="${copies.ar}" data-en="${copies.en}">${text}</textarea></label>
  <label>${L(lang, "لغة الرسالة", "Message language")} <select data-msg-lang><option value="ar"${messageLang === "en" ? "" : raw(" selected")}>العربية</option><option value="en"${messageLang === "en" ? raw(" selected") : ""}>English</option></select></label>
  ${Kit.button({ label: L(lang, `ابعت ${images.length} صور (واتساب أو أي تطبيق)`, `Send ${images.length} photos (WhatsApp or any app)`), type: "button", icon: "send", data: { "share-media": true } })}
  <p class="muted" data-share-status></p>
  <p class="muted">${L(lang, "لو الزرار مش شغال على جهازك: دوس على الصورة مطولاً واحفظها، أو ابعت رابط الوحدة.", "If the button doesn't work on this device: long-press a photo to save it, or send the unit link.")}</p>`
    : html`<p class="muted">${L(lang, "مفيش صور للوحدة دي.", "This unit has no photos.")}</p>`}
</section>
<p>${Kit.button({ href: `/app/units/${code}`, label: L(lang, "رجوع للوحدة", "Back to the unit"), variant: "quiet", size: "sm" })}</p>`
    });
  });

  // One of the unit's photos served same-origin (the share page turns them into files for the share sheet).
  web.get("/units/:code/photos/:id", async (req, res, next) => {
    const { broker } = req.session;
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return next();
    const listing = await Store.findByCode(pool, broker.agency_id, req.params.code);
    if (!listing || !Authz.canView(broker, listing)) return next();
    const { rows } = await pool.query(`SELECT url FROM listing_images WHERE id = $1 AND listing_id = $2 AND agency_id = $3 AND ${Store.SHOWABLE}`, [
      req.params.id,
      listing.id,
      listing.agency_id
    ]);
    const file = rows[0] ? await Storage.downloadListingImage(rows[0].url) : null;
    if (!file) return next();
    res.set({ "Content-Type": /^image\/(jpeg|png|webp)$/.test(file.mimeType) ? file.mimeType : "image/jpeg", "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" });
    return res.send(file.buffer);
  });

  async function leaseCard(req, broker, listing, lang) {
    const lease = await Leases.forListing(pool, listing);
    if (lease ? !await Leases.canRead(pool, broker, listing, lease) : !Authz.canEdit(broker, listing) || Authz.isDataEntry(broker)) return "";
    const write = await require("../../services/unitRights").mayWrite(pool, broker);
    if (!lease && !write) return "";
    const contacts = lease ? await Leases.contacts(pool, broker, listing, lease) : { tenant: null, owner: null };
    const prefill = { tenant: String(req.query.lease_tenant || "").slice(0, 120), start: /^\d{4}-\d{2}-\d{2}$/.test(req.query.lease_start || "") ? req.query.lease_start : "", rent: String(req.query.lease_rent || "").replace(/[^0-9.]/g, "").slice(0, 12) };
    const extra = lease ? { ...await Leases.extras(pool, lease), notes: await Leases.notes(pool, listing) } : null;
    return leaseSection(listing, lease, lang, req.session.csrf, req.query.lease, await Leases.tenantChoices(pool, broker), contacts, prefill, extra, !Authz.isDataEntry(broker), write);
  }

  // The owner's "brokers may not edit" switch covers lease changes, like the API.
  const writesOff = async (broker) => !(await require("../../services/unitRights").mayWrite(pool, broker));

  web.post("/units/:code/lease/done", async (req, res, next) => {
    const { broker } = req.session;
    const listing = await Store.findByCode(pool, broker.agency_id, req.params.code);
    if (!listing || !Authz.canView(broker, listing)) return next();
    if (await writesOff(broker)) return res.status(403).send(L(langOf(req), "مش مسموح.", "Not allowed."));
    const out = await Leases.done(pool, broker, listing, req.body.kind, { note: req.body.note, end: req.body.end });
    if (out.error === "forbidden") return res.status(403).send(L(langOf(req), "مش مسموح.", "Not allowed."));
    return res.redirect(303, `/app/units/${encodeURIComponent(listing.code)}?lease=${out.error ? `bad_${out.error}` : "saved"}#lease`);
  });

  for (const [action, run] of [
    ["extend", (broker, listing, body) => Leases.extend(pool, broker, listing, { months: Number(body.months), end: body.end })],
    ["note", (broker, listing, body) => Leases.addNote(pool, broker, listing, body.note)]
  ]) {
    web.post(`/units/:code/lease/${action}`, async (req, res, next) => {
      const { broker } = req.session;
      const listing = await Store.findByCode(pool, broker.agency_id, req.params.code);
      if (!listing || !Authz.canView(broker, listing)) return next();
      if (await writesOff(broker)) return res.status(403).send(L(langOf(req), "مش مسموح.", "Not allowed."));
      const out = await run(broker, listing, req.body);
      if (out.error === "forbidden") return res.status(403).send(L(langOf(req), "مش مسموح.", "Not allowed."));
      return res.redirect(303, `/app/units/${encodeURIComponent(listing.code)}?lease=${out.error ? `bad_${out.error}` : "saved"}#lease`);
    });
  }

  // N4: the lease of a rented unit, with opt-in renewal and increase reminders (services/leases.js).
  web.post("/units/:code/lease", async (req, res, next) => {
    const { broker } = req.session;
    const listing = await Store.findByCode(pool, broker.agency_id, req.params.code);
    if (!listing || !Authz.canView(broker, listing)) return next();
    if (await writesOff(broker)) return res.status(403).send(L(langOf(req), "مش مسموح.", "Not allowed."));
    const out = req.body.remove === "1" ? await Leases.remove(pool, broker, listing) : await Leases.save(pool, broker, listing, req.body);
    if (out.error === "forbidden") return res.status(403).send(L(langOf(req), "مش مسموح.", "Not allowed."));
    return res.redirect(303, `/app/units/${encodeURIComponent(listing.code)}?lease=${out.error ? `bad_${out.error}` : req.body.remove === "1" ? "removed" : "saved"}#lease`);
  });

  /** The agency-only box: pin, unit number and address, the ask-for-access button, and open asks to answer. */
  async function privateSection(broker, listing, view, lang, csrf, notice) {
    const path = `/app/units/${encodeURIComponent(listing.code)}`;
    const hidden = html`<input type="hidden" name="_csrf" value="${csrf}">`;
    const notes = { saved: L(lang, "اتحفظ.", "Saved."), bad_pin: L(lang, "اللوكيشن مش مفهوم. الصق لينك جوجل ماب كامل أو الإحداثيات (30.04, 31.23).", "That location isn't clear. Paste a full Google Maps link or the coordinates (30.04, 31.23)."), asked: L(lang, "طلبك اتبعت لصاحب الوحدة والمديرين.", "Your ask went to the unit's broker and the managers."), answered: L(lang, "اتسجل الرد.", "Answer saved.") };
    if (!(await Privacy.canSee(pool, broker, listing))) {
      const asked = await Privacy.hasPending(pool, broker, listing);
      return html`<section class="ui-card private" id="private">
  <h2>${icon("lock", 18)} ${L(lang, "بيانات خاصة بالشركة", "Agency-only details")}</h2>
  ${notice && notes[notice] ? Kit.notice({ tone: "ok", text: notes[notice] }) : ""}
  <p class="muted">${L(lang, "المالك والعمولة ورقم الوحدة والعنوان واللوكيشن بيشوفهم صاحب الوحدة والمديرين بس.", "The owner, commission, unit number, address and pin are for the unit's broker and the managers.")}</p>
  ${asked
    ? Kit.tag({ tone: "info", text: L(lang, "طلبت تشوفها، مستني الرد", "You asked; waiting for an answer") })
    : html`<form method="post" action="${path}/access">${hidden}${Kit.button({ label: L(lang, "اطلب تشوفها", "Ask to see them"), variant: "quiet", icon: "lock" })}</form>`}
</section>`;
    }
    const pin = await Privacy.pinOf(pool, listing);
    const d = listing.details || {};
    const editable = Authz.canEdit(broker, listing);
    const asks = await Privacy.pendingFor(pool, broker, listing);
    return html`<section class="ui-card private stack" id="private">
  <h2>${icon("lock", 18)} ${L(lang, "اللوكيشن والعنوان (للشركة بس)", "Location and address (agency only)")}</h2>
  ${notice && notes[notice] ? Kit.notice({ tone: notice.startsWith("bad") ? "bad" : "ok", text: notes[notice] }) : ""}
  <p class="muted ui-small">${L(lang, "مش بيظهر في البحث ولا في لينكات الوحدات للعملا.", "Never shown in search or client links.")}</p>
  ${pin ? html`<p>${Kit.button({ href: Privacy.mapsUrl(pin), label: L(lang, "افتح على الخريطة", "Open the map"), icon: "pin", variant: "quiet", attrs: { target: "_blank", rel: "noopener" }, data: { pin: true } })}${pin.from === "project" ? html` <span class="muted ui-small">${L(lang, "(لوكيشن المشروع)", "(the project's pin)")}</span>` : ""}</p>` : ""}
  ${d.unit_no || d.address ? html`<p>${d.unit_no ? html`${L(lang, "رقم الوحدة", "Unit no.")}: <strong>${d.unit_no}</strong>` : ""}${d.unit_no && d.address ? " · " : ""}${d.address || ""}</p>` : ""}
  ${editable
    ? html`<details${pin || d.unit_no || d.address ? "" : html` open`}><summary>${pin || d.unit_no || d.address ? L(lang, "تعديل", "Edit") : L(lang, "ضيف اللوكيشن", "Add the location")}</summary>
  <form method="post" action="${path}/private" class="stack" data-pin-form>${hidden}
    <label>${L(lang, "لينك جوجل ماب أو الإحداثيات", "Google Maps link or coordinates")}<input name="pin" dir="ltr" autocomplete="off" value="${listing.lat != null ? `${listing.lat}, ${listing.lng}` : ""}" placeholder="https://maps.google.com/…"></label>
    ${Kit.button({ label: L(lang, "استخدم مكاني دلوقتي", "Use where I am now"), type: "button", variant: "quiet", icon: "pin", data: { "my-location": true, fail: L(lang, "مقدرناش نجيب مكانك. الصق اللينك.", "Couldn't get your location. Paste the link.") }, attrs: { hidden: true } })}
    <div class="grid two">
      <label>${L(lang, "رقم الوحدة", "Unit no.")}<input name="unit_no" maxlength="40" value="${d.unit_no || ""}"></label>
      <label>${L(lang, "العنوان", "Address")}<input name="address" maxlength="200" value="${d.address || ""}"></label>
    </div>
    <p class="muted ui-small">${L(lang, "لو هتستخدم مكانك الحالي، اتأكد إنك في الوحدة قبل الحفظ.", "Use your current location only when you’re at the unit.")}</p>
    ${Kit.button({ label: L(lang, "حفظ", "Save") })}
  </form></details>`
    : ""}
  ${asks.length
    ? html`<div id="access" class="stack"><h3>${L(lang, "طلبات تشوف البيانات دي", "Asks to see these details")}</h3>${asks.map(
        (a) => html`<form method="post" action="${path}/access/${a.id}" class="row between">${hidden}<span>${a.name}</span><span class="row">${Kit.button({ label: L(lang, "موافق", "Allow"), name: "approve", value: "1", size: "sm" })}${Kit.button({ label: L(lang, "لأ", "Decline"), name: "approve", value: "0", variant: "quiet", size: "sm" })}</span></form>`
      )}<p class="muted ui-small">${L(lang, `الموافقة لمدة ${Privacy.GRANT_DAYS} يوم.`, `Access lasts ${Privacy.GRANT_DAYS} days.`)}</p></div>`
    : ""}
</section>`;
  }

  // The agency owner moves a unit in or out of the private portfolio.
  web.post("/units/:code/portfolio", async (req, res, next) => {
    const { broker } = req.session;
    const listing = await Store.findByCode(pool, broker.agency_id, req.params.code);
    if (!listing || !Authz.isAgencyOwner(broker)) return next();
    await Portfolio.setPrivate(pool, broker, "unit", listing.id, req.body.value === "1");
    return res.redirect(303, `/app/units/${encodeURIComponent(listing.code)}`);
  });

  web.post("/units/:code/private", async (req, res, next) => {
    const { broker } = req.session;
    const listing = await Store.findByCode(pool, broker.agency_id, req.params.code);
    if (!listing || !Authz.canEdit(broker, listing)) return next();
    const raw = String(req.body.pin || "").trim();
    const pin = raw ? Privacy.parsePin(raw) : null;
    const back = (n) => res.redirect(303, `/app/units/${encodeURIComponent(listing.code)}?private=${n}#private`);
    if (raw && !pin) return back("bad_pin");
    await Privacy.setPin(pool, broker, listing, pin);
    const clean = (v, n) => String(v || "").trim().slice(0, n) || null;
    await pool.query(
      `UPDATE listings SET details = (details - 'unit_no' - 'address') || jsonb_strip_nulls(jsonb_build_object('unit_no', $3::text, 'address', $4::text)), updated_at = now() WHERE id = $1 AND agency_id = $2`,
      [listing.id, broker.agency_id, clean(req.body.unit_no, 40), clean(req.body.address, 200)]
    );
    return back("saved");
  });

  web.post("/units/:code/access", async (req, res, next) => {
    const { broker } = req.session;
    const listing = await Store.findByCode(pool, broker.agency_id, req.params.code);
    if (!listing || !Authz.canView(broker, listing)) return next();
    await Privacy.requestAccess(pool, broker, listing);
    const back = appBack(req.body.back);
    if (back) return res.redirect(303, back);
    return res.redirect(303, `/app/units/${encodeURIComponent(listing.code)}?private=asked#private`);
  });

  web.post("/units/:code/access/:id", async (req, res, next) => {
    const { broker } = req.session;
    const listing = await Store.findByCode(pool, broker.agency_id, req.params.code);
    if (!listing || !/^\d{1,12}$/.test(req.params.id)) return next();
    const out = await Privacy.decide(pool, broker, listing, Number(req.params.id), req.body.approve === "1");
    if (!out.ok) return res.status(out.reason === "not_allowed" ? 403 : 404).send(L(langOf(req), "مش مسموح.", "Not allowed."));
    return res.redirect(303, `/app/units/${encodeURIComponent(listing.code)}?private=answered#private`);
  });

  web.get("/units/:code", async (req, res, next) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const listing = await Store.findByCode(pool, broker.agency_id, req.params.code);
    if (!listing || !Authz.canView(broker, listing)) return next();
    const images = await imagesOf(pool, listing, { photosOnly: !(Authz.isManager(broker) || listing.broker_id === broker.id) });
    const market = listing.status === "active" ? await Insights.forUnit(pool, listing) : null;
    const [project, prices] = await Promise.all([Catalogue.projectForUnit(pool, listing), PriceSheets.history(pool, listing)]);
    const status = { active: L(lang, "متاحة", "Active"), sold: L(lang, "مباعة", "Sold"), archived: L(lang, "مؤرشفة", "Archived"), deleted: L(lang, "محذوفة", "Deleted") }[listing.status] || listing.status;
    const conf = Describe.compactLine({ code: "", confirmed_at: listing.confirmed_at }, lang).match(/✅ \S+/);
    const view = await Privacy.forBroker(pool, broker, listing);
    const owner = !view.hidden && (!Authz.isDataEntry(broker) || (await Owners.dataEntryOwnersOn(pool, broker.agency_id))) ? await unitOwnerBlock(pool, broker, listing, lang, req.session.csrf) : {};
    const priv = await privateSection(broker, listing, view, lang, req.session.csrf, req.query.private);
    const base = `/app/units/${encodeURIComponent(listing.code)}`;
    const canEdit = Authz.canEdit(broker, listing);
    const active = listing.status === "active";
    const callOwner = !view.hidden && !Authz.isDataEntry(broker) ? Phone.normalizePhone(view.listing.details?.owner_phone) : null;
    const mayAskOwner = !view.hidden && (await OwnerConfirm.mayAsk(pool, broker, listing));
    const ownerAnswer = mayAskOwner ? await OwnerConfirm.pendingFor(pool, listing) : null;
    const sendable = active && !Share.unshareable(listing);
    const editItem = canEdit ? html`<a href="${base}/edit">${icon("edit", 17)} ${L(lang, "تعديل", "Edit")}</a>` : "";
    // The one main step: send the unit to a client; a unit that can't be sent opens for editing instead.
    const mainAction = sendable
      ? Kit.button({ href: `${base}/share`, label: L(lang, "ابعت لليد", "Send to client"), icon: "send", data: { "share-start": true } })
      : canEdit ? Kit.button({ href: `${base}/edit`, label: L(lang, "تعديل", "Edit"), icon: "edit" }) : "";
    const hasInstallments = Boolean(listing.down_payment_value || listing.installment_years || listing.installment_value);
    const canCalculate = active && listing.listing_type !== "rent" && !Authz.isDataEntry(broker) && (listing.inventory_type !== "resale_unit" || hasInstallments);
    const moreItems = [
      active && !Authz.isDataEntry(broker) ? html`<a href="${base}/ad" data-prepare-ad>${icon("send", 17)} ${L(lang, "جهّز إعلان", "Prepare ad")}</a>` : "",
      sendable ? editItem : "",
      active && mayAskOwner ? html`<a href="${base}/ask-owner" data-ask-owner>${icon("send", 17)} ${L(lang, "اسأل المالك", "Ask the owner")}</a>` : "",
      canCalculate ? html`<a href="/app/payment?unit=${encodeURIComponent(listing.code)}" data-payment-start>${icon("calculator", 17)} ${listing.inventory_type === "resale_unit" ? L(lang, "خطة السداد", "Payment plan") : L(lang, "حاسبة السداد", "Payment calculator")}</a>` : "",
      active && !Authz.isDataEntry(broker) ? html`<a href="/app/compare?codes=${encodeURIComponent(listing.code)}" data-compare-start>${icon("compare", 17)} ${L(lang, "قارن", "Compare")}</a>` : "",
      active && !Authz.isDataEntry(broker) ? html`<a href="${base}/flyer">${icon("photos", 17)} ${L(lang, "الفلاير", "Flyer")}</a>` : "",
      images.length && active ? html`<a href="${base}/share-media">${icon("photos", 17)} ${L(lang, "ابعت الصور لليد", "Send photos to a client")}</a>` : "",
      Authz.isAgencyOwner(broker) ? html`<form method="post" action="${base}/portfolio" data-portfolio><input type="hidden" name="_csrf" value="${req.session.csrf}"><input type="hidden" name="value" value="${listing.is_private ? "0" : "1"}">${Kit.button({ label: listing.is_private ? L(lang, "شيل الـ VIP", "Remove VIP") : L(lang, "خليها VIP", "Make VIP"), icon: "star", variant: "quiet" })}</form>` : "",
      Authz.canDeleteUnit(broker, listing) ? html`<form method="post" action="${base}/delete" data-confirm="${L(lang, "تحذف الوحدة؟ المدير يقدر يرجعها لمدة 10 أيام.", "Delete this unit? A manager can restore it for 10 days.")}">${Kit.button({ label: L(lang, "احذف", "Delete"), icon: "trash", variant: "quiet", cls: "unit-delete" })}</form>` : ""
    ].filter(Boolean);
    const unitTags = html`<div class="unit-head"><h1 dir="ltr">${listing.code}</h1>${Kit.tag({ text: status, tone: { active: "ok", sold: "info", deleted: "bad" }[listing.status] || "" })}${listing.property_type && Describe.TYPE_LABELS[String(listing.property_type).toLowerCase()] ? Kit.tag({ text: Describe.typeLabel(listing, lang), data: { "property-type": listing.property_type } }) : ""}${listing.is_private ? Kit.tag({ text: "VIP", tone: "info", icon: "star" }) : ""}${conf ? html`<span class="unit-confirmed">${icon("check", 15)} ${conf[0].slice(2)}</span>` : ""}
    ${canEdit && listing.status !== "deleted" ? html`<form method="post" action="${base}/status" data-unit-status><input type="hidden" name="_csrf" value="${req.session.csrf}">
      ${menu({ label: L(lang, "غيّر الحالة", "Change status"), ico: "pulse", cls: "status-menu", items: [["active", L(lang, "متاحة", "Active")], ["sold", L(lang, "مباعة", "Sold")], ["archived", L(lang, "مؤرشفة", "Archived")]].filter(([v]) => v !== listing.status).map(([v, t]) => Kit.button({ label: t, name: "status", value: v, variant: "quiet" })) })}</form>` : ""}</div>`;
    return page(req, res, {
      title: listing.code,
      nav: "units",
      body: html`<div class="record-page"><article class="ui-card unit-card unit-detail" data-code="${listing.code}">
  ${req.query.reported ? Kit.notice({ tone: "ok", text: L(lang, "بلاغك وصل للمدير.", "Your report reached the manager.") }) : ""}
  ${req.query.saved ? Kit.notice({ tone: "ok", data: { saved: true }, text: L(lang, "اتحفظت", "Saved"), action: Kit.button({ href: "/app/units/new", label: L(lang, "ضيف وحدة تانية", "Add another unit"), icon: "plus", variant: "quiet", size: "sm" }) }) : ""}
  ${req.query.owner_answer === "stale" ? Kit.notice({ tone: "warn", text: L(lang, "الوحدة اتعدلت بعد رد المالك. راجعها وابعت لينك جديد.", "The unit was edited after the owner answered. Check it and send a new link.") }) : ""}
  ${ownerAnswer ? ownerAnswerCard(ownerAnswer, base, lang, req.session.csrf) : ""}
  <div class="unit-overview${images.length ? " unit-overview-photos" : ""}">
    ${images.length ? carousel(images.map((i) => i.url), lang) : html`<p class="unit-no-media">${icon("photos", 17)} ${L(lang, "مفيش صور للوحدة", "No photos yet")}${canEdit ? html` ${Kit.button({ href: `${base}/edit#uf-photos`, label: L(lang, "ضيف صور", "Add photos"), icon: "plus", variant: "quiet", size: "sm" })}` : ""}</p>`}
    <div class="unit-overview-facts">${factList(view.listing, lang, { overview: true, ownerProfile: owner.profile, tags: unitTags, ownerMove: callOwner || String(owner.move || "") ? html`${callOwner ? Kit.button({ href: `tel:+${callOwner}`, label: L(lang, "كلّم المالك", "Call owner"), icon: "phone", variant: "quiet", size: "sm", data: { "call-owner": true } }) : ""}${owner.move || ""}` : "" })}</div>
  </div>
  ${project ? projectLine(project, lang, { catalogue: Boolean(listing.details?.catalogue) }) : ""}
  ${listing.details?.owner_lead && Authz.canEdit(broker, listing) && !Authz.isDataEntry(broker) ? html`<p class="muted" data-owner-lead>${icon("link", 17)} ${L(lang, "المالك ليد عندك", "The owner is your client")}: <a href="/app/leads/${encodeURIComponent(listing.details.owner_lead)}">${listing.details.owner_lead}</a></p>` : ""}
  ${Authz.canEditSharedUnit(broker, listing) && await require("../../services/unitRights").mayWrite(pool, broker) ? html`<details class="ui-card"><summary>${L(lang, "عدّل الوحدة", "Edit shared unit")}</summary>
  <form method="post" action="/app/units/${encodeURIComponent(listing.code)}/colleague" class="stack">
    <input type="hidden" name="_csrf" value="${req.session.csrf}">
    <input type="hidden" name="version" value="${listing.version}">
    <label>${L(lang, "السعر", "Price")} <input name="price" type="number" min="0" step="any" value="${listing.price_value ?? ""}"></label>
    <label>${L(lang, "الوصف", "Description")} <textarea name="description" maxlength="4000">${listing.description || ""}</textarea></label>
    <label>${L(lang, "الحالة", "Status")} <select name="status">${[["active", "متاحة", "Available"], ["sold", "اتباعت أو اتأجرت", "Sold or rented"], ["archived", "أرشيف", "Archived"]].map(([status, ar, en]) => html`<option value="${status}"${listing.status === status ? html` selected` : ""}>${L(lang, ar, en)}</option>`)}</select></label>
    ${Kit.button({ label: L(lang, "احفظ", "Save") })}
  </form></details>` : ""}
  ${(() => {
    const isPrimary = listing.inventory_type === "developer_model" || Boolean(listing.is_primary_developer);
    if (isPrimary || canEdit || Authz.canEditSharedUnit(broker, listing) || listing.status === "deleted") return "";
    return Kit.card({ collapsible: true, title: L(lang, "بلّغ عن تغيير سعر أو بيع", "Report price change / Sold"), body: html`
    <form method="post" action="/app/units/${encodeURIComponent(listing.code)}/report" class="stack">
      <input type="hidden" name="_csrf" value="${req.session.csrf}">
      <label>${L(lang, "نوع البلاغ", "Report type")} <select name="kind"><option value="price_change">${L(lang, "السعر اتغير", "Price changed")}</option><option value="sold">${L(lang, "اتباعت أو اتأجرت", "Sold or rented")}</option><option value="unavailable">${L(lang, "مش متاحة حالياً", "Unavailable")}</option></select></label>
      <label>${L(lang, "السعر الجديد (لو اتغير)", "New price (if changed)")} <input name="suggested_price" type="number" min="1" step="any"></label>
      <label>${L(lang, "العملة", "Currency")} <select name="suggested_currency"><option value="EGP">EGP</option><option value="USD">USD</option><option value="EUR">EUR</option></select></label>
      <label>${L(lang, "ملاحظة (اختياري)", "Note (optional)")} <input name="note" maxlength="500"></label>
      ${Kit.button({ label: L(lang, "ابعت للمراجعة", "Send for review") })}
    </form>` });
  })()}
  ${market ? marketLine(market, listing, lang) : ""}
  ${historyLine(prices, lang)}
</article>
<div class="unit-sections">
${openRow(priv, Boolean(req.query.private))}
${await linkSummary(pool, broker, { unit: listing.code }, lang)}
${listing.listing_type === "rent" ? openRow(await leaseCard(req, broker, listing, lang), Boolean(req.query.lease || req.query.lease_tenant)) : ""}
${listing.status === "active" && !Authz.isDataEntry(broker) ? html`<div hx-get="/app/units/${encodeURIComponent(listing.code)}/wanted" hx-trigger="load" hx-swap="outerHTML" data-no-lock data-wanted></div>` : ""}
</div>
<nav class="unit-actions bottom-bar${req.query.highlight === "share" ? " is-highlight-pulse" : ""}" id="unit-actions" aria-label="${L(lang, "إجراءات", "Actions")}">
  ${mainAction}
  ${moreItems.length ? menu({ label: L(lang, "المزيد", "More"), items: moreItems, attrs: "data-unit-more" }) : ""}
</nav></div>`
    });
  });
}

/** The owner's answer waiting for a decision. */
function ownerAnswerCard(a, base, lang, csrf) {
  const words = L(lang, ...OwnerConfirm.ANSWER_WORDS[a.answer]);
  const form = (approve, button) => html`<form method="post" action="${base}/owner-answer/${a.id}"><input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="approve" value="${approve}">${button}</form>`;
  return Kit.card({ title: L(lang, "رد المالك", "The owner answered"), data: { "owner-answer": a.answer }, body: html`
    <p><strong>${words}</strong>${a.new_price ? html` · ${Number(a.new_price).toLocaleString("en-US")}` : ""}</p>
    <div class="row wrap">${form("1", Kit.button({ label: L(lang, "وافق", "Approve") }))}${form("0", Kit.button({ label: L(lang, "ارفض", "Refuse"), variant: "quiet" }))}</div>` });
}

module.exports = { register, imagesOf };
