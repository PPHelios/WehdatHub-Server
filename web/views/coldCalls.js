// web/views/coldCalls.js — HTML views for Cold Calling sheets, browser-grid import preview, and 1-tap calling.
"use strict";

const { requestFields } = require("./leads");

const Phone = require("../../domain/phone");
const ColdCallImport = require("../../domain/coldCallImport");
const { html, raw, phoneLtr } = require("../html");
const { L } = require("../../lib/copy");

const STATUS_LABELS = {
  unworked: ["جديد", "Unworked"],
  no_answer: ["مبيردش", "No answer"],
  call_back: ["معاودة اتصال", "Call back"],
  not_interested: ["مش مهتم", "Not interested"],
  wrong_number: ["رقم غلط", "Wrong number"],
  existing_lead: ["ليد موجود", "Existing lead"],
  converted: ["اتحول لليد", "Converted"],
  need_unit: ["محتاج إضافة وحدة", "Need to add unit"],
  unit_collected: ["تم جمع الوحدة", "Unit collected"]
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

function sheetsPage({ sheets, canUpload, lang }) {
  return html`<div class="row between">
  <h1>📞 ${L(lang, "المكالمات الباردة", "Cold calls")}</h1>
  ${canUpload ? html`<a class="btn small" href="/app/cold-calls/import">📥 ${L(lang, "ارفع شيت", "Upload sheet")}</a>` : ""}
</div>
${sheets.length
  ? html`<div class="stack">${sheets.map((s) => html`<a class="card task" href="/app/cold-calls/${s.id}" data-cc-sheet-item="${s.id}">
    <div class="row between"><strong>${s.title}</strong><span class="chip">${s.source_label}</span></div>
    <p class="muted small">${L(lang, "صفوف متاحة", "Rows")}: ${s.visible_rows} · ${L(lang, "جديد", "Unworked")}: ${s.unworked_count} · ${L(lang, "اتحوّل", "Converted")}: ${s.converted_count}${s.need_unit_count ? ` · ${statusLabel("need_unit", lang)}: ${s.need_unit_count}` : ""}${s.unit_collected_count ? ` · ${statusLabel("unit_collected", lang)}: ${s.unit_collected_count}` : ""}</p>
  </a>`)}</div>`
  : html`<div class="card empty"><p>${L(lang, "مفيش شيتات مكالمات باردة لسه.", "No cold call sheets yet.")}</p>${canUpload ? html`<a class="btn" href="/app/cold-calls/import">📥 ${L(lang, "ارفع أول شيت", "Upload first sheet")}</a>` : ""}</div>`}`;
}

function importForm({ brokers, lang, csrf, error = null, assets = null }) {
  return html`<h1>📥 ${L(lang, "رفع شيت مكالمات باردة", "Upload Cold Call sheet")}</h1>
${error ? html`<p class="card notice bad" role="alert">⚠️ ${error}</p>` : ""}
<form method="post" action="/app/cold-calls/import" enctype="multipart/form-data" class="card stack" data-people-grid data-grid-url="/app/cold-calls/import/grid">
  <input type="hidden" name="_csrf" value="${csrf}">
  <label>${L(lang, "اسم الشيت / الحملة", "Sheet / campaign title")}<input name="title" maxlength="120" required placeholder="${L(lang, "مثال: ميفيدا أكتوبر", "e.g. Mivida October")}"></label>
  <label>${L(lang, "نوع الشيت", "Sheet type")}<select name="sheet_kind">
    <option value="leads">${L(lang, SHEET_KIND_LABELS.leads[0], SHEET_KIND_LABELS.leads[1])}</option>
    <option value="owners">${L(lang, SHEET_KIND_LABELS.owners[0], SHEET_KIND_LABELS.owners[1])}</option>
    <option value="mixed">${L(lang, SHEET_KIND_LABELS.mixed[0], SHEET_KIND_LABELS.mixed[1])}</option>
  </select></label>
  <label>${L(lang, "المصدر على الليدز المحوّلة", "Source label on converted leads")}<input name="source_label" maxlength="60" value="Cold Call"></label>
  <label>${L(lang, "توزيع افتراضي على", "Default assignee")}<select name="default_assignee_id"><option value="">${L(lang, "بدون توزيع (أو حسب عمود الملف)", "Unassigned (or from file column)")}</option>${brokers.map((b) => html`<option value="${b.id}">${b.name}</option>`)}</select></label>
  <input type="file" name="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" required>
  <label class="check"><input type="checkbox" name="skip_existing_leads" value="1" checked> ${L(lang, "تخطي الأرقام المسجلة كليدز في الـ CRM بالفعل", "Skip numbers already in CRM Leads")}</label>
  <label class="check"><input type="checkbox" name="skip_cross_sheet_dupes" value="1"> ${L(lang, "تخطي الأرقام الموجودة في شيتات مكالمات باردة تانية", "Skip numbers already in other active sheets")}</label>
  <div data-pg-status hidden></div>
  <button type="submit">${L(lang, "مراجعة الشيت", "Review sheet")}</button>
</form>
${assets ? html`<script src="${assets.url("zipread.js")}" defer></script><script src="${assets.url("xlsxread.js")}" defer></script><script src="${assets.url("peopleImport.js")}" defer></script>` : ""}`;
}

const FIELD_LABELS = {
  phone: ["الموبايل", "Phone"],
  phone2: ["رقم تاني", "Second phone"],
  name: ["الاسم", "Name"],
  area_or_compound: ["المنطقة / الكمبوند", "Area / compound"],
  notes: ["ملاحظات", "Notes"],
  assigned: ["المسؤول", "Assigned to"]
};

function planPage({ imp, lang, csrf }) {
  const p = imp.payload;
  const c = p.counts || {};
  const colName = (col) => col.h || `${L(lang, "عمود", "Column")} ${col.c}`;
  const fieldName = (k) => (FIELD_LABELS[k] ? L(lang, FIELD_LABELS[k][0], FIELD_LABELS[k][1]) : k);
  const infos = (p.tabs || []).filter((t) => t.rows || (t.cols || []).length);
  const canApply = (c.ready || 0) + (c.existing_lead_flagged || 0) > 0;
  return html`<h1>📥 ${L(lang, "مراجعة شيت المكالمات الباردة", "Review Cold Call sheet")}: ${p.title}</h1>
<p class="muted" data-counts>${L(lang, "جاهز", "Ready")}: ${c.ready || 0}${c.existing_owners ? ` · ${L(lang, "مسجل في المُلّاك", "Already in Owners")}: ${c.existing_owners}` : ""} · ${L(lang, "موجود في الـ CRM", "Existing CRM lead")}: ${c.existing_lead || 0} · ${L(lang, "مكرر في شيتات تانية", "In other sheets")}: ${c.cross_sheet_dupes || 0} · ${L(lang, "اتمسح (PDPL)", "Erased before")}: ${c.erased_before || 0} · ${L(lang, "مكرر في الملف", "Repeated")}: ${c.repeated || 0} · ${L(lang, "غير صالح", "Invalid")}: ${c.invalid || 0}</p>
${infos.length ? html`<details class="card stack" data-read-card><summary>🔎 ${L(lang, "إزاي قرينا الأعمدة", "How columns were read")}</summary>
  ${infos.map((t) => html`<form method="post" action="/app/cold-calls/import/${imp.id}/mapping" class="stack"><input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="tab" value="${t.name}">
    <h3>${t.name || "—"}</h3>
    ${(t.cols || []).map((col) => html`<label>${colName(col)}<select name="map_${col.c}"><option value=""${col.k ? "" : raw(" selected")}>${L(lang, "— سيبه —", "— leave out —")}</option>${ColdCallImport.KEYS.map((k) => html`<option value="${k}"${col.k === k ? raw(" selected") : ""}>${fieldName(k)}</option>`)}</select></label>`)}
    <button type="submit" class="secondary">${L(lang, "حدّث القراءة", "Apply column mapping")}</button>
  </form>`)}
</details>` : ""}
${canApply
  ? html`<form method="post" action="/app/cold-calls/import/${imp.id}/apply" class="card stack"><input type="hidden" name="_csrf" value="${csrf}">
    <button type="submit" name="unassigned" value="1">${L(lang, "استورد من غير توزيع", "Import unassigned")}</button>
    ${(p.items || []).some((item) => item.assigned_broker_id) ? html`<button type="submit">${L(lang, "استورد ووزّع", "Import & assign")}</button>` : ""}
  </form>`
  : html`<p class="card">${L(lang, "مفيش أرقام جاهزة للحفظ.", "No rows ready to import.")} <a href="/app/cold-calls/import">${L(lang, "رجوع", "Back")}</a></p>`}`;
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

function sheetPage({ sheet, rows, counts, runs = null, queue = null, runError, status, offset = 0, more = false, brokers, canRoundRobin, isDataEntry, lang, csrf, assets, requestWarning }) {
  const tabs = ["all", "unworked", "no_answer", "call_back", "not_interested", "wrong_number", "converted", "existing_lead", "need_unit", "unit_collected"];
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
  <div class="row between">
    <div><h1>📞 ${sheet.title}</h1><p class="muted small">${sheet.source_label} · ${L(lang, (SHEET_KIND_LABELS[sheetKind] || SHEET_KIND_LABELS.leads)[0], (SHEET_KIND_LABELS[sheetKind] || SHEET_KIND_LABELS.leads)[1])}</p></div>
    <a class="btn secondary small" href="/app/cold-calls">${L(lang, "كل الشيتات", "All sheets")}</a>
  </div>
  ${totalCount > 0 ? html`<div class="card stack"><div class="row between small"><span>${L(lang, "التقدم", "Progress")}</span><strong>${doneCount} / ${totalCount} (${pct}%)</strong></div><progress value="${doneCount}" max="${totalCount}"></progress></div>` : ""}
  ${runs ? html`<section class="card stack">
    <h2>${L(lang, "الحملات", "Campaigns")}</h2>
    ${runError ? html`<p role="alert">${require("../../lib/errorText").ofOrGeneric(runError, lang)}</p>` : ""}
    ${openRun ? html`<form class="row between" method="post" action="/app/cold-calls/${sheet.id}/runs/${openRun.id}/close">
      <input type="hidden" name="_csrf" value="${csrf}">
      <strong>${openRun.campaign_name}</strong>
      <button type="submit" class="secondary">${L(lang, "اقفل الحملة", "Close run")}</button>
    </form>` : sheet.status === "active" ? html`<form class="row wrap" method="post" action="/app/cold-calls/${sheet.id}/runs">
      <input type="hidden" name="_csrf" value="${csrf}">
      <label>${L(lang, "اسم الحملة", "Campaign name")}<input name="campaignName" list="cc-campaign-names" maxlength="120" required></label>
      <datalist id="cc-campaign-names">${[...new Set(runs.map((run) => run.campaign_name))].map((name) => html`<option value="${name}"></option>`)}</datalist>
      <button type="submit">${L(lang, "ابدأ حملة", "Start campaign")}</button>
    </form>` : ""}
    ${openRun ? runOutcomes(openRun, lang) : ""}
    ${runs.some((run) => run.closed_at) ? html`<details><summary>${L(lang, "الحملات السابقة", "Past runs")}</summary>
      <ul>${runs.filter((run) => run.closed_at).map((run) => html`<li>${run.campaign_name} · ${new Intl.DateTimeFormat(lang === "ar" ? "ar-EG" : "en-GB", { timeZone: "Africa/Cairo", dateStyle: "medium" }).format(new Date(run.started_at))}${runOutcomes(run, lang)}</li>`)}</ul>
    </details>` : ""}
  </section>` : ""}
  <label class="check small"><input type="checkbox" data-cc-include-notes checked> ${L(lang, "تضمين ملاحظات المكالمة عند إنشاء وحدة", "Include call notes when creating unit")}</label>
  ${queue ? html`<div class="card row between"><span>${queue.worked} / ${queue.assigned} ${L(lang, "أرقام اتشتغلت", "assigned rows worked")} · ${queue.due} ${L(lang, "مستحقة دلوقتي", "due now")}</span><a class="btn secondary" href="/app/cold-calls/${sheet.id}">${L(lang, "كل الأرقام", "All rows")}</a></div>` : sheet.status === "active" ? html`<a class="btn" href="/app/cold-calls/${sheet.id}?calling=1">${L(lang, "ابدأ الاتصال", "Start calling")}</a>` : ""}
  <p class="card notice warn" data-cc-notice${requestWarning ? "" : raw(" hidden")} role="status">${requestWarning ? L(lang, "الليد اتحفظ، لكن الطلب متحفظش.", "Lead saved, but the client request could not be saved.") : ""}</p>
  ${sheet.canManage ? html`<form method="post" action="/app/cold-calls/${sheet.id}/assign" class="card row" data-cc-ajax>
    <input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="version" value="${sheet.version}">
    <label class="grow">${L(lang, "توزيع الشيت على", "Assign sheet to")}<select name="assignee_id"><option value="">${L(lang, "بدون توزيع", "Unassigned")}</option>${brokers.map((b) => html`<option value="${b.id}">${b.name}</option>`)}</select></label>
    <button type="submit" class="secondary">${L(lang, "وزّع", "Assign")}</button>
  </form>` : ""}
  <ul class="chipbar">${tabs.map((t) => html`<li><a href="/app/cold-calls/${sheet.id}${t === "all" ? "" : `?status=${t}`}"${(status || "all") === t ? html` aria-current="page"` : ""}>${t === "all" ? L(lang, "الكل", "All") : statusLabel(t, lang)}${t !== "all" && counts[t] ? ` (${counts[t]})` : ""}</a></li>`)}</ul>
  ${rows.length
    ? html`<div class="stack">${rows.map((r) => {
      const statusLocked = ["converted", "existing_lead", "need_unit", "unit_collected"].includes(r.status);
      const canConvertLead = r.canWork && !r.converted_lead_id && r.status !== "existing_lead";
      const canConvertOwner = r.canWork && !r.converted_owner_id;
      const canCreateUnit = r.canWork && r.status !== "unit_collected";
      return html`<article class="card stack" data-cc-row="${r.id}">
      <div class="row between">
        <div><strong>${r.name || L(lang, "بدون اسم", "No name")}</strong> · ${phoneLtr(Phone.displayPhone(r.phone_e164))}${r.area_or_compound ? html` <span class="muted small">· ${r.area_or_compound}</span>` : ""}</div>
        <span class="chip" data-cc-status>${statusLabel(r.status, lang)}</span>
      </div>
      ${r.ownerMatch?.exists ? html`<p class="muted small" data-cc-owner-match>${r.ownerMatch.isVip ? `⭐ ${L(lang, "مالك VIP", "VIP Owner")}` : `🏠 ${L(lang, "مسجل في المُلّاك", "Already in Owners")}${r.ownerMatch.name ? `: ${r.ownerMatch.name}` : r.ownerMatch.code ? ` (${r.ownerMatch.code})` : ""}`}</p>` : ""}
      ${r.crossSheet ? html`<p class="muted small" data-cc-cross>⚠️ ${L(lang, `موجود في ${r.crossSheet.count} شيت تاني · آخر حالة: ${statusLabel(r.crossSheet.lastStatus, lang)}`, `In ${r.crossSheet.count} other sheet(s) · Last: ${statusLabel(r.crossSheet.lastStatus, lang)}`)}${r.crossSheet.sheets ? ` (${r.crossSheet.sheets.join("، ")})` : ""}</p>` : ""}
      ${r.notes ? html`<p class="muted small">📝 ${r.notes}</p>` : ""}
      ${r.converted_lead_ref ? html`<p class="small"><a href="/app/leads/${r.converted_lead_ref}">✅ ${r.converted_lead_ref}</a></p>` : ""}
      <div class="row wrap">
        <a class="btn small" href="${Phone.telUrl(r.phone_e164)}" title="${L(lang, "اتصال", "Call")}">📞 ${L(lang, "اتصال", "Call")}</a>
        ${r.canWork && !statusLocked ? html`
          <form method="post" action="/app/cold-calls/rows/${r.id}/status" class="row" data-cc-ajax>
            <input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="version" value="${r.version}">
            <button type="submit" name="status" value="no_answer" class="secondary small" title="${statusLabel("no_answer", lang)}">📵 ${statusLabel("no_answer", lang)}</button>
            <button type="submit" name="status" value="not_interested" class="secondary small" title="${statusLabel("not_interested", lang)}">🚫 ${statusLabel("not_interested", lang)}</button>
            <button type="submit" name="status" value="wrong_number" class="secondary small" title="${statusLabel("wrong_number", lang)}">❌ ${statusLabel("wrong_number", lang)}</button>
          </form>` : ""}
        ${canConvertOwner ? html`
          <form method="post" action="/app/cold-calls/rows/${r.id}/convert-owner" class="row" data-cc-ajax>
            <input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="version" value="${r.version}">
            <button type="submit" class="${sheetKind === "owners" ? "small" : "secondary small"}">🏠 ${L(lang, "أضف كمالك", "Add as owner")}</button>
          </form>` : ""}
        ${canConvertLead ? html`
          <details class="fgroup"><summary>➕ ${L(lang, "أضف كليد", "Add as lead")}</summary>
          <form method="post" action="/app/cold-calls/rows/${r.id}/convert" class="stack" data-cc-ajax data-request-form>
            <input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="version" value="${r.version}">
            <label>${L(lang, "الاسم", "Name")}<input name="name" maxlength="60" value="${r.name || ""}"></label>
            <label>${L(lang, "نوع الليد", "Lead type")}<select name="kind"><option value="buyer">${L(lang, "مشتري", "Buyer")}</option><option value="tenant">${L(lang, "مستأجر", "Tenant")}</option></select></label>
            <label>${L(lang, "ملاحظات (داخلية)", "Notes (internal)")}<textarea name="notes" maxlength="1000">${r.notes || ""}</textarea></label>
            ${requestFields(lang)}
            ${!isDataEntry && canRoundRobin ? html`<label class="small"><input type="checkbox" name="route" value="round_robin"> ${L(lang, "بالدور", "Round-robin")}</label>` : ""}
            <button type="submit" class="small">➕ ${L(lang, "أضف كليد", "Add as lead")}</button>
          </form></details>` : ""}
        ${canCreateUnit ? html`<a class="btn small secondary" target="_blank" rel="noopener" data-cc-create-unit data-row-id="${r.id}" href="/app/units/new?ccRow=${r.id}&ccNotes=1">🏗️ ${L(lang, "إنشاء وحدة", "Create unit")}</a>` : ""}
      </div>
      ${r.canWork && !statusLocked ? html`<details class="small"><summary>🗓️ ${statusLabel("call_back", lang)}</summary>
        <form method="post" action="/app/cold-calls/rows/${r.id}/status" class="row" data-cc-ajax>
          <input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="version" value="${r.version}"><input type="hidden" name="status" value="call_back">
          <input type="datetime-local" name="callback_at" required aria-label="${L(lang, "ميعاد المعاودة", "Callback time")}">
          <input name="notes" maxlength="1000" value="${r.notes || ""}" placeholder="${L(lang, "ملاحظة (اختياري)", "Notes (optional)")}">
          <button type="submit" class="secondary small">${L(lang, "احفظ الميعاد", "Save callback")}</button>
        </form>
      </details>` : ""}
      ${r.canWork ? html`<details class="small"><summary>📝 ${L(lang, "ملاحظة سريعة", "Quick note")}</summary>
        <form method="post" action="/app/cold-calls/rows/${r.id}/notes" class="row" data-cc-ajax>
          <input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="version" value="${r.version}">
          <input name="notes" maxlength="1000" value="${r.notes || ""}" placeholder="${L(lang, "اكتب ملاحظة...", "Write a note...")}">
          <button type="submit" class="secondary small">${L(lang, "حفظ", "Save")}</button>
        </form>
      </details>` : ""}
      ${r.canAssign && !statusLocked && brokers.length ? html`<form method="post" action="/app/cold-calls/rows/${r.id}/assign" class="row" data-cc-ajax>
        <input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="version" value="${r.version}">
        <select name="assignee_id" aria-label="${L(lang, "تحويل لـ", "Assign to")}"><option value="">${L(lang, "بدون", "Unassigned")}</option>${brokers.map((b) => html`<option value="${b.id}"${r.assigned_broker_id === b.id ? raw(" selected") : ""}>${b.name}</option>`)}</select>
        <button type="submit" class="secondary small">${L(lang, "سلّم", "Assign")}</button>
      </form>` : ""}
    </article>`;
    })}</div>
    ${offset > 0 || more ? html`<p class="row between">${offset > 0 ? html`<a class="btn secondary" href="${pageUrl(Math.max(0, offset - 50))}">${L(lang, "→ السابق", "← Previous")}</a>` : html`<span></span>`}${more ? html`<a class="btn secondary" href="${pageUrl(offset + 50)}">${L(lang, "التالي ←", "Next →")}</a>` : ""}</p>` : ""}`
    : html`<p class="card muted">${L(lang, "مفيش صفوف هنا.", "No rows here.")}</p>`}
</div>
${assets ? html`<script src="${assets.url("coldcalls.js")}" defer></script>` : ""}`;
}

module.exports = { sheetsPage, importForm, planPage, sheetPage, statusLabel };
