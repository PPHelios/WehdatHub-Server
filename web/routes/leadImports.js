// web/routes/leadImports.js — Importing clients from a CSV or Excel file (Release 3 step 6): upload,
// a preview of what each row will do (new, merge, colleague, erased before, repeated, invalid), one apply that
// runs in the background with a progress bar, and the template. Nothing is written before the apply.
"use strict";

const Kit = require("../views/kit");

const express = require("express");
const RateLimit = require("../../lib/rateLimit");
const Sheets = require("../../lib/sheets");
const PeopleGrid = require("../../lib/peopleGrid");
const LeadImports = require("../../services/leadImports");
const Imports = require("../../services/imports");
const LeadImport = require("../../domain/leadImport");
const Stages = require("../../domain/leadStages");
const Card = require("../../domain/leadCard");
const Phone = require("../../domain/phone");
const { isManager } = require("../../lib/authz");
const { logOperation } = require("../../lib/db");
const Session = require("../session");
const { uploads } = require("../uploads");
const { icon } = require("../icons");
const { html, raw, phoneLtr } = require("../html");
const { fileDropzone } = require("../views/ui");

const { L } = require("../../lib/copy");
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const SHOWN = 200; // rows listed per section; the counts cover all of them
// Browsers send a CSV as text/csv, application/vnd.ms-excel (Windows) or nothing useful.
const FILE = { name: "file", maxCount: 1, accept: /^(text\/(csv|plain|comma-separated-values)|application\/(vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet|vnd\.ms-excel|csv|octet-stream|zip))$/ };
const upload = uploads([FILE], { maxMb: 5 });
Session.allowMultipart(/^\/leads\/import$/);

const ImportTemplate = require("../../lib/importTemplate");
const ImportFailed = require("../../lib/importFailed");
const TEMPLATE_HEADERS = [
  "Name / الاسم",
  "Phone / الموبايل",
  "Second phone / رقم تاني",
  "Lead type / نوع الليد",
  "Source / المصدر",
  "Budget / الميزانية",
  "Area or compound / المنطقة او الكمبوند",
  "Property type / نوع الوحدة",
  "Bedrooms / الغرف",
  "Sale or rent / بيع او ايجار",
  "Notes / ملاحظات",
  "Stage / المرحلة",
  "Assigned to / المسؤول",
  "Lawful basis / سبب حفظ الرقم (إذن الليد)"
];

const KIND_LABEL = {
  new: ["ليدز جديدة", "New leads"],
  merge: ["متسجلين بالفعل (هنكمّل الناقص بس)", "Already saved (only blanks are filled)"],
  colleague: ["ليدز مع زملاء (مش هيتحولوا)", "A colleague's clients (not reassigned)"],
  erased_before: ["طلبوا يتمسحوا قبل كده (مش هيتضافوا)", "Asked to be deleted before (not added)"],
  repeated: ["مكررين في الملف", "Repeated in the file"],
  invalid: ["صفوف فيها مشكلة", "Rows with a problem"]
};
const FILL_LABEL = { name: ["الاسم", "name"], source: ["المصدر", "source"], notes: ["الملاحظات", "notes"], phones: ["رقم جديد", "new number"], request: ["الطلب", "request"] };
const ORDER = ["new", "merge", "colleague", "erased_before", "repeated", "invalid"];

const who = (i, lang) => html`${i.name || L(lang, "بدون اسم", "No name")} · <span class="nowrap">${i.phones.map((p, n) => html`${n ? " · " : ""}${phoneLtr(Phone.displayPhone(p))}`)}</span>`;

function formBody(req, { error = null, assets = null } = {}) {
  const lang = langOf(req);
  const manager = isManager(req.session.broker);
  return html`<div class="ui-form-col">${Kit.pageHeading({ title: L(lang, "استيراد ليدز من ملف", "Import leads from a file"), glyph: "import" })}
${error ? Kit.notice({ tone: "bad", text: error }) : ""}
<form method="post" action="/app/leads/import" enctype="multipart/form-data" class="ui-card ui-form-page ui-compact-form import-form" data-progress data-people-grid data-grid-url="/app/leads/import/grid" data-max-mb="5">
  <input type="hidden" name="_csrf" value="${req.session.csrf}">
  <p class="ui-muted">${L(lang, "ملف CSV (لحد 5 ميجا و5,000 صف) أو إكسيل (.xlsx — لو أكبر من 5,000 صف بيتقسم لوحده لأجزاء لحد 30,000 صف). لازم عمود الموبايل؛ الباقي اختياري. هنوريك كل صف هيعمل إيه قبل أي حفظ.", "A CSV (up to 5 MB and 5,000 rows) or Excel (.xlsx — files over 5,000 rows split automatically into parts, up to 30,000 rows). The phone column is required; the rest is optional. You see what each row will do before anything is saved.")}</p>
  ${Kit.button({ href: "/app/leads/import/template.xlsx", label: L(lang, "نزّل النموذج", "Download the template"), icon: "spreadsheet", variant: "quiet", size: "sm", cls: "import-template", attrs: { download: true } })}
  ${fileDropzone({ name: "file", accept: ".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", label: L(lang, "ملف الليدز", "Leads file"), hint: L(lang, "CSV أو XLSX · يتقسم لوحده لو كبير", "CSV or XLSX · auto-splits if large"), lang })}
  ${manager
    ? html`<label class="check"><input type="checkbox" name="round_robin" value="1"> ${L(lang, "وزّع الليدز اللي مالهمش بروكر على الأقل في عدد الليدز المفتوحة، وبالدور لو العدد متساوي", "Assign new clients without a broker to the least-loaded brokers, rotating when loads are equal")}</label>`
    : ""}
  <div data-pg-status hidden></div>
  ${Kit.button({ label: L(lang, "راجع الملف", "Review the file"), cls: "import-go" })}
</form></div>
${assets ? html`<script src="${assets.url("zipread.js")}" defer></script><script src="${assets.url("xlsxread.js")}" defer></script><script src="${assets.url("peopleImport.js")}" defer></script>` : ""}`;
}

function section(imp, kind, lang, body) {
  const rows = imp.payload.items.filter((i) => i.kind === kind);
  if (!rows.length) return "";
  const extra = rows.length - SHOWN;
  return html`<section class="ui-card" data-kind="${kind}"><h2>${L(lang, KIND_LABEL[kind][0], KIND_LABEL[kind][1])} (${rows.length})</h2>
<ul>${rows.slice(0, SHOWN).map((i) => html`<li data-row="${i.row}">${L(lang, "صف", "Row")} ${i.row}: ${body(i)}</li>`)}</ul>
${extra > 0 ? html`<p class="muted">${L(lang, `و${extra} كمان`, `and ${extra} more`)}</p>` : ""}</section>`;
}

const LEAD_FIELD_LABELS = {
  phone: ["الموبايل", "Phone"],
  phone2: ["رقم تاني", "Second phone"],
  name: ["الاسم", "Name"],
  kind: ["النوع", "Lead type"],
  source: ["المصدر", "Source"],
  budget: ["الميزانية", "Budget"],
  location: ["المنطقة / الكمبوند", "Area / compound"],
  property_type: ["نوع الوحدة", "Property type"],
  bedrooms: ["الغرف", "Bedrooms"],
  listing_type: ["بيع / إيجار", "Sale / rent"],
  notes: ["ملاحظات", "Notes"],
  stage: ["المرحلة", "Stage"],
  assigned: ["المسؤول", "Assigned to"],
  lawful_basis: ["سبب حفظ الرقم (إذن الليد)", "Lawful basis"]
};

function readingCard(imp, req, lang) {
  const infos = (Array.isArray(imp.payload.tabs) ? imp.payload.tabs : []).filter((t) => t.rows || (t.cols || []).length);
  if (!infos.length) return "";
  const canChange = imp.status === "ready" && Array.isArray(imp.payload.grid?.tabs);
  const keys = [...new Set(LeadImport.KEYS.filter((k) => k !== "platform" && k !== "campaign"))];
  const colName = (c) => c.h || `${L(lang, "عمود", "Column")} ${c.c}`;
  const fieldName = (k) => (LEAD_FIELD_LABELS[k] ? L(lang, LEAD_FIELD_LABELS[k][0], LEAD_FIELD_LABELS[k][1]) : k);
  return html`<details class="ui-card stack" data-read-card><summary>${icon("search", 15)} ${L(lang, "إزاي قرينا الملف", "How we read your file")}</summary>
  ${infos.map((t) => html`<div class="stack" data-read-tab="${t.name}">
    <h3>${t.name || "—"} <span class="muted">${t.rows || 0} ${L(lang, "صف", "rows")}</span></h3>
    <p class="row">${(t.cols || []).filter((c) => c.k).map((c) => Kit.tag({ tone: "ok", text: `${colName(c)} → ${fieldName(c.k)}`, data: { "col-map": c.k } }))}</p>
    ${canChange && (t.cols || []).length
      ? html`<details><summary>${L(lang, "غيّر قراءة التاب ده", "Change how this tab is read")}</summary>
      <form method="post" action="/app/leads/import/${imp.id}/mapping" class="stack" data-mapping-form>
      <input type="hidden" name="_csrf" value="${req.session.csrf}"><input type="hidden" name="tab" value="${t.name}">
      ${t.cols.map((c) => html`<label>${colName(c)}<select name="map_${c.c}"><option value=""${c.k ? "" : raw(" selected")}>${L(lang, "— سيبه —", "— leave out —")}</option>${keys.map((k) => html`<option value="${k}"${c.k === k ? raw(" selected") : ""}>${fieldName(k)}</option>`)}</select></label>`)}
      ${Kit.button({ label: L(lang, "اقرا التاب بالاختيارات دي", "Read the tab with these choices"), variant: "quiet" })}</form></details>` : ""}
  </div>`)}
</details>`;
}

function planBody(imp, req) {
  const lang = langOf(req);
  const { counts } = imp.payload;
  const warn = (i) => (i.warnings?.length ? html`<div class="warn muted">${i.warnings.map((w) => LeadImport.warningLabel(w, lang)).join(" · ")}</div>` : "");
  const n = (counts.new || 0) + (counts.merge || 0);
  return html`${Kit.pageHeading({ title: html`${L(lang, "مراجعة الاستيراد", "Review the import")} <span class="muted">${imp.filename || ""}</span>`, glyph: "import" })}
<p class="muted" data-counts>${ORDER.filter((k) => counts[k]).map((k) => `${L(lang, KIND_LABEL[k][0], KIND_LABEL[k][1]).split(" (")[0]}: ${counts[k]}`).join(" · ")}</p>
${readingCard(imp, req, lang)}
${section(imp, "new", lang, (i) => html`${who(i, lang)} · ${Stages.kindLabel(i.fields.kind, lang)}${i.fields.stage && i.fields.stage !== "new" ? ` · ${Stages.stageLabel(i.fields.stage, lang)}` : ""}${i.assignee_name ? ` · ${L(lang, "مع", "With")}: ${i.assignee_name}` : ""}${warn(i)}`)}
${section(imp, "merge", lang, (i) => html`${Card.refLabel(i.ref)} · ${who(i, lang)}${i.fills.length ? ` · ${L(lang, "هيتكمّل:", "Fills:")} ${i.fills.map((f) => L(lang, FILL_LABEL[f][0], FILL_LABEL[f][1])).join("، ")}` : ` · ${L(lang, "مفيش جديد", "Nothing new")}`}${warn(i)}`)}
${section(imp, "colleague", lang, (i) => who(i, lang))}
${section(imp, "erased_before", lang, (i) => who(i, lang))}
${section(imp, "repeated", lang, (i) => html`${who(i, lang)} · ${L(lang, `زي صف ${i.first}`, `same as row ${i.first}`)}`)}
${section(imp, "invalid", lang, (i) => html`${i.name || ""} ${i.reasons.map((r) => LeadImport.errorLabel(r, lang)).join("، ")}`)}
${counts.invalid ? html`<p>${Kit.button({ href: `/app/leads/import/${imp.id}/failed.xlsx`, label: L(lang, "نزّل الصفوف اللي فيها مشكلة (.xlsx)", "Download problem rows (.xlsx)"), icon: "spreadsheet", variant: "quiet", size: "sm", attrs: { download: true } })}</p>` : ""}
${n
  ? html`<form method="post" action="/app/leads/import/${imp.id}/apply" class="ui-card stack">
  <input type="hidden" name="_csrf" value="${req.session.csrf}">
  <p>${L(lang, `هيتضاف ${counts.new || 0} ليد جديد ويتحدّث ${counts.merge || 0}. الباقي مش هيتلمس.`, `${counts.new || 0} new leads will be added and ${counts.merge || 0} updated. The rest is left alone.`)}</p>
  ${Kit.button({ label: L(lang, "حمّل", "Import"), icon: "check" })}
</form>`
  : html`<p class="ui-card">${L(lang, "مفيش صفوف ينفع تتضاف.", "No rows can be imported.")} <a href="/app/leads/import">${L(lang, "ملف تاني", "Another file")}</a></p>`}`;
}

function progressBody(imp, lang) {
  const r = imp.result || { done: 0, total: 0 };
  return html`<div id="lead-import" class="ui-card stack" hx-get="/app/leads/import/${imp.id}" hx-trigger="every 2s" hx-select="#lead-import" hx-swap="outerHTML">
  ${Kit.pageHeading({ title: L(lang, "بنحمّل…", "Importing"), glyph: "import" })}
  <progress max="${r.total || 1}" value="${r.done}"></progress>
  <p data-progress>${r.done} / ${r.total}</p>
</div>`;
}

function resultBody(imp, lang, csrf) {
  const r = imp.result || {};
  const line = (label, n) => (n ? html`<li>${label}: ${n}</li>` : "");
  return html`<div id="lead-import" class="ui-card ui-notice ${imp.status === "failed" ? "bad" : "ok"}" data-result>
  ${Kit.pageHeading({ title: imp.status === "failed" ? L(lang, "الاستيراد وقف", "The import stopped") : L(lang, "اتحمّل", "Imported"), glyph: imp.status === "failed" ? "stop" : "check" })}
  <ul>
    ${line(L(lang, "ليدز جديدة", "New leads"), r.created)}
    ${line(L(lang, "اتحدّثوا", "Updated"), r.merged)}
    ${line(L(lang, "بقوا مع زملاء من ساعة المراجعة (متحولوش)", "Now a colleague's clients (not reassigned)"), r.colleague)}
    ${line(L(lang, "طلبوا يتمسحوا قبل كده", "Asked to be deleted before"), r.erased_before)}
    ${line(L(lang, "اتسجلوا من غير طلب البحث", "Leads saved without their search request"), r.requestFailed)}
    ${line(L(lang, "متضافوش", "Not added"), r.failed)}
  </ul>
  ${imp.status === "failed" ? html`<p>${L(lang, `اتعمل ${r.done || 0} من ${r.total || 0}.`, `${r.done || 0} of ${r.total || 0} were done.`)}</p>` : ""}
  ${r.requestFailures?.length ? html`<p>${L(lang, "افتح الليد وضيف طلب البحث تاني.", "Open the lead to add its search request again.")}</p>
    <ul>${r.requestFailures.map((ref) => html`<li><a href="/app/leads/${Card.refLabel(ref)}">${Card.refLabel(ref)}</a></li>`)}</ul>` : ""}
  ${imp.status === "failed" && r.worker && new Date(imp.expires_at) > new Date() ? html`<form method="post" action="/app/leads/import/${imp.id}/apply">
    <input type="hidden" name="_csrf" value="${csrf}">
    ${Kit.button({ label: L(lang, "كمّل الاستيراد", "Resume import") })}
  </form>` : ""}
  ${Kit.button({ href: "/app/leads", label: L(lang, "الليدز", "Leads") })}
</div>`;
}

function register(web, { pool, page, assets = null }) {
  const importPage = (req, res, body, status = 200) => page(req, res, { title: L(langOf(req), "استيراد ليدز", "Import clients"), nav: "leads", body }, status);

  web.get("/leads/import", (req, res) => importPage(req, res, formBody(req, { assets })));

  web.get("/leads/import/template.xlsx", async (_req, res) => {
    const buf = await ImportTemplate.build({
      sheetName: "Leads",
      headers: TEMPLATE_HEADERS,
      required: [1],
      samples: [
        ["أحمد علي (مثال)", "01012345678", "", "مشتري", "فيسبوك", "7-9 مليون", "التجمع الخامس", "شقة", 3, "بيع", "عايز تسليم قريب", "جديد", "", "صف تجريبي، امسحه"],
        ["منى حسن (مثال)", "01112345678", "", "مستأجر", "إعلان", "25 ألف", "الشيخ زايد", "شقة", 2, "إيجار", "", "جديد", "", "صف تجريبي، امسحه"]
      ],
      text: [2, 3],
      readme: [
        ["الموبايل هو العمود الوحيد المطلوب.", "The phone is the only mandatory column."],
        ["الصف اللي رقمه غلط بيتخطى ويظهرلك السبب.", "A row with a bad number is skipped and you see why."],
        ["أعمدة فيسبوك (platform, campaign_name) بتتقرأ تلقائياً.", "Meta export columns (platform, campaign_name) are read automatically."]
      ]
    });
    res.type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.set("Content-Disposition", 'attachment; filename="wehdathub-leads-template.xlsx"');
    return res.send(buf);
  });

  web.post("/leads/import", upload, async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const gate = await RateLimit.hit(pool, `upload:broker:${broker.id}`, RateLimit.LIMITS.uploadBroker);
    if (!gate.allowed) return importPage(req, res, formBody(req, { error: L(lang, "حملت ملفات كتير. استنى شوية.", "Too many uploads. Wait a moment.") }), 429);
    const file = (req.files?.file || [])[0];
    if (!file?.buffer?.length) {
      return importPage(req, res, formBody(req, { error: L(lang, "اختار ملف إكسيل أو CSV الأول.", "Choose an Excel or CSV file first.") }), 422);
    }
    let table;
    try {
      table = await Sheets.readTable(file?.buffer, { matcher: LeadImport.columnFor, minColumns: 1, noHeader: "No phone column" });
      if (!table.mapped.includes("phone") && !table.mapped.includes("phone2")) throw Object.assign(new Error("No phone column"), { code: "NO_HEADER" });
    } catch (err) {
      const msg = {
        NOT_XLSX: L(lang, "الملف لازم يكون CSV أو إكسيل .xlsx.", "The file must be a CSV or an .xlsx workbook."),
        NOT_TEXT: L(lang, "الملف لازم يكون CSV أو إكسيل .xlsx.", "The file must be a CSV or an .xlsx workbook."),
        TOO_LARGE: L(lang, "الملف أكبر من 5 ميجا أو بياناته كتير أوي.", "The file is larger than 5 MB or holds too much data."),
        NO_HEADER: L(lang, "مش لاقيين عمود الموبايل في أول صفوف الملف.", "No phone column found in the file's first rows."),
        TOO_MANY_ROWS: L(lang, `أكتر من ${Sheets.MAX_ROWS} صف.`, `More than ${Sheets.MAX_ROWS} rows.`)
      }[err.code];
      if (!msg) throw err;
      return importPage(req, res, formBody(req, { error: msg }), 422);
    }
    const plan = await LeadImports.planLeads(pool, broker, table, { roundRobin: req.body.round_robin === "1" });
    const id = await LeadImports.savePlan(pool, broker, plan, { filename: String(file.originalname || "").slice(0, 120) });
    logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, operation_type: "web_import_plan", metadata: { kind: "leads", rows: table.rows.length, counts: plan.counts } });
    return res.redirect(303, `/app/leads/import/${id}`);
  });

  web.post("/leads/import/grid", express.json({ limit: "6mb" }), async (req, res) => {
    const t0 = Date.now();
    const lang = langOf(req);
    const { broker } = req.session;
    const say = (status, message) => res.status(status).json({ message });
    const gate = await RateLimit.hit(pool, `upload:broker:${broker.id}`, RateLimit.LIMITS.uploadBroker);
    if (!gate.allowed) return say(429, L(lang, "حملت ملفات كتير. استنى شوية.", "Too many uploads. Wait a moment."));
    let tabs;
    let sheet;
    try {
      tabs = PeopleGrid.validateTabsPayload(req.body?.tabs);
      sheet = PeopleGrid.buildSheet(tabs, { mode: "leads", filename: String(req.body?.filename || "").slice(0, 120) });
    } catch (err) {
      const msg = {
        NO_TABS: L(lang, "الملف مفيهوش تابات صالحة.", "The file has no usable tabs."),
        TOO_MANY_TABS: L(lang, `أكتر من ${PeopleGrid.MAX_TABS} تاب.`, `More than ${PeopleGrid.MAX_TABS} tabs.`),
        TOO_MANY_ROWS: L(lang, `أكتر من ${PeopleGrid.MAX_TOTAL_ROWS} صف.`, `More than ${PeopleGrid.MAX_TOTAL_ROWS} rows.`),
        NO_HEADER: L(lang, "مش لاقيين عمود الموبايل في الملف.", "No phone column found in the file.")
      }[err.code];
      if (!msg) throw err;
      return say(422, msg);
    }
    const roundRobin = req.body?.round_robin === "1" || req.body?.round_robin === true;
    const plan = await LeadImports.planLeads(pool, broker, sheet, { roundRobin });
    const payload = { ...plan, grid: { tabs }, overrides: null };
    const id = await LeadImports.savePlan(pool, broker, payload, { filename: String(req.body?.filename || "").slice(0, 120) });
    logOperation(pool, {
      agency_id: broker.agency_id,
      broker_id: broker.id,
      operation_type: "lead_import_preview",
      total_duration_ms: Date.now() - t0,
      metadata: { rows: sheet.rows.length, tabs: sheet.tabs.length, counts: plan.counts }
    });
    return res.json({ url: `/app/leads/import/${id}` });
  });

  web.post("/leads/import/:id/mapping", async (req, res, next) => {
    const { broker } = req.session;
    const imp = await Imports.loadImport(pool, broker, req.params.id);
    const grid = imp?.payload?.grid;
    if (!imp || imp.kind !== "leads" || imp.status !== "ready" || !Array.isArray(grid?.tabs) || new Date(imp.expires_at) <= new Date()) return next();
    const info = (imp.payload.tabs || []).find((t) => t.name === String(req.body?.tab ?? ""));
    if (!info) return next();
    const allowed = new Set(LeadImport.KEYS);
    const overrides = { ...(imp.payload.overrides || {}) };
    const mine = { ...(overrides[info.name] || {}) };
    for (const c of info.cols || []) {
      const v = req.body?.[`map_${c.c}`];
      if (typeof v !== "string" || (v !== "" && !allowed.has(v))) continue;
      mine[c.c] = v;
    }
    overrides[info.name] = mine;
    let sheet;
    try {
      sheet = PeopleGrid.buildSheet(grid.tabs, { mode: "leads", filename: String(imp.filename || ""), overrides });
    } catch (err) {
      if (!err.code) throw err;
      return res.redirect(303, `/app/leads/import/${imp.id}`);
    }
    const plan = await LeadImports.planLeads(pool, broker, sheet, { basis: imp.payload.basis, roundRobin: Boolean(imp.payload.roundRobin) });
    await LeadImports.updatePlan(pool, broker, imp.id, { ...plan, grid: { tabs: grid.tabs }, overrides });
    return res.redirect(303, `/app/leads/import/${imp.id}`);
  });

  web.get("/leads/import/:id/failed.xlsx", async (req, res, next) => {
    const lang = langOf(req);
    const imp = await Imports.loadImport(pool, req.session.broker, req.params.id);
    if (!imp || imp.kind !== "leads") return next();
    const rows = (imp.payload?.items || [])
      .filter((i) => i.kind === "invalid")
      .map((i) => ({
        row: i.row,
        name: i.name || "",
        phone: (i.phones || []).join(", ") || i.raw_phone || "",
        reason: (i.reasons || []).map((r) => LeadImport.errorLabel(r, lang)).join(" · ")
      }));
    if (!rows.length) return res.status(404).type("text/plain").send(L(lang, "مفيش صفوف فيها مشكلة.", "No problem rows."));
    const { buffer } = await ImportFailed.simpleFailedWorkbook(rows, [
      { key: "row", ar: "صف", en: "Row", width: 10 },
      { key: "name", ar: "الاسم", en: "Name", width: 24 },
      { key: "phone", ar: "الموبايل", en: "Phone", width: 22 },
      { key: "reason", ar: "السبب", en: "Reason", width: 42 }
    ], { lang });
    res.type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.set("Content-Disposition", 'attachment; filename="leads-failed.xlsx"');
    return res.send(buffer);
  });

  web.get("/leads/import/:id", async (req, res, next) => {
    const lang = langOf(req);
    const imp = await Imports.loadImport(pool, req.session.broker, req.params.id);
    if (!imp || imp.kind !== "leads") return next();
    if (imp.status === "ready") return importPage(req, res, planBody(imp, req));
    if (imp.status === "processing" && (new Date(imp.expires_at) <= new Date() || (!imp.result?.worker && Date.now() - new Date(imp.applied_at).getTime() >= 120_000))) {
      return importPage(req, res, Kit.notice({
        tone: "bad",
        data: { id: "lead-import" },
        text: html`${L(lang, "الاستيراد وقف. راجع الليدز اللي اتضافت قبل ما ترفع الملف تاني.", "The import stopped. Check the leads already saved before uploading the file again.")} <span data-progress>${imp.result?.done || 0} / ${imp.result?.total || 0}</span>`,
        action: Kit.button({ href: "/app/leads/import", label: L(lang, "ارجع لاستيراد الليدز", "Back to lead import"), variant: "quiet", size: "sm" })
      }));
    }
    if (imp.status === "processing" && imp.result?.worker) await LeadImports.startApply(pool, req.session.broker, imp.id);
    return importPage(req, res, imp.status === "processing" ? progressBody(imp, lang) : resultBody(imp, lang, req.session.csrf));
  });

  web.post("/leads/import/:id/apply", async (req, res, next) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const imp = await Imports.loadImport(pool, broker, req.params.id);
    if (!imp || imp.kind !== "leads") return next();
    if (!(await LeadImports.startApply(pool, broker, imp.id))) {
      return importPage(req, res, Kit.notice({ tone: "bad", text: html`${L(lang, "الاستيراد ده اتطبق قبل كده أو انتهت صلاحيته.", "This import was already applied or has expired.")} <a href="/app/leads/import/${imp.id}">${L(lang, "عرض", "View")}</a>` }), 409);
    }
    return res.redirect(303, `/app/leads/import/${imp.id}`);
  });
}

module.exports = { register, TEMPLATE_HEADERS };
