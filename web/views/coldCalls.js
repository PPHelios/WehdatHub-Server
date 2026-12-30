// web/views/coldCalls.js — HTML views for Cold Calling sheets, browser-grid import preview, and 1-tap calling.
"use strict";

const { requestFields } = require("./leads");
const { assignee } = require("./assignee");
const Kit = require("./kit");

const Phone = require("../../domain/phone");
const ColdCallImport = require("../../domain/coldCallImport");
const { html, raw, phoneLtr, isBlankFigure } = require("../html");
const { fileDropzone } = require("./ui");
const { emptyState } = require("./empty");
const { icon } = require("../icons");
const { L } = require("../../lib/copy");
const Sheets = require("../../lib/sheets");

/** The import parsers refuse bigger files; the form says so up front. */
const LIMITS = { rows: Sheets.MAX_ROWS, mb: Sheets.MAX_BYTES / (1024 * 1024) };

const STATUS_LABELS = {
  unworked: ["جديد", "Unworked"],
  no_answer: ["مبيردش", "No answer"],
  call_back: ["معاودة اتصال", "Call back"],
  not_interested: ["مش مهتم", "Not interested"],
  wrong_number: ["رقم غلط", "Wrong number"],
  existing_lead: ["ليد موجود", "Existing lead"],
  converted: ["اتحول لليد", "Converted"],
  need_unit: ["محتاج إضافة وحدة", "Need to add unit"],
  unit_collected: ["الوحدة اتضافت", "Unit collected"],
  do_not_contact: ["ممنوع الاتصال", "Do not contact"],
  removed: ["الرقم اتشال", "Number removed"]
};

const SHEET_KIND_LABELS = {
  leads: ["ليدز (مشترين / مستأجرين)", "Leads (buyers / tenants)"],
  owners: ["مُلّاك (جمع وحدات)", "Owners (unit collection)"],
  mixed: ["مختلط (مُلّاك وليدز)", "Mixed (owners & leads)"]
};

const statusLabel = (st, lang) => {
  const p = STATUS_LABELS[st];
  return p ? L(lang, p[0], p[1]) : st;
};

/** "Call next": one tap opens the dialer on the next due number (the app's queue, ColdCalls.nextRow); the second link goes to the row to log the result. */
function callNextCard(next, lang) {
  const row = next && next.row;
  const dial = row && row.call_phone;
  if (!dial) return "";
  return html`<section class="ui-card row between" data-call-next>
  <span><strong>${row.name || L(lang, "بدون اسم", "No name")}</strong> · ${phoneLtr(Phone.displayPhone(dial))}<br><span class="muted ui-small">${next.due} ${L(lang, "معادها دلوقتي", "due now")}</span></span>
  <span class="row">${Kit.button({ href: Phone.telUrl(dial), label: L(lang, "اتصل بالرقم الجاي", "Call next"), icon: "phone", data: { "call-next-tel": true } })}
  ${Kit.button({ href: `/app/cold-calls/${row.sheet_id}?calling=1`, label: L(lang, "سجّل النتيجة", "Log result"), variant: "quiet" })}</span>
</section>`;
}

function sheetsPage({ sheets, personal = false, canUpload, canManageList = false, next = null, lang, status = "active", offset = 0 }) {
  return html`${Kit.pageHeading({
    title: L(lang, "قوائم المكالمات", "Cold calls"),
    glyph: "phone",
    actions: html`${canManageList ? Kit.button({ href: "/app/cold-calls/do-not-contact", label: L(lang, "ممنوع الاتصال", "Do not contact"), variant: "quiet", size: "sm" }) : ""}${canUpload ? Kit.button({ href: "/app/cold-calls/import", label: L(lang, "ارفع شيت", "Upload sheet"), size: "sm" }) : ""}`
  })}
${callNextCard(next, lang)}
<ul class="chipbar"><li><a href="/app/cold-calls"${status === "active" ? html` aria-current="page"` : ""}>${L(lang, "الشغالة", "Active")}</a></li><li><a href="/app/cold-calls?status=archived"${status === "archived" ? html` aria-current="page"` : ""}>${L(lang, "المؤرشفة", "Archived")}</a></li></ul>
${sheets.length
  ? html`<div class="stack">${sheets.map((s) => html`<a class="ui-card task" href="/app/cold-calls/${s.id}${personal && s.status === "active" ? "?calling=1" : ""}" data-cc-sheet-item="${s.id}">
    <div class="row between"><strong>${s.title}</strong>${Kit.tag({ text: s.source_label })}</div>
    <p class="muted ui-small">${L(lang, "صفوف متاحة", "Rows")}: ${s.visible_rows} · ${L(lang, "جديد", "Unworked")}: ${s.unworked_count} · ${L(lang, "اتحوّل", "Converted")}: ${s.converted_count}${s.need_unit_count ? ` · ${statusLabel("need_unit", lang)}: ${s.need_unit_count}` : ""}${s.unit_collected_count ? ` · ${statusLabel("unit_collected", lang)}: ${s.unit_collected_count}` : ""}</p>
  </a>`)}</div>${sheets.length >= 30 ? html`<p>${Kit.button({ href: `/app/cold-calls?status=${status}&offset=${offset + 30}`, label: L(lang, "أقدم", "Older"), variant: "quiet" })}</p>` : ""}`
  : emptyState({ lang, text: status === "archived" ? L(lang, "مفيش قوائم مؤرشفة.", "No archived sheets.") : L(lang, "مفيش قوائم مكالمات لسه.", "No cold call sheets yet."), retry: false, action: status !== "archived" && canUpload ? html`${Kit.button({ href: "/app/cold-calls/import", label: L(lang, "ارفع أول شيت", "Upload first sheet") })}` : "" })}`;
}

function importForm({ brokers, lang, csrf, error = null, assets = null }) {
  return html`${Kit.pageHeading({ title: L(lang, "رفع شيت لقائمة مكالمات", "Upload Cold Call sheet"), glyph: "import" })}
${error ? Kit.notice({ tone: "bad", text: error }) : ""}
<form method="post" action="/app/cold-calls/import" enctype="multipart/form-data" class="ui-card stack" data-people-grid data-grid-url="/app/cold-calls/import/grid" data-max-mb="${LIMITS.mb}">
  <input type="hidden" name="_csrf" value="${csrf}">
  <label>${L(lang, "اسم الشيت / الحملة", "Sheet / campaign title")}<input name="title" maxlength="120" required placeholder="${L(lang, "مثال: ميفيدا أكتوبر", "e.g. Mivida October")}"></label>
  <label>${L(lang, "نوع الشيت", "Sheet type")}<select name="sheet_kind">
    <option value="leads">${L(lang, SHEET_KIND_LABELS.leads[0], SHEET_KIND_LABELS.leads[1])}</option>
    <option value="owners">${L(lang, SHEET_KIND_LABELS.owners[0], SHEET_KIND_LABELS.owners[1])}</option>
    <option value="mixed">${L(lang, SHEET_KIND_LABELS.mixed[0], SHEET_KIND_LABELS.mixed[1])}</option>
  </select></label>
  <label>${L(lang, "المصدر على الليدز المحوّلة", "Source label on converted leads")}<input name="source_label" maxlength="60" value="Cold Call"></label>
  <label>${L(lang, "توزيع افتراضي على", "Default assignee")}<select name="default_assignee_id"><option value="">${L(lang, "بدون توزيع (أو حسب عمود الملف)", "Unassigned (or from file column)")}</option>${brokers.map((b) => html`<option value="${b.id}">${b.name}</option>`)}</select></label>
  ${fileDropzone({ name: "file", accept: ".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", label: L(lang, "ملف الأرقام", "Contacts file"), hint: L(lang, "CSV أو XLSX · يتقسم لوحده لو كبير", "CSV or XLSX · auto-splits if large"), lang })}
  <p class="muted ui-small" data-cc-limits>${L(lang, `ملف CSV لحد ${LIMITS.rows.toLocaleString("en")} صف و ${LIMITS.mb} ميجا. ملفات .xlsx الأكبر بتتقسم لوحدها لأجزاء.`, `CSV limit: ${LIMITS.rows.toLocaleString("en")} rows and ${LIMITS.mb} MB. Larger .xlsx files split automatically into parts.`)}</p>
  <label class="check"><input type="checkbox" name="skip_existing_leads" value="1" checked> ${L(lang, "عدّي الأرقام المتسجلة كليدز قبل كده", "Skip numbers already in CRM Leads")}</label>
  <label class="check"><input type="checkbox" name="skip_cross_sheet_dupes" value="1"> ${L(lang, "تخطي الأرقام الموجودة في قوائم مكالمات تانية", "Skip numbers already in other active sheets")}</label>
  <div data-pg-status hidden></div>
  ${Kit.button({ label: L(lang, "مراجعة الشيت", "Review sheet") })}
</form>
${assets ? html`<script src="${assets.url("zipread.js")}" defer></script><script src="${assets.url("xlsxread.js")}" defer></script><script src="${assets.url("peopleImport.js")}" defer></script>` : ""}`;
}

const FIELD_LABELS = {
  phone: ["الموبايل", "Phone"],
  phone2: ["رقم تاني", "Second phone"],
  name: ["الاسم", "Name"],
  area_or_compound: ["المنطقة / الكمبوند", "Area / compound"],
  notes: ["ملاحظات", "Notes"],
  assigned: ["المسؤول", "Assigned to"],
  property_type: ["نوع الوحدة", "Property type"],
  area_value: ["المساحة", "Area"],
  bedrooms: ["الغرف", "Bedrooms"],
  price_value: ["السعر", "Price"]
};

function planPage({ imp, lang, csrf }) {
  const p = imp.payload;
  const c = p.counts || {};
  const colName = (col) => col.h || `${L(lang, "عمود", "Column")} ${col.c}`;
  const fieldName = (k) => (FIELD_LABELS[k] ? L(lang, FIELD_LABELS[k][0], FIELD_LABELS[k][1]) : k);
  const infos = (p.tabs || []).filter((t) => t.rows || (t.cols || []).length);
  const canApply = (c.ready || 0) + (c.existing_lead_flagged || 0) > 0;
  return html`${Kit.pageHeading({ title: `${L(lang, "مراجعة شيت قوائم المكالمات", "Review Cold Call sheet")}: ${p.title}`, glyph: "import" })}
<p class="muted" data-counts>${L(lang, "جاهز", "Ready")}: ${c.ready || 0}${c.existing_owners ? ` · ${L(lang, "مسجل في المُلّاك", "Already in Owners")}: ${c.existing_owners}` : ""} · ${L(lang, "موجود في الـ CRM", "Existing CRM lead")}: ${c.existing_lead || 0} · ${L(lang, "مكرر في شيتات تانية", "In other sheets")}: ${c.cross_sheet_dupes || 0}${c.cross_sheet_skipped ? ` · ${L(lang, "اتخطّت (في شيتات تانية)", "Skipped (in other sheets)")}: ${c.cross_sheet_skipped}` : ""} · ${L(lang, "اتمسح قبل كده (طلب حذف)", "Erased before")}: ${c.erased_before || 0} · ${L(lang, "مكرر في الملف", "Repeated")}: ${c.repeated || 0} · ${L(lang, "رقم غلط", "Invalid")}: ${c.invalid || 0}${c.do_not_contact ? ` · ${L(lang, "ممنوع الاتصال", "Do not contact")}: ${c.do_not_contact}` : ""}${c.no_phone ? ` · ${L(lang, "بدون رقم", "No phone")}: ${c.no_phone}` : ""}${c.with_unit_details ? ` · ${L(lang, "فيها بيانات وحدة", "With unit details")}: ${c.with_unit_details}` : ""}</p>
${c.invalid ? html`<p>${Kit.button({ href: `/app/cold-calls/import/${imp.id}/failed.xlsx`, label: L(lang, "نزّل الصفوف اللي فيها مشكلة (.xlsx)", "Download problem rows (.xlsx)"), icon: "spreadsheet", variant: "quiet", size: "sm", attrs: { download: true } })}</p>` : ""}
${infos.length ? html`<details class="ui-card stack" data-read-card><summary>${icon("search", 15)} ${L(lang, "إزاي قرينا الأعمدة", "How columns were read")}</summary>
  ${infos.map((t) => html`<form method="post" action="/app/cold-calls/import/${imp.id}/mapping" class="stack"><input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="tab" value="${t.name}">
    <h3>${t.name || "—"}</h3>
    ${(t.cols || []).map((col) => html`<label>${colName(col)}<select name="map_${col.c}"><option value=""${col.k ? "" : raw(" selected")}>${L(lang, "— سيبه —", "— leave out —")}</option>${[...ColdCallImport.KEYS, ...ColdCallImport.UNIT_KEYS].map((k) => html`<option value="${k}"${col.k === k ? raw(" selected") : ""}>${fieldName(k)}</option>`)}</select></label>`)}
    ${Kit.button({ label: L(lang, "حدّث القراءة", "Apply column mapping"), variant: "quiet" })}
  </form>`)}
</details>` : ""}
${canApply
  ? (() => {
    const hasAssignees = (p.items || []).some((item) => item.assigned_broker_id);
    return html`<form method="post" action="/app/cold-calls/import/${imp.id}/apply" class="ui-card stack"><input type="hidden" name="_csrf" value="${csrf}">
    ${hasAssignees ? html`${Kit.button({ label: L(lang, "استورد ووزّع", "Import & assign") })}` : ""}
    ${Kit.button({ label: L(lang, "استورد من غير توزيع", "Import unassigned"), name: "unassigned", value: "1", variant: hasAssignees ? "quiet" : "main" })}
  </form>`;
  })()
  : html`<p class="ui-card">${L(lang, "مفيش أرقام جاهزة للحفظ.", "No rows ready to import.")} <a href="/app/cold-calls/import">${L(lang, "رجوع", "Back")}</a></p>`}`;
}

function runOutcomes(run, lang) {
  const extraLabels = {
    lead_created: ["ليد جديد", "Lead created"], lead_linked: ["ليد موجود", "Existing lead linked"],
    owner_created: ["مالك جديد", "Owner added"], owner_linked: ["مالك موجود", "Existing owner linked"],
    unit_created: ["وحدة جديدة", "Unit created"]
  };
  const outcomes = run.outcomes || [];
  const kinds = [...new Set(outcomes.map((row) => row.kind))];
  return kinds.map((kind) => {
    const rows = outcomes.filter((row) => row.kind === kind);
    const total = rows.reduce((sum, row) => sum + row.count, 0);
    const label = extraLabels[kind] ? L(lang, ...extraLabels[kind]) : statusLabel(kind, lang);
    return html`<details><summary>${label} · ${total}</summary><ul>${rows.map((row) => html`<li>${row.caller_name || "—"} · ${row.count}</li>`)}</ul></details>`;
  });
}

function sheetPage({ sheet, solo = false, rows, counts, runs = null, queue = null, next = null, runError, status, offset = 0, more = false, brokers, canRoundRobin, isDataEntry, lang, csrf, assets, requestWarning, undo = null, canUnblock = false, unitPrompt = false }) {
  const tabs = ["all", "unworked", "no_answer", "call_back", "not_interested", "wrong_number", "converted", "existing_lead", "need_unit", "unit_collected", "do_not_contact", "removed"];
  const totalCount = Object.values(counts || {}).reduce((acc, n) => acc + (Number(n) || 0), 0);
  const doneCount = totalCount - (Number(counts?.unworked) || 0);
  const pct = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0;
  const sheetKind = sheet.sheet_kind || "leads";
  const openRun = runs?.find((run) => !run.closed_at);
  if (queue) { rows = queue.row ? [queue.row] : []; more = false; }
  const pageUrl = (nextOffset) => {
    const q = new URLSearchParams();
    if (status && status !== "all") q.set("status", status);
    if (nextOffset > 0) q.set("offset", String(nextOffset));
    const s = q.toString();
    return `/app/cold-calls/${sheet.id}${s ? `?${s}` : ""}`;
  };
  return html`<div class="stack" data-cc-sheet="${sheet.id}">
  ${Kit.pageHeading({
    title: sheet.title,
    description: `${sheet.source_label} · ${totalCount} ${L(lang, "رقم", "numbers")}`,
    actions: html`${sheet.status === "active" || queue ? Kit.button({ href: `/app/cold-calls/${sheet.id}${queue ? "" : "?calling=1"}`, variant: queue ? "quiet" : "main", size: "sm", label: queue ? L(lang, "كل الأرقام", "All rows") : L(lang, "مكالماتي", "My calls") + " (" + (next?.due ?? 0) + ")" }) : ""}${Kit.button({ href: "/app/cold-calls", label: L(lang, "كل الشيتات", "All sheets"), variant: "quiet", size: "sm" })}`
  })}
  ${!queue && totalCount > 0 ? html`<div class="ui-card stack"><div class="row between ui-small"><span>${L(lang, "التقدم", "Progress")}</span><strong>${doneCount} / ${totalCount} (${pct}%)</strong></div><progress value="${doneCount}" max="${totalCount}"></progress></div>` : ""}
  ${!queue && (runs || sheet.canManage) ? html`<details class="ui-card"><summary>${L(lang, "خيارات الشيت", "Sheet options")}</summary><div class="stack">` : ""}
  ${runs ? html`<p class="row">${Kit.button({ href: `/app/cold-calls/${sheet.id}/results`, label: L(lang, "النتايج", "Results"), variant: "quiet", size: "sm" })} ${Kit.button({ href: `/app/cold-calls/${sheet.id}/review`, label: L(lang, "مراجعة الأرقام", "Review numbers"), variant: "quiet", size: "sm" })}</p>` : ""}
  ${runs ? html`<section class="ui-card stack">
    <h2>${L(lang, "الحملات", "Campaigns")}</h2>
    ${runError ? html`<p role="alert">${require("../../lib/errorText").ofOrGeneric(runError, lang)}</p>` : ""}
    ${openRun ? html`<form class="row between" method="post" action="/app/cold-calls/${sheet.id}/runs/${openRun.id}/close">
      <input type="hidden" name="_csrf" value="${csrf}">
      <strong>${openRun.campaign_name}</strong>
      ${Kit.button({ label: L(lang, "اقفل الحملة", "Close run"), variant: "quiet" })}
    </form>` : sheet.status === "active" ? html`<form class="row wrap" method="post" action="/app/cold-calls/${sheet.id}/runs">
      <input type="hidden" name="_csrf" value="${csrf}">
      <label>${L(lang, "اسم الحملة", "Campaign name")}<input name="campaignName" list="cc-campaign-names" maxlength="120" required></label>
      <datalist id="cc-campaign-names">${[...new Set(runs.map((run) => run.campaign_name))].map((name) => html`<option value="${name}"></option>`)}</datalist>
      ${Kit.button({ label: L(lang, "ابدأ حملة", "Start campaign") })}
    </form>` : ""}
    ${openRun ? runOutcomes(openRun, lang) : ""}
    ${runs.some((run) => run.closed_at) ? html`<details><summary>${L(lang, "الحملات السابقة", "Past runs")}</summary>
      <ul>${runs.filter((run) => run.closed_at).map((run) => html`<li>${run.campaign_name} · ${new Intl.DateTimeFormat(lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB", { timeZone: "Africa/Cairo", dateStyle: "medium" }).format(new Date(run.started_at))}${runOutcomes(run, lang)}</li>`)}</ul>
    </details>` : ""}
  </section>` : ""}
  ${undo ? html`<form class="ui-card row between" method="post" action="/app/cold-calls/rows/${undo.rowId}/undo" data-cc-undo>
    <input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="version" value="${undo.version}">${queue ? html`<input type="hidden" name="calling" value="1">` : ""}
    <span>${undo.dnc ? L(lang, "اتسجل: ممنوع الاتصال على الرقم ده في كل الشيتات.", "Marked Do not contact on every sheet.") : undo.status === "no_answer" ? L(lang, "اتسجل: ماردّش.", "Marked as No answer.") : L(lang, "اتسجل الرقم غلط.", "Marked as wrong number.")}${undo.callbackCancelled ? ` ${L(lang, "اتلغى ميعاد معاودة الاتصال.", "The callback was cancelled.")}` : ""}${undo.otherSheets ? ` ${L(lang, `واتعلّم غلط كمان في ${undo.otherSheets} شيت تاني، والمديرين اتبلغوا.`, `Also marked wrong on ${undo.otherSheets} other sheet(s); managers were told.`)}` : ""}</span>
    ${Kit.button({ label: L(lang, "تراجع", "Undo"), variant: "quiet", size: "sm" })}
  </form>` : ""}
  ${!queue && sheet.canManage ? html`<form method="post" action="/app/cold-calls/${sheet.id}/archive" class="row"><input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="version" value="${sheet.version}"><input type="hidden" name="archived" value="${sheet.status === "archived" ? "0" : "1"}">${Kit.button({ label: sheet.status === "archived" ? L(lang, "رجّع الشيت", "Restore sheet") : L(lang, "أرشف الشيت", "Archive sheet"), confirm: L(lang, "متأكد إنك عايز تغيّر حالة الشيت؟", "Confirm the sheet status change."), variant: "quiet", size: "sm" })}</form>` : ""}
  ${!queue && !solo && sheet.canManage ? html`<form method="post" action="/app/cold-calls/${sheet.id}/assign" class="ui-card row" data-cc-ajax>
    <input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="version" value="${sheet.version}">
    <label class="grow">${L(lang, "توزيع الشيت على", "Assign sheet to")}<select name="assignee_id" required><option value="">${L(lang, "اختار بروكر", "Choose a broker")}</option>${brokers.map((b) => html`<option value="${b.id}">${b.name}</option>`)}</select></label>
    ${Kit.button({ label: L(lang, "وزّع", "Assign"), variant: "quiet" })}
  </form>` : ""}
  ${!queue && (runs || sheet.canManage) ? raw("</div></details>") : ""}
  ${queue ? "" : callNextCard(next, lang)}
  <label class="check ui-small"><input type="checkbox" data-cc-include-notes checked> ${L(lang, "ضيف ملخص الوحدة تلقائي لما تعمل وحدة", "Include property summary when creating a unit")}</label>
  ${queue?.assigned ? html`<div class="ui-card ui-small" data-cc-queue>${queue.worked} / ${queue.assigned} ${L(lang, "أرقام اتصلنا بيها", "numbers called")} · ${queue.due} ${L(lang, "معادها دلوقتي", "due now")} · ${L(lang, "متجدولة", "Scheduled")}: ${queue.scheduled ?? 0} · ${L(lang, "جرّب بكرة", "Retry tomorrow")}: ${queue.retryTomorrow ?? 0}</div>` : ""}
  <p class="ui-card ui-notice warn" data-cc-notice${requestWarning ? "" : raw(" hidden")} role="status">${requestWarning ? L(lang, "الليد اتحفظ، لكن الطلب متحفظش.", "Lead saved, but the client request could not be saved.") : ""}</p>
  ${!queue ? html`<ul class="chipbar">${tabs.map((t) => html`<li><a href="/app/cold-calls/${sheet.id}${t === "all" ? "" : `?status=${t}`}"${(status || "all") === t ? html` aria-current="page"` : ""}>${t === "all" ? L(lang, "الكل", "All") : statusLabel(t, lang)} (${t === "all" ? totalCount : counts?.[t] ?? 0})</a></li>`)}</ul>` : ""}
  ${rows.length
    ? html`<div class="stack">${rows.map((r) => {
      const statusLocked = ["converted", "existing_lead", "need_unit", "unit_collected"].includes(r.status);
      const dial = r.status === "do_not_contact" ? null : r.call_phone;
      const whatsapp = r.canWork && !statusLocked && dial && Phone.waMeUrl(dial);
      const blocked = r.status === "do_not_contact";
      const canConvertLead = r.canWork && !blocked && !r.converted_lead_id && r.status !== "existing_lead";
      const canConvertOwner = r.canWork && !blocked && !r.converted_owner_id;
      const canCreateUnit = r.canWork && r.status !== "unit_collected";
      return html`<article class="ui-card stack cc-row" data-cc-row="${r.id}">
      <div class="row between wrap">
        <div class="stack cc-row-title"><strong>${r.name || L(lang, "بدون اسم", "No name")}</strong><span>${phoneLtr(Phone.displayPhone(dial || r.phone_e164))}${r.area_or_compound ? html` <span class="muted ui-small">· ${r.area_or_compound}</span>` : ""}</span></div>
        ${Kit.tag({ text: statusLabel(r.status, lang), data: { "cc-status": true } })}
      </div>
      <div class="ui-small">${assignee(r, lang)}</div>
      ${r.ownerMatch?.exists ? html`<p class="muted ui-small" data-cc-owner-match>${r.ownerMatch.isVip ? html`${icon("star", 14)} ${L(lang, "مالك VIP", "VIP Owner")}` : html`${icon("home", 14)} ${L(lang, "مسجل في المُلّاك", "Already in Owners")}${r.ownerMatch.name ? `: ${r.ownerMatch.name}` : r.ownerMatch.code ? ` (${r.ownerMatch.code})` : ""}`}</p>` : ""}
      ${r.crossSheet ? html`<p class="muted ui-small" data-cc-cross>${icon("bell", 14)} ${L(lang, `موجود في ${r.crossSheet.count} شيت تاني · آخر حالة: ${statusLabel(r.crossSheet.lastStatus, lang)}`, `In ${r.crossSheet.count} other sheet(s) · Last: ${statusLabel(r.crossSheet.lastStatus, lang)}`)}${r.crossSheet.sheets ? ` (${r.crossSheet.sheets.join("، ")})` : ""}</p>` : ""}
      ${unitPrompt && queue ? html`<div class="ui-card ui-notice row between" data-cc-has-unit role="status">
        <span>${icon("home", 15)} ${L(lang, "المالك اتسجل. عنده وحدة؟", "Owner saved. Does this owner have a unit?")}</span>
        <span class="row">${Kit.button({ href: `/app/units/new?ccRow=${r.id}&ccNotes=1`, label: L(lang, "اعمل الوحدة دلوقتي", "Create unit now"), size: "sm" })}
        ${Kit.button({ href: `/app/cold-calls/${sheet.id}?calling=1`, label: L(lang, "بعدين", "Save for later"), variant: "quiet", size: "sm" })}</span>
      </div>` : ""}
      ${r.unit_fields ? html`<p class="muted ui-small" data-cc-unit>${icon("home", 14)} ${L(lang, "من الشيت", "From the sheet")}: ${ColdCallImport.propertySummary(r.unit_fields, null, lang)}</p>` : ""}
      ${r.status === "call_back" && r.callback_at ? html`<p class="ui-small" data-cc-callback>${icon("calendar", 14)} ${statusLabel("call_back", lang)}: <b>${require("./leads").when(r.callback_at, lang)}</b></p>` : ""}
      ${r.notes ? html`<p class="muted ui-small">${icon("clipboard", 14)} ${r.notes}</p>` : ""}
      ${r.converted_lead_ref ? html`<p class="ui-small"><a href="/app/leads/${r.converted_lead_ref}">${icon("check", 14)} ${r.converted_lead_ref}</a></p>` : ""}
      <div class="row wrap">
        ${dial ? Kit.button({ href: Phone.telUrl(dial), label: L(lang, "اتصال", "Call"), icon: "phone", size: "sm", attrs: { title: L(lang, "اتصال", "Call") }, data: { "cc-call": true } }) : ""}
        ${whatsapp ? Kit.button({ href: whatsapp, variant: "quiet", size: "sm", label: L(lang, "واتساب", "WhatsApp"), attrs: { rel: "noopener noreferrer", target: "_blank" } }) : ""}
        ${r.canWork && !statusLocked && dial ? html`
          ${queue ? raw(`<details class="ui-card" data-cc-log><summary><strong>${L(lang, "سجّل نتيجة المكالمة", "Log outcome")}</strong></summary>`) : ""}
          <form method="post" action="/app/cold-calls/rows/${r.id}/status" class="row" data-cc-ajax>
            <input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="version" value="${r.version}">
            ${Kit.button({ label: statusLabel("no_answer", lang), name: "status", value: "no_answer", variant: "quiet", size: "sm", attrs: { title: statusLabel("no_answer", lang) } })}
            ${Kit.button({ label: statusLabel("not_interested", lang), name: "status", value: "not_interested", variant: "quiet", size: "sm", attrs: { title: statusLabel("not_interested", lang) } })}
            <input type="hidden" name="phoneSlot" value="${r.call_slot || 1}">
            ${Kit.button({ label: statusLabel("wrong_number", lang), name: "status", value: "wrong_number", variant: "quiet", size: "sm", attrs: { title: statusLabel("wrong_number", lang) } })}
            ${Kit.button({ label: statusLabel("do_not_contact", lang), name: "status", value: "do_not_contact", confirm: L(lang, "الرقم ده هيتمنع الاتصال بيه في كل الشيتات. متأكد؟", "This number will be blocked on every sheet. Are you sure?"), danger: true, size: "sm", attrs: { title: statusLabel("do_not_contact", lang) } })}
          </form>${queue ? raw("</details>") : ""}` : ""}
        ${blocked && canUnblock ? html`
          <form method="post" action="/app/cold-calls/rows/${r.id}/unblock" class="row" data-cc-ajax>
            <input type="hidden" name="_csrf" value="${csrf}">
            ${Kit.button({ label: L(lang, "شيل المنع", "Lift block"), confirm: L(lang, "هترجع الأرقام دي للاتصال في كل الشيتات. متأكد؟", "These numbers go back to calling on every sheet. Are you sure?"), variant: "quiet", size: "sm" })}
          </form>` : ""}
        ${canConvertOwner ? html`
          <form method="post" action="/app/cold-calls/rows/${r.id}/convert-owner" class="row" data-cc-ajax>
            <input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="version" value="${r.version}">
            ${queue ? html`${Kit.button({ label: L(lang, "ضيف كمالك واللي بعده", "Add owner · Save and next"), name: "after", value: "next", variant: sheetKind === "owners" ? "main" : "quiet", size: "sm", icon: "home" })}
            ${Kit.button({ label: L(lang, "ضيف كمالك وخليك هنا", "Add owner · Save and stay"), name: "after", value: "stay", variant: "quiet", size: "sm" })}`
            : Kit.button({ label: L(lang, "ضيف كمالك", "Add as owner"), variant: sheetKind === "owners" ? "main" : "quiet", size: "sm", icon: "home" })}
          </form>` : ""}
        ${canConvertLead ? html`
          <details class="fgroup cc-lead-panel"><summary class="cc-lead-toggle">${icon("plus", 14)} ${L(lang, "ضيف كليد", "Add as lead")}</summary>
          <form method="post" action="/app/cold-calls/rows/${r.id}/convert" class="stack" data-cc-ajax data-request-form>
            <input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="version" value="${r.version}">
            <label>${L(lang, "الاسم", "Name")}<input name="name" maxlength="60" value="${r.name || ""}"></label>
            <label>${L(lang, "نوع الليد", "Lead type")}<select name="kind"><option value="buyer">${L(lang, "مشتري", "Buyer")}</option><option value="tenant">${L(lang, "مستأجر", "Tenant")}</option></select></label>
            <label>${L(lang, "ملاحظات (داخلية)", "Notes (internal)")}<textarea name="notes" maxlength="1000">${r.notes || ""}</textarea></label>
            ${requestFields(lang)}
            ${!isDataEntry && canRoundRobin ? html`<label class="ui-small"><input type="checkbox" name="route" value="round_robin"> ${L(lang, "بالدور", "Round-robin")}</label>` : ""}
            ${queue ? html`<div class="row">${Kit.button({ label: L(lang, "احفظ واللي بعده", "Save and next"), name: "after", value: "next", size: "sm" })}
            ${Kit.button({ label: L(lang, "احفظ وخليك هنا", "Save and stay"), name: "after", value: "stay", variant: "quiet", size: "sm" })}</div>`
            : html`${Kit.button({ label: L(lang, "ضيف كليد", "Add as lead"), size: "sm" })}`}
          </form></details>` : ""}
        ${canCreateUnit ? Kit.button({ href: `/app/units/new?ccRow=${r.id}&ccNotes=1`, label: L(lang, "اعمل وحدة", "Create unit"), icon: "building", variant: "quiet", size: "sm", attrs: { target: "_blank", rel: "noopener" }, data: { "cc-create-unit": true, "row-id": r.id } }) : ""}
      </div>
      ${r.canWork && !statusLocked ? html`<details class="ui-small"><summary>${icon("calendar", 14)} ${statusLabel("call_back", lang)}</summary>
        <form method="post" action="/app/cold-calls/rows/${r.id}/status" class="row" data-cc-ajax>
          <input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="version" value="${r.version}"><input type="hidden" name="status" value="call_back">
          <input type="datetime-local" name="callback_at" required aria-label="${L(lang, "ميعاد المعاودة", "Callback time")}">
          <input name="notes" maxlength="1000" value="${r.notes || ""}" placeholder="${L(lang, "ملاحظة (اختياري)", "Notes (optional)")}">
          ${Kit.button({ label: L(lang, "احفظ الميعاد", "Save callback"), variant: "quiet", size: "sm" })}
        </form>
      </details>` : ""}
      ${r.canWork ? html`<details class="cc-row-options"><summary>${L(lang, "خيارات الرقم", "Number options")}</summary><div class="stack">` : ""}
      ${r.canWork && dial ? html`<details class="ui-small"><summary>${L(lang, "طلب شيل الرقم", "Request removal")}</summary>
        <form method="post" action="/app/cold-calls/rows/${r.id}/removal" class="row" data-cc-ajax>
          <input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="phoneSlot" value="${r.call_slot || 1}">
          <input type="hidden" name="version" value="${r.version}">
          <input name="reason" maxlength="200" placeholder="${L(lang, "السبب (اختياري)", "Reason (optional)")}">
          ${Kit.button({ label: L(lang, "ابعت للمراجعة", "Send for review"), variant: "quiet", size: "sm" })}
        </form>
      </details>` : ""}
      ${r.canWork ? html`<details class="ui-small"><summary>${icon("edit", 14)} ${L(lang, "ملاحظة سريعة", "Quick note")}</summary>
        <form method="post" action="/app/cold-calls/rows/${r.id}/notes" class="row" data-cc-ajax>
          <input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="version" value="${r.version}">
          <input name="notes" maxlength="1000" value="${r.notes || ""}" placeholder="${L(lang, "اكتب ملاحظة...", "Write a note...")}">
          ${Kit.button({ label: L(lang, "حفظ", "Save"), variant: "quiet", size: "sm" })}
        </form>
      </details>` : ""}
      ${!solo && r.canAssign && !statusLocked && brokers.length ? html`<form method="post" action="/app/cold-calls/rows/${r.id}/assign" class="row" data-cc-ajax>
        <input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="version" value="${r.version}">
        <select name="assignee_id" aria-label="${L(lang, "تحويل لـ", "Assign to")}"><option value="">${L(lang, "بدون", "Unassigned")}</option>${brokers.map((b) => html`<option value="${b.id}"${r.assigned_broker_id === b.id ? raw(" selected") : ""}>${b.name}</option>`)}</select>
        ${Kit.button({ label: L(lang, "سلّم", "Assign"), variant: "quiet", size: "sm" })}
      </form>` : ""}
      ${r.canWork ? raw("</div></details>") : ""}
    </article>`;
    })}</div>
    ${offset > 0 || more ? html`<p class="row between">${offset > 0 ? html`${Kit.button({ href: `${pageUrl(Math.max(0, offset - 50))}`, label: L(lang, "السابق", "Previous"), variant: "quiet" })}` : html`<span></span>`}${more ? html`${Kit.button({ href: `${pageUrl(offset + 50)}`, label: L(lang, "التالي", "Next"), variant: "quiet" })}` : ""}</p>` : ""}`
    : queue ? html`<section class="ui-card stack" data-cc-empty>
      <strong>${queue.assigned === 0 ? L(lang, "مفيش أرقام متوزعة عليك في الشيت ده", "No numbers assigned to you in this sheet") : queue.scheduled || queue.retryTomorrow ? L(lang, "مفيش مكالمات عليك دلوقتي", "No calls due now") : L(lang, "خلّصت كل اللي عليك دلوقتي", "You’re caught up on due calls")}</strong>
      <p class="muted">${queue.assigned === 0 ? L(lang, "مكالماتي بتعرض الأرقام اللي عليك بس. اختار «كل الأرقام» عشان ترجع للشيت.", "Calling mode only shows numbers assigned to you. Choose All rows to return to the sheet.") : queue.scheduled || queue.retryTomorrow ? L(lang, "فيه مكالمات مجدولة أو محاولة تانية بكرة.", "Some calls are scheduled or can be retried tomorrow.") : L(lang, "تقدر تشوف كل الأرقام أو تستنى مواعيد المعاودة.", "Browse all rows or wait for scheduled callbacks.")}</p>
      ${Kit.button({ href: `/app/cold-calls/${sheet.id}`, variant: "quiet", label: L(lang, "كل الأرقام", "All rows") })}
    </section>` : html`<p class="ui-card muted">${L(lang, "مفيش أرقام في الفلتر ده. جرّب حالة تانية.", "No numbers in this filter. Try another status.")}</p>`}
</div>
${assets ? html`<script src="${assets.url("coldcalls.js")}" defer></script>` : ""}`;
}

const OUTCOME_LABELS = {
  no_answer: ["مردش", "No answer"], call_back: ["معاودة اتصال", "Call back"], not_interested: ["مش مهتم", "Not interested"],
  wrong_number: ["رقم غلط", "Wrong number"], do_not_contact: ["ممنوع الاتصال", "Do not contact"],
  lead_created: ["ليد جديد", "New lead"], lead_linked: ["ليد موجود", "Existing lead"],
  owner_created: ["مالك جديد", "New owner"], owner_linked: ["مالك موجود", "Existing owner"], unit_created: ["وحدة اتعملت", "Unit created"]
};
// What each total counts, so repeat attempts and dual conversions read right.
const OUTCOME_UNIT = { lead_created: ["سجل", "records"], lead_linked: ["سجل", "records"], owner_created: ["سجل", "records"], owner_linked: ["سجل", "records"], unit_created: ["سجل", "records"] };

/** Results for a sheet or one run: totals, outcome bar with drill-down, callers, trend, run comparison. */
function resultsPage({ out, compare, drill, runId, from, to, lang }) {
  const base = `/app/cold-calls/${out.sheet.id}/results`;
  const q = (extra) => {
    const p = new URLSearchParams();
    if (runId) p.set("run", runId);
    if (from) p.set("from", from);
    if (to) p.set("to", to);
    for (const [k, v] of Object.entries(extra || {})) if (v) p.set(k, v);
    const s = p.toString();
    return `${base}${s ? `?${s}` : ""}`;
  };
  const when = (d) => (d ? new Intl.DateTimeFormat(lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB", { timeZone: "Africa/Cairo", dateStyle: "medium" }).format(new Date(d)) : "—");
  const rate = (v) => (v == null ? "—" : `${v}%`);
  const metric = (label, value, note = "") => isBlankFigure(value) && !note ? "" : html`<div class="ui-card stack"><span class="muted ui-small">${label}</span><strong>${value}</strong>${note ? html`<span class="muted ui-small">${note}</span>` : ""}</div>`;
  const kinds = Object.keys(OUTCOME_LABELS).filter((k) => out.outcomes[k]);
  const total = kinds.reduce((n, k) => n + out.outcomes[k], 0);
  const maxDay = Math.max(1, ...out.trend.map((d) => d.attempts));
  return html`${Kit.pageHeading({ title: html`${L(lang, "النتايج", "Results")}${out.run ? html` · ${out.run.campaign_name}` : ""}`, glyph: "chart", back: { href: `/app/cold-calls/${out.sheet.id}`, label: out.sheet.title } })}
<form method="get" class="row wrap" data-cc-results-filter>
  <label>${L(lang, "الحملة", "Campaign")} <select name="run" data-autosubmit><option value="">${L(lang, "كل الحملات", "All campaigns")}</option>${out.runs.map((r) => html`<option value="${r.id}"${r.id === runId ? raw(" selected") : ""}>${r.campaign_name} · ${when(r.started_at)}</option>`)}</select></label>
  <label>${L(lang, "من", "From")} <input type="date" name="from" value="${from || ""}"></label>
  <label>${L(lang, "لحد", "To")} <input type="date" name="to" value="${to || ""}"></label>
  ${Kit.button({ label: L(lang, "عرض", "Show"), variant: "quiet", size: "sm" })}
</form>
${out.run?.closed_at ? html`<p class="muted ui-small">${L(lang, `الحملة اتقفلت ${when(out.run.closed_at)}.`, `Run closed ${when(out.run.closed_at)}.`)}${out.atClose ? ` ${L(lang, `وقت القفل: ${out.atClose.attempted} اتصلنا بيهم · ${out.atClose.reached} ردوا.`, `At close: ${out.atClose.attempted} attempted · ${out.atClose.reached} reached.`)}` : ""}${out.late?.attempts || out.late?.newLeads || out.late?.unitsCreated ? ` ${L(lang, `بعد القفل: ${out.late.attempts} مكالمة · ${out.late.newLeads} ليد · ${out.late.unitsCreated} وحدة.`, `Late: ${out.late.attempts} calls · ${out.late.newLeads} leads · ${out.late.unitsCreated} units.`)}` : ""}</p>` : ""}
<div class="grid" data-cc-results>
  ${metric(L(lang, "اتصلنا بيهم", "Contacts attempted"), `${out.attempted}${out.eligible != null ? ` / ${out.eligible}` : ""}`, out.coverage == null ? "" : `${out.coverage}% ${L(lang, "تغطية", "coverage")}`)}
  ${metric(L(lang, "مكالمات", "Attempts"), out.attempts, L(lang, "كل محاولة", "every logged attempt"))}
  ${metric(L(lang, "ردوا", "Reached"), out.reached, `${rate(out.reachRate)} ${L(lang, "من اللي اتصلنا بيهم", "of attempted")}`)}
  ${metric(L(lang, "ليدز جديدة", "New leads"), out.newLeads, out.existingLeads ? `+${out.existingLeads} ${L(lang, "موجودين", "existing")}` : "")}
  ${metric(L(lang, "مُلّاك جدد", "Owners added"), out.ownersAdded, out.existingOwners ? `+${out.existingOwners} ${L(lang, "موجودين", "existing")}` : "")}
  ${metric(L(lang, "وحدات", "Units created"), out.unitsCreated, out.pendingUnits ? `${out.pendingUnits} ${L(lang, "مستنية", "pending")}` : "")}
  ${metric(L(lang, "معاودة اتصال", "Callbacks"), out.activeCallbacks, out.overdueCallbacks ? `${out.overdueCallbacks} ${L(lang, "متأخرة", "overdue")}` : "")}
  ${metric(L(lang, "من غير توزيع", "Unassigned rows"), out.unassigned)}
  ${metric(L(lang, "آخر مكالمة", "Last call"), when(out.lastCall))}
</div>
${out.downstream?.leads ? html`<section class="ui-card stack" data-cc-downstream><h2>${L(lang, "بعد المكالمة", "After the call")}</h2>
  <p class="ui-small">${L(lang, `${out.downstream.leads} ليد · ${out.downstream.leadsWithViewing} عندهم معاينة (${out.downstream.viewings} معاينة) · ${out.downstream.deals} صفقة · عمولة الشركة ${out.downstream.commission.toLocaleString("en")} جنيه`, `${out.downstream.leads} leads · ${out.downstream.leadsWithViewing} with a viewing (${out.downstream.viewings} viewings) · ${out.downstream.deals} deals signed · agency commission ${out.downstream.commission.toLocaleString("en")} EGP`)}</p>
  <p class="muted ui-small">${L(lang, "الصفقة بتتحسب مرة واحدة حتى لو فيه أكتر من معاينة.", "Each deal counts once, however many showings it had.")}</p>
</section>` : ""}
${total ? html`<section class="ui-card stack"><h2>${L(lang, "النتايج", "Outcomes")}</h2>
  ${(() => { let x = 0; return html`<svg class="cc-split" viewBox="0 0 100 4" preserveAspectRatio="none" role="img" aria-label="${L(lang, "توزيع النتايج", "Outcome split")}">${kinds.map((k, i) => { const w = (out.outcomes[k] / total) * 100; const r = html`<rect class="cc-split-part" data-i="${i % 6}" x="${x}" y="0" width="${w}" height="4"><title>${L(lang, ...OUTCOME_LABELS[k])}: ${out.outcomes[k]}</title></rect>`; x += w; return r; })}</svg>`; })()}
  <ul class="stack">${kinds.map((k) => html`<li><a href="${q({ kind: k })}" data-cc-outcome="${k}">${L(lang, ...OUTCOME_LABELS[k])}: <b>${out.outcomes[k]}</b> <span class="muted ui-small">(${Math.round((out.outcomes[k] / total) * 100)}% · ${L(lang, ...(OUTCOME_UNIT[k] || ["مكالمة", "calls"]))})</span></a></li>`)}</ul>
</section>` : html`<p class="muted">${L(lang, "لسه مفيش مكالمات.", "No calls yet.")}</p>`}
${drill ? html`<section class="ui-card stack" data-cc-drill="${drill.kind}"><div class="row between"><h2>${L(lang, ...OUTCOME_LABELS[drill.kind])}</h2><a href="${q({})}">✕</a></div>
  <p class="muted ui-small">${drill.callers.map((c) => `${c.name}: ${c.count}`).join(" · ")}</p>
  ${drill.more ? html`<p class="muted ui-small">${L(lang, `أول ${drill.rows.length} من ${drill.total}`, `First ${drill.rows.length} of ${drill.total}`)}</p>` : ""}
  <ul class="stack">${drill.rows.map((r) => html`<li class="row between"><span>${r.name || L(lang, "بدون اسم", "No name")}${r.phone_e164 ? html` · ${phoneLtr(Phone.displayPhone(r.phone_e164))}` : ""}</span><span class="muted ui-small">${r.logged_by || "—"} · ${when(r.occurred_at)}${r.assignee_name && r.assignee_name !== r.logged_by ? ` · ${L(lang, "متسلم لـ", "now with")} ${r.assignee_name}` : ""}</span></li>`)}</ul>
</section>` : ""}
${out.callers.length ? html`<section class="ui-card stack"><h2>${L(lang, "مين اتصل", "Who called")}</h2>
  <table><thead><tr><th>${L(lang, "الاسم", "Name")}</th><th>${L(lang, "مكالمات", "Attempts")}</th><th>${L(lang, "ردوا", "Reached")}</th><th>${L(lang, "ليدز", "Leads")}</th><th>${L(lang, "مُلّاك", "Owners")}</th><th>${L(lang, "وحدات", "Units")}</th></tr></thead>
  <tbody>${out.callers.map((c) => html`<tr><td>${c.name || "—"}</td><td>${c.attempts}</td><td>${c.reached}</td><td>${c.leads}</td><td>${c.owners}</td><td>${c.units}</td></tr>`)}</tbody></table>
</section>` : ""}
${out.trend.length ? html`<section class="ui-card stack"><h2>${L(lang, "المكالمات كل يوم", "Calls per day")}</h2>
  <ul class="stack">${out.trend.map((d) => html`<li class="row"><span class="ui-small cc-day">${d.day}</span><progress class="cc-bar" max="100" value="${Math.round((d.attempts / maxDay) * 100)}" aria-label="${d.attempts}">${d.attempts}</progress><span class="ui-small">${d.attempts}</span></li>`)}</ul>
</section>` : ""}
${compare && compare.runs.length > 1 ? html`<section class="ui-card stack"><h2>${L(lang, `مقارنة الحملات (أول ${compare.days} يوم من كل حملة)`, `Runs compared (first ${compare.days} day(s) of each)`)}</h2>
  <table><thead><tr><th>${L(lang, "الحملة", "Run")}</th><th>${L(lang, "اتصلنا بيهم", "Attempted")}</th><th>${L(lang, "ردوا", "Reached")}</th><th>${L(lang, "تغطية", "Coverage")}</th><th>${L(lang, "ليدز", "Leads")}</th><th>${L(lang, "مُلّاك", "Owners")}</th><th>${L(lang, "وحدات", "Units")}</th></tr></thead>
  <tbody>${compare.runs.map((r) => html`<tr><td><a href="${base}?run=${r.id}">${r.campaign_name} · ${when(r.started_at)}</a></td><td>${r.attempted}${r.eligible != null ? ` / ${r.eligible}` : ""}</td><td>${r.reached} (${rate(r.reachRate)})</td><td>${rate(r.coverage)}</td><td>${r.newLeads}</td><td>${r.ownersAdded}</td><td>${r.unitsCreated}</td></tr>`)}</tbody></table>
</section>` : ""}`;
}

/** Owner/manager list of blocked numbers, each with Lift block. */
function doNotContactPage({ numbers, more, q, offset, error = "", saved = false, lang, csrf }) {
  const when = (d) => new Intl.DateTimeFormat(lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB", { timeZone: "Africa/Cairo", dateStyle: "medium" }).format(new Date(d));
  return html`${Kit.pageHeading({ title: L(lang, "ممنوع الاتصال", "Do not contact"), glyph: "stop", back: { href: "/app/cold-calls", label: L(lang, "قوائم المكالمات", "Cold calls") } })}
${saved ? Kit.notice({ tone: "ok", text: L(lang, "الرقم اتضاف لقائمة ممنوع الاتصال.", "Number added to Do not contact.") }) : ""}
${error === "invalid_phone" ? Kit.notice({ tone: "bad", text: L(lang, "اكتب رقم موبايل صحيح.", "Enter a valid phone number.") }) : ""}
<form method="post" action="/app/cold-calls/do-not-contact/add" class="ui-card row wrap" data-cc-dnc-add>
  <input type="hidden" name="_csrf" value="${csrf}">
  <label class="grow">${L(lang, "إضافة رقم يدوياً", "Add a number manually")}<input name="phone" inputmode="tel" dir="ltr" required maxlength="24" placeholder="01012345678"></label>
  ${Kit.button({ type: "submit", label: L(lang, "إضافة للمنع", "Add to block list"), icon: "stop", size: "sm" })}
</form>
<form method="get" class="row"><input name="q" value="${q}" inputmode="tel" dir="ltr" placeholder="${L(lang, "دور برقم", "Search a number")}" aria-label="${L(lang, "دور برقم", "Search a number")}">${Kit.button({ label: L(lang, "دور", "Search"), variant: "quiet", size: "sm" })}</form>
${numbers.length ? html`<ul class="stack">${numbers.map((n) => html`<li class="ui-card row between" data-cc-dnc>
  <span>${phoneLtr(Phone.displayPhone(n.phone_e164))} <span class="muted ui-small">· <bdi>${n.created_by_name || "—"}</bdi> · <bdi>${when(n.created_at)}</bdi></span></span>
  <form method="post" action="/app/cold-calls/do-not-contact/remove"><input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="phone" value="${n.phone_e164}">
    ${Kit.button({ label: L(lang, "شيل المنع", "Lift block"), confirm: L(lang, "الرقم ده هيرجع للاتصال في كل الشيتات. متأكد؟", "This number goes back to calling on every sheet. Are you sure?"), variant: "quiet", size: "sm" })}</form>
</li>`)}</ul>` : html`<p class="muted">${L(lang, "مفيش أرقام ممنوعة. أي رقم تعلّمه «ممنوع الاتصال» وإنت بتكلّم، أو حد يطلب ما نتصلش بيه، بيتضاف هنا وبيتخطّاه الاستيراد بعد كده.", "No blocked numbers. A number you mark \"do not contact\" during calls, or that asks not to be called, is added here and later imports skip it.")}</p>`}
${more ? html`<p>${Kit.button({ href: `/app/cold-calls/do-not-contact?offset=${offset + 100}${q ? `&q=${encodeURIComponent(q)}` : ""}`, label: L(lang, "اللي بعده", "More"), variant: "quiet", size: "sm" })}</p>` : ""}`;
}

/** Owner/manager Review: pending removal requests first, then history. */
function reviewPage({ sheet, requests, runs, runId, lang, csrf }) {
  const when = (d) => new Intl.DateTimeFormat(lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB", { timeZone: "Africa/Cairo", dateStyle: "medium", timeStyle: "short" }).format(new Date(d));
  const STATE = { pending: ["مستني", "Pending"], approved: ["اتشال", "Removed"], rejected: ["اترفض", "Rejected"] };
  return html`${Kit.pageHeading({ title: L(lang, "مراجعة الأرقام", "Review numbers"), back: { href: `/app/cold-calls/${sheet.id}`, label: sheet.title } })}
${runs.length ? html`<form method="get" class="row"><label>${L(lang, "الحملة", "Campaign")} <select name="run" data-autosubmit><option value="">${L(lang, "كل الحملات", "All campaigns")}</option>${runs.map((run) => html`<option value="${run.id}"${run.id === runId ? raw(" selected") : ""}>${run.campaign_name}</option>`)}</select></label><noscript>${Kit.button({ label: L(lang, "عرض", "Show"), variant: "quiet", size: "sm" })}</noscript></form>` : ""}
${requests.length ? html`<div class="stack">${requests.map((q) => html`<article class="ui-card stack" data-cc-removal="${q.id}">
  <div class="row between"><strong>${q.name || L(lang, "بدون اسم", "No name")}${q.phone ? html` · ${phoneLtr(Phone.displayPhone(q.phone))}` : ""}</strong>${Kit.tag({ text: L(lang, ...STATE[q.status]) })}</div>
  <p class="muted ui-small">${L(lang, "صف", "Row")} ${q.row_num} · ${q.requested_by_name || "—"} · ${when(q.created_at)}${q.reason ? html` · ${q.reason}` : ""}${q.decided_at ? html` · ${q.decided_by_name || "—"} ${when(q.decided_at)}` : ""}</p>
  ${q.status === "pending" ? html`<p class="ui-small">${q.has_alternate ? L(lang, "الرقم التاني هيفضل على الصف.", "The other number stays on the row.") : L(lang, "مفيش رقم تاني: الصف هيخرج من الاتصال.", "No other number: the row leaves calling.")}${q.cancelsCallback ? ` ${L(lang, "ميعاد معاودة الاتصال هيتلغي.", "Its callback will be cancelled.")}` : ""}${q.pendingUnit ? ` ${L(lang, "الوحدة المستنية هتفضل في المُلّاك.", "The pending unit stays in Owners.")}` : ""}</p>
  <div class="row">
    <form method="post" action="/app/cold-calls/removals/${q.id}/approve"><input type="hidden" name="_csrf" value="${csrf}">${Kit.confirmButton({ label: L(lang, "شيل الرقم", "Remove number"), icon: "trash", confirm: L(lang, `هتشيل ${q.phone ? Phone.displayPhone(q.phone) : "الرقم"} من الشيت ده بس. الشيتات التانية مش هتتغير. متأكد؟`, `Remove ${q.phone ? Phone.displayPhone(q.phone) : "this number"} from this sheet only? Other sheets are not changed.`) })}</form>
    <form method="post" action="/app/cold-calls/removals/${q.id}/reject"><input type="hidden" name="_csrf" value="${csrf}">${Kit.button({ label: L(lang, "ارفض", "Reject"), variant: "quiet", size: "sm" })}</form>
  </div>` : ""}
</article>`)}</div>` : html`<p class="muted">${L(lang, "مفيش طلبات.", "No requests.")}</p>`}`;
}

/** Shown when numbers were marked do-not-contact between the preview and the import. */
function importChanged({ id, excluded, unassigned, lang, csrf }) {
  return html`<section class="ui-card stack">
  <p role="alert">${L(lang, `${excluded} رقم اتعلّم عليهم "ممنوع الاتصال" بعد المعاينة وهيتشالوا من الشيت.`, `${excluded} number(s) were marked Do not contact after the preview and will be left out.`)}</p>
  <form method="post" action="/app/cold-calls/import/${id}/apply" class="row wrap">
    <input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="acceptChanges" value="1">${unassigned ? html`<input type="hidden" name="unassigned" value="1">` : ""}
    ${Kit.button({ label: L(lang, "أكّد الاستيراد", "Confirm import") })}
    ${Kit.button({ href: `/app/cold-calls/import/${id}`, label: L(lang, "رجوع للمعاينة", "Back to preview"), variant: "quiet" })}
  </form>
</section>`;
}

module.exports = { callNextCard, sheetsPage, importForm, planPage, sheetPage, importChanged, reviewPage, doNotContactPage, resultsPage, statusLabel };
