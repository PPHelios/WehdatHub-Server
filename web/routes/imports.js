// web/routes/imports.js — Excel diff import, group import (forwarded posts / chat export) and bulk edit
"use strict";

const Kit = require("../views/kit");

const express = require("express");
const AI = require("../../lib/ai");
const RateLimit = require("../../lib/rateLimit");
const Sheets = require("../../lib/sheets");
const SheetGrid = require("../../lib/sheetGrid");
const FailedRows = require("../../lib/importFailed");
const { logOperation } = require("../../lib/db");
const { isManager, isDataEntry } = require("../../lib/authz");
const AiBlock = require("../../lib/aiBlock");
const Imports = require("../../services/imports");
const Credits = require("../../services/credits");
const Edits = require("../../lib/edits");
const Plans = require("../../domain/plans");
const SheetImport = require("../../domain/sheetImport");
const Chat = require("../../domain/chatExport");
const ChatFp = require("../../domain/chatFingerprint");
const ChatParse = require("../../domain/chatParse");
const Decisions = require("../../services/chatDecisions");
const Describe = require("../../domain/describe");
const Session = require("../session");
const { uploads } = require("../uploads");
const { html, raw, phoneLtr, phoneOrText } = require("../html");
const { tabs } = require("../views/tabs");
const { fileDropzone } = require("../views/ui");
const { icon } = require("../icons");
const { importEditor, cellsFromForm } = require("../views/importEditor");
const { stripMarkdown } = require("../views/units");

const { L } = require("../../lib/copy");
const { phoneField } = require("../views/phoneHelp");
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const SHEET = { name: "sheet", maxCount: 1, accept: /^(text\/(csv|plain)|application\/(vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet|vnd\.ms-excel|csv|octet-stream|zip))$/ };
const CHAT = { name: "chat", maxCount: 1, accept: /^(text\/plain|application\/(zip|x-zip-compressed|octet-stream))$/ };
const uploadSheet = uploads([SHEET], { maxMb: 5 });
const BIG_SERVER_SHEET = 1.5 * 1024 * 1024; // larger workbooks are read in the browser, never loaded whole on the server
const uploadChat = uploads([CHAT], { maxMb: 10, fieldSizeKb: 512 });
for (const re of [/^\/import\/excel$/, /^\/import\/group$/]) Session.allowMultipart(re);

const ImportTemplate = require("../../lib/importTemplate");
const TEMPLATE_HEADERS = ["Code / الكود", "Compound / الكمبوند", "Property Type / النوع", "Purpose / بيع او ايجار", "Price / السعر", "Area (sqm) / المساحة", "Bedrooms / الغرف", "Bathrooms / الحمامات", "Floor / الدور", "Finishing / التشطيب", "Delivery / التسليم", "Paid / المدفوع", "Remaining / المتبقي", "Installment / القسط", "Frequency / نظام القسط", "Features / المميزات", "District / المنطقة", "Status / الحالة", "Owner / المالك", "Owner phone / تليفون المالك", "Notes / ملاحظات"];

/** A ZIP export with photos goes through the WhatsApp file picker. */
const isZip = (b) => Buffer.isBuffer(b) && b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b;

/** An old binary Excel file (.xls) starts with this signature; nothing here reads it. */
const isOle = (b) => Buffer.isBuffer(b) && b.length >= 8 && b.readUInt32BE(0) === 0xd0cf11e0 && b.readUInt32BE(4) === 0xa1b11ae1;

const GRID_KEEP_BYTES = 2.5 * 1024 * 1024; // the raw tabs are kept with the plan (for "change how a tab is read") when they are no bigger than this
const SKIP_REASONS = new Set(["hidden", "too_big", "missing", "empty", "cols_cut"]);

/** The tabs not read: those the browser left out (hidden, empty, too big) and those with no known columns. */
function skippedTabsOf(sheet, fromBrowser = []) {
  const out = [];
  for (const t of Array.isArray(fromBrowser) ? fromBrowser.slice(0, SheetGrid.MAX_TABS) : []) {
    if (t && SKIP_REASONS.has(t.reason)) out.push({ name: String(t.name ?? "").slice(0, 80), reason: t.reason });
  }
  for (const t of sheet.tabs || []) if (t.reason === "no_columns") out.push({ name: t.name, reason: "no_columns" });
  return out;
}

/** What is stored with a plan besides the plan itself: the sheet, the tabs not read, and (when small enough) the raw tabs. */
function planPayload(plan, sheet, skippedTabs, { rawTabs = null, overrides = null, byFileRow = false, batch = null, confirmedTabs = null } = {}) {
  const grid = rawTabs && JSON.stringify(rawTabs).length <= GRID_KEEP_BYTES ? { grid: { tabs: rawTabs, by_file_row: byFileRow } } : {};
  const tabsList = Array.isArray(confirmedTabs) && confirmedTabs.length ? { mapping_confirmed_tabs: [...new Set(confirmedTabs)] } : {};
  return { ...plan, rows: sheet.rows, columns: sheet.mapped, skipped: sheet.skipped || [], tabs: sheet.tabs, defaults: sheet.defaults, skipped_tabs: skippedTabs, ...grid, ...(overrides ? { overrides } : {}), ...(batch ? { batch } : {}), ...tabsList };
}

const SENSITIVE_GUESSED = new Set(["price_value", "owner_name", "owner_phone", "code", "currency"]);
const isInferred = (c) => c && (c.src === "content" || c.src === "shifted");
/** Sensitive columns inferred by content heuristics or header shifting on tabs not yet confirmed. */
function unconfirmedSensitiveCols(payload) {
  if (!payload || payload.source === "chat") return [];
  const confirmed = new Set(Array.isArray(payload.mapping_confirmed_tabs) ? payload.mapping_confirmed_tabs : []);
  const out = [];
  for (const t of Array.isArray(payload.tabs) ? payload.tabs : []) {
    if (confirmed.has(t.name)) continue;
    for (const c of t.cols || []) {
      if (c.k && isInferred(c) && SENSITIVE_GUESSED.has(c.k)) out.push({ tab: t.name, col: c });
    }
  }
  return out;
}

/** Validates optional multi-part batch metadata sent by ximport.js. */
function parseBatch(rawBatch) {
  if (!rawBatch || typeof rawBatch !== "object") return null;
  const id = String(rawBatch.id || "");
  const index = Number(rawBatch.index);
  const total = Number(rawBatch.total);
  if (!/^[0-9a-f-]{16,40}$/i.test(id)) return null;
  if (!Number.isInteger(index) || !Number.isInteger(total) || total < 2 || total > 20 || index < 1 || index > total) return null;
  return { id, index, total };
}

/** Loads sibling parts of a split Excel upload belonging to the same agency and broker. */
async function loadBatchParts(pool, broker, batchId) {
  if (!batchId) return [];
  const { rows } = await pool.query(
    `SELECT id, filename, status,
            ((result->'undone') IS NOT NULL AND (result->'undone') <> 'null'::jsonb AND (result->'undone') <> 'false'::jsonb) AS undone,
            jsonb_array_length(COALESCE(payload->'rows', '[]'::jsonb)) AS rows_count,
            (payload->'batch'->>'index')::int AS part_index,
            (payload->'batch'->>'total')::int AS part_total,
            payload->'counts' AS counts
     FROM web_imports
     WHERE agency_id = $1 AND broker_id = $2
       AND kind = 'excel'
       AND payload->'batch'->>'id' = $3
       AND expires_at > now()
     ORDER BY (payload->'batch'->>'index')::int ASC, created_at ASC`,
    [broker.agency_id, broker.id, batchId]
  );
  return rows;
}

/** Unified workspace card for multi-part large Excel uploads. */
function batchWorkspaceCard(imp, parts, lang) {
  const b = imp.payload?.batch;
  if (!b || !Array.isArray(parts) || !parts.length) return "";
  const total = b.total || parts.length;
  const byIdx = new Map(parts.map((p) => [Number(p.part_index), p]));
  const statusOf = (p) => {
    if (!p) return { tone: "warn", label: L(lang, "لسه مترفعش", "Missing / failed") };
    if (p.undone) return { tone: "warn", label: L(lang, "اتراجع عنه", "Undone") };
    if (p.status === "applied") return { tone: "ok", label: L(lang, "اتحفظ", "Saved") };
    if (p.status === "applying") return { tone: "", label: L(lang, "بيتحفظ…", "Saving…") };
    const c = p.counts || {};
    if (c.invalid || c.review) return { tone: "warn", label: L(lang, "محتاج مراجعة", "Needs review") };
    return { tone: "", label: L(lang, "مستني", "Pending") };
  };
  const nextPart = parts.find((p) => p.id !== imp.id && p.status !== "applied" && Number(p.part_index) > Number(b.index))
    || parts.find((p) => p.id !== imp.id && p.status !== "applied");
  const savedCount = parts.filter((p) => p.status === "applied" && !p.undone).length;
  return html`<section class="ui-card stack" data-import-batch="${b.id}">
  <div class="row between">
    <h2>${L(lang, `استيراد ملف كبير (${savedCount} من ${total} اتحفظوا)`, `Large file import (${savedCount} of ${total} saved)`)}</h2>
    ${nextPart ? Kit.button({ href: `/app/import/${nextPart.id}`, label: L(lang, `كمّل جزء ${nextPart.part_index}`, `Continue part ${nextPart.part_index}`), data: { "continue-batch": true } }) : ""}
  </div>
  <table class="mapping-preview"><thead><tr><th>${L(lang, "الجزء", "Part")}</th><th>${L(lang, "الصفوف", "Rows")}</th><th>${L(lang, "الحالة", "Status")}</th><th></th></tr></thead><tbody>
  ${Array.from({ length: total }, (_, i) => {
    const idx = i + 1;
    const p = byIdx.get(idx);
    const st = statusOf(p);
    const current = p && p.id === imp.id;
    return html`<tr data-batch-part="${idx}"${current ? raw(' aria-current="true"') : ""}>
      <td>${idx} / ${total}${current ? html` <span class="muted">(${L(lang, "مفتوح", "open")})</span>` : ""}</td>
      <td>${p ? p.rows_count : "—"}</td>
      <td>${Kit.tag({ tone: st.tone, text: st.label })}</td>
      <td>${p && !current ? Kit.button({ href: `/app/import/${p.id}`, label: L(lang, "افتح", "Open"), variant: "quiet", size: "sm" }) : ""}</td>
    </tr>`;
  })}
  </tbody></table>
</section>`;
}

/** A chat export uploaded as .txt → its text. */
async function chatText(file) {
  if (!file || isZip(file.buffer)) return "";
  return file.buffer.toString("utf8").slice(0, 5_000_000);
}

const KIND_LABEL = {
  review: ["راجع: نفس الكود أو وحدة شبيهة", "Check: same code or a similar unit"],
  new: ["جديدة · جاهزة للحفظ", "New · ready to save"],
  changed: ["متغيرة · جاهزة للحفظ", "Changed · ready to save"],
  unchanged: ["زي اللي في التطبيق", "Same as the app"],
  invalid: ["محتاجة تصليح", "Needs a fix"],
  forbidden: ["مش من حقك تعدلها", "Not yours to change"]
};

const APPLY_GRACE_MS = 2500; // how long Apply waits for a small import before showing the progress page
const PAGE_SIZE = 50;
const PAGED_FROM = 30; // Excel plans with more rows than this are shown one kind and one page at a time
const KIND_ORDER = ["invalid", "review", "new", "changed", "unchanged", "forbidden"];
const contactValue = (field, value) => /(?:^|\.)owner_phone$/.test(field) ? phoneLtr(value) : /(?:^|\.)owner_name$/.test(field) ? phoneOrText(value) : value;

const CELL_LABEL = {
  listing_type: ["بيع / إيجار", "Sale or rent"],
  compound: ["الكمبوند", "Compound"],
  bedrooms: ["الغرف", "Bedrooms"],
  price_value: ["السعر", "Price"],
  area_value: ["المساحة", "Area"],
  property_type: ["النوع", "Type"],
  code: ["الكود", "Code"],
  details_text: ["تفاصيل", "Details"],
  address: ["العنوان", "Address"],
  owner_name: ["المالك", "Owner"],
  owner_phone: ["تليفون المالك", "Owner phone"],
  notes: ["ملاحظات", "Notes"],
  description: ["الوصف", "Description"],
  land_area: ["مساحة الأرض", "Land area"],
  down_payment_value: ["المقدم", "Down payment"]
};

/** The line above the Save button of a chat review (chatreview.js writes the same words again as the ticks change). */
function summaryLine(lang, n, a, b, m, x, y, z) {
  return L(lang, `هيتحفظ ${n} وحدة (${a} جديدة، ${b} متعدلة) · هيتساب ${m} (أخطاء ${x}، مفيش تغيير ${y}، متجاهلة ${z})`, `Will save ${n} units (${a} new, ${b} updated) · skipping ${m} (errors ${x}, unchanged ${y}, discarded ${z})`);
}

/** What a review page shows: the units left after Discard and "already imported", their kinds, and the rows of the page asked for. */
function viewOf(imp, query = {}) {
  const applied = imp.status !== "ready";
  const chat = imp.payload.source === "chat";
  // Units the person threw away (Discard) are not shown and never saved; they are listed in one bar with a Restore.
  const gone = new Set((imp.payload.discarded || []).map(Number));
  // What the agency decided about these posts in an earlier import of the same chat (services/chatDecisions.js): posts saved before are
  // hidden unless asked for, posts discarded before start in the discarded bar, posts found unchanged before start unticked.
  const remembered = chat ? imp.payload.remembered || {} : {};
  const showSaved = query.show_saved === "1";
  const savedBefore = chat && !applied ? imp.payload.items.filter((i) => remembered[i.row] === "saved" && !gone.has(i.row)).map((i) => i.row) : [];
  const hiddenSaved = new Set(showSaved ? [] : savedBefore);
  const items = imp.payload.items.filter((i) => !gone.has(i.row) && !hiddenSaved.has(i.row));
  const counts = items.reduce((acc, i) => ({ ...acc, [i.kind]: (acc[i.kind] || 0) + 1 }), {});
  // A chat plan is at most 40 posts: every kind on one page, so the "will save" line counts the whole plan.
  const paged = !chat && items.length > PAGED_FROM;
  // "Hide unchanged": units the file says nothing new about are left out of the list (still counted in the lines above); never when they are all there is.
  const hideSame = query.hide_unchanged === "1" && KIND_ORDER.some((k) => k !== "unchanged" && counts[k]);
  const kinds = KIND_ORDER.filter((k) => counts[k] && !(hideSame && k === "unchanged"));
  const kind = paged ? (kinds.includes(query.kind) ? query.kind : counts.review ? "review" : counts.invalid ? "invalid" : kinds[0]) : null;
  const tab = !chat && query.tab ? String(query.tab) : null; // a tab chip also filters a small file (X04)
  const shown = paged ? items.filter((i) => i.kind === kind && (!tab || i.tab === tab)) : tab ? items.filter((i) => i.tab === tab) : items;
  const pages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  const page = Math.min(pages, Math.max(1, Number(query.page) || 1));
  const slice = paged ? shown.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE) : shown;
  return { applied, chat, gone, remembered, showSaved, hideSame, savedBefore, items, counts, paged, kinds, kind, tab, shown, pages, page, slice };
}

/** The place chip of each row on the page, worked out once per distinct compound (not for every row of a 5000-row sheet). */
async function placesOf(pool, imp, lang, query) {
  const PlaceSuggest = require("../../services/placeSuggest");
  const onPage = new Set(viewOf(imp, query).slice.map((i) => i.row));
  const byCompound = new Map();
  const places = new Map();
  for (const r of imp.payload.rows || []) {
    if (!r.cells?.compound || !onPage.has(r.rowNumber)) continue;
    const name = String(r.cells.compound);
    if (!byCompound.has(name)) byCompound.set(name, await PlaceSuggest.placeChip(pool, { compound: r.cells.compound }, lang).catch(() => null));
    places.set(r.rowNumber, byCompound.get(name));
  }
  return places;
}

const SKIP_WHY = {
  hidden: ["مخفي", "hidden"],
  too_big: ["كبير أوي", "too big"],
  missing: ["مش موجود في الملف", "not found in the file"],
  empty: ["فاضي", "empty"],
  no_columns: ["مفيش أعمدة معروفة", "no known columns"],
  cols_cut: ["أكتر من 80 عمود — الأعمدة الزيادة اتسابت", "more than 80 columns — extra columns were skipped"]
};
/** The tabs of the file that were not read, with why: [{ name, reason }] from the browser's read and the mapping. */
const tabsNotRead = (payload) => (Array.isArray(payload.skipped_tabs) ? payload.skipped_tabs : []);

/** The inside of one unit's Edit window (the form): used in the page for chat units and sent on request for Excel rows. */
function editDialogForm(imp, i, cells, lang, extra, { chat = false, missing = [], original = "" } = {}) {
  return html`<form method="post" action="/app/import/${imp.id}/edit/${i.row}" id="edit-${i.row}" class="stack" data-unit-edit-form>
  <input type="hidden" name="_csrf" value="${extra.csrf || ""}">
  <h2>${icon("edit", 18)} ${L(lang, "تعديل الوحدة قبل الحفظ", "Edit the unit before saving")} <span class="muted">${chat ? L(lang, "بوست", "Post") : L(lang, "صف", "Row")} ${chat ? i.row : i.sheet_row || i.row}</span></h2>
  ${i.kind === "invalid" && i.reasons?.length ? html`<div class="uc-alert" role="alert">${icon("stop", 16)} ${i.reasons.join(" · ")}</div>` : ""}
  ${chat ? original : ""}
  ${importEditor({ cells, areas: extra.areas || [], place: (extra.places || new Map()).get(i.row) || null, lang, missing })}
  <div class="row">${Kit.button({ label: L(lang, "احفظ التعديل وراجع تاني", "Save the edit and review again") })}${Kit.button({ label: L(lang, "إغلاق", "Close"), type: "button", variant: "quiet", data: { "edit-close": true } })}</div>
</form>`;
}

function excelPlanPage(imp, lang, query = {}, extra = {}) {
  const { rows: sheetRows, columns, tabs: tabInfos, defaults } = imp.payload;
  const { applied, chat, gone, remembered, showSaved, hideSame, savedBefore, items, counts, paged, kinds, kind, tab, shown, pages, page, slice } = viewOf(imp, query);
  const doneRows = Imports.appliedRows(imp);
  if (imp.status === "applying") return applyingCard(imp, lang);
  const href = (o) => `/app/import/${imp.id}?${new URLSearchParams(Object.entries({ kind, tab, page: 1, hide_unchanged: hideSame ? "1" : null, ...o }).filter(([, v]) => v !== null && v !== undefined)).toString()}`;
  const where = (i) => (i.tab ? `${i.tab} · ${L(lang, "صف", "row")} ${i.sheet_row}` : `${L(lang, "صف", "Row")} ${i.row}`);
  const section = (k, body) => {
    const rows = slice.filter((i) => i.kind === k);
    if (!rows.length || (hideSame && k === "unchanged")) return "";
    const n = paged ? shown.length : rows.length;
    // What will change: closed (open on its own tab) so the changed rows are not a wall; the diff download sits inside.
    if (k === "changed" && !chat) {
      return html`<details class="ui-card" data-kind="changed"${paged ? raw(" open") : ""}><summary>${icon("edit", 16)} ${L(lang, `اللي هيتغير (${n})`, `What will change (${n})`)}</summary>${extra.dataEntry ? "" : html`<p class="row" data-diff-download>${Kit.button({ href: `/app/import/${imp.id}/diff.xlsx`, label: L(lang, "نزّل التغييرات إكسيل", "Download the changes as Excel"), variant: "quiet", icon: "import", attrs: { download: true } })}</p>`}${body(rows)}</details>`;
    }
    return html`<section class="ui-card" id="kind-${k}" data-kind="${k}"><h2>${L(lang, KIND_LABEL[k][0], KIND_LABEL[k][1])} (${n})</h2>${body(rows)}</section>`;
  };
  const notesOf = (i) => (i.notes?.length ? html`<div class="warn muted" data-notes="${i.row}">${i.notes.join(" · ")}</div>` : "");
  // Editing is per row: a small form outside the apply form (forms cannot nest), its inputs joined by the form attribute.
  const canEdit = !applied && Array.isArray(sheetRows) && Array.isArray(columns) && columns.length > 0;
  // The structured Edit window (place search with suggestions and chips, dropdowns) is used for chat units and, when the page was given
  // the approved areas, for Excel rows too, so a compound is picked from the list instead of typed.
  const structured = canEdit && (chat || Array.isArray(extra.areas));
  const cellsOf = new Map((sheetRows || []).filter((r) => slice.some((i) => i.row === r.rowNumber)).map((r) => [r.rowNumber, r.cells]));
  const labelOf = (k) => (CELL_LABEL[k] || Edits.FIELD_LABELS[k] || [k, k])[lang === "en" ? 1 : 0];
  // Which unit a problem row is: type · compound · price · area, from the row's own cells.
  const unitLine = (i) => {
    const c = cellsOf.get(i.row) || {};
    const areaStr = c.area_value ? (/(م²|متر|م\b|m²|m2|sqm|m\b)/i.test(String(c.area_value)) ? String(c.area_value) : `${c.area_value} ${L(lang, "م²", "m²")}`) : "";
    const line = [c.property_type, c.compound, c.price_value, areaStr].filter((x) => x !== undefined && x !== null && String(x).trim() !== "").join(" · ");
    return line ? html`<div class="muted" data-row-line="${i.row}">${line}</div>` : "";
  };
  const field = (i, k) => {
    const v = cellsOf.get(i.row)?.[k] ?? "";
    if (k === "listing_type") {
      return html`<label>${labelOf(k)}<select form="edit-${i.row}" name="c_${k}"><option value=""></option><option value="rent"${v === "rent" ? raw(" selected") : ""}>${L(lang, "إيجار", "Rent")}</option><option value="sale"${v === "sale" ? raw(" selected") : ""}>${L(lang, "بيع", "Sale")}</option></select></label>`;
    }
    return html`<label>${labelOf(k)}<input form="edit-${i.row}" name="c_${k}" value="${v}" maxlength="600"></label>`;
  };
  const editor = (i) => {
    if (!canEdit || doneRows.has(i.row)) return "";
    // A sample row gets no Fix button; a real problem row gets a plain Fix button.
    const open = i.sample ? "" : i.kind === "invalid" ? html`${Kit.button({ label: L(lang, "صلّح الصف ده", "Fix this row"), type: "button", size: "sm", icon: "edit", data: { "edit-open": i.row, fix: true } })}` : html`${Kit.button({ label: L(lang, "تعديل", "Edit"), type: "button", variant: "quiet", icon: "edit", data: { "edit-open": i.row } })}`;
    if (structured) return open;
    const fields = [...new Set([...(i.needs || []), ...columns])];
    // What the row is missing comes first and the form opens on it; the other columns follow.
    // An edit window per unit: opens over the page, saves the unit's fields and plans the import again. The current
    // photo choices are not touched by the edit (they are re-read from the page, ticked as before the reload).
    return html`${open}
  <dialog class="edit-dialog" data-edit-dialog="${i.row}"><div class="stack">
  <h2>${icon("edit", 16)} ${L(lang, "تعديل الوحدة قبل الحفظ", "Edit the unit before saving")}</h2>
  ${fields.map((k) => field(i, k))}
  <div class="row">${Kit.button({ label: L(lang, "احفظ التعديل وراجع تاني", "Save the edit and review again"), attrs: { form: `edit-${i.row}` } })}${Kit.button({ label: L(lang, "إغلاق", "Close"), type: "button", variant: "quiet", data: { "edit-close": true } })}</div></div></dialog>`;
  };
  // A chat unit's Edit window: the standard unit controls (place search, chips, dropdowns). It is its own form, outside the apply form.
  // The message as it was sent, to compare with what was read (the plan keeps the whole post; older plans keep the first 600 letters).
  // `orig` is the message exactly as written (Arabic digits, blank lines); `text` is the cleaned copy the reader used.
  const originalOf = (i) => { const p = (imp.payload.posts || [])[i.row - 1] || {}; return String(p.orig || p.text || (cellsOf.get(i.row) || {}).description || "").trim(); };
  const originalBox = (i, open) => {
    const text = originalOf(i);
    return text ? html`<details class="ie-original" data-original="${i.row}"${open ? raw(" open") : ""}><summary>${icon("chat", 16)} ${L(lang, "الرسالة الأصلية", "Original message")}</summary><p dir="auto">${text}</p></details>` : "";
  };
  // A chat unit's window is in the page. An Excel row's window is fetched when its button is pressed (editDialogForm below): 50 rows
  // of windows made every tab and page change render and send half a megabyte nobody had asked for.
  const chatDialogs = structured
    ? slice.filter((i) => ["new", "changed", "invalid", "review"].includes(i.kind)).map((i) => {
        if (!chat) return html`<dialog class="edit-dialog" data-edit-dialog="${i.row}" data-dialog-src="/app/import/${imp.id}/dialog/${i.row}"></dialog>`;
        const cells = cellsOf.get(i.row) || {};
        const missing = i.kind === "invalid" ? [...new Set([...(i.needs || []), ...Imports.missingCells(cells, lang)])] : [];
        return html`<dialog class="edit-dialog" data-edit-dialog="${i.row}">${editDialogForm(imp, i, cells, lang, extra, { chat, missing, original: originalBox(i, true) })}</dialog>`;
      })
    : "";
  const editForms = canEdit && !structured
    ? slice.filter((i) => ["new", "changed", "invalid", "review"].includes(i.kind)).map((i) => html`<form method="post" action="/app/import/${imp.id}/edit/${i.row}" id="edit-${i.row}"></form>`)
    : "";
  const MAXP = 15;
  // Move one photo to the unit before / after this one in the chat (the choices of both units are kept by chatreview.js).
  const moveToUnit = (i, k) => {
    const at = movable.indexOf(i.row);
    const btn = (dir, to, icon, label) => (to === undefined ? "" : html`${Kit.button({ label: icon, formaction: `/app/import/${imp.id}/photo-move`, name: "move", value: `${i.row}:${k}:${dir}`, variant: "quiet", size: "sm", data: { "photo-move": true }, attrs: { formmethod: "post", title: label, "aria-label": label } })}`);
    return html`<span class="row move-unit">${btn("prev", movable[at - 1], "↑", L(lang, `انقلها لبوست ${movable[at - 1]}`, `Move to post ${movable[at - 1]}`))}${btn("next", movable[at + 1], "↓", L(lang, `انقلها لبوست ${movable[at + 1]}`, `Move to post ${movable[at + 1]}`))}</span>`;
  };
  // A chat post's photos: tick the ones to keep, and (for a unit that will be updated) the ones it has to remove, up to 15.
  const photosOf = (i) => {
    if (!chat) return "";
    const mine = (imp.payload.photos || {})[String(i.row)] || [];
    const target = i.merge?.listing_id || i.listing_id || null;
    const have = (target && extra.existing?.get(target)) || [];
    if (!mine.length && !have.length) return "";
    const slots = Math.max(0, MAXP - have.length);
    // What the person ticked and the order they put the photos in survive an edit of the unit's fields (kept in the plan).
    const choice = (imp.payload.choices || {})[String(i.row)] || null;
    const order = [...new Set([...(choice?.order || []).filter((k) => k < mine.length), ...mine.map((_, k) => k)])];
    const isOn = (k, pos) => (choice ? choice.keep.includes(k) : pos < slots);
    return html`<div class="stack" data-photo-pick="${i.row}" data-max="${MAXP}" data-have="${have.length}">
  <input type="hidden" name="picked_${i.row}" value="1" form="apply-form">
  <p>${icon("photos", 16)} ${L(lang, `${mine.length} صورة جديدة${have.length ? ` · الوحدة فيها ${have.length}` : ""} (الحد 15)`, `${mine.length} new photos${have.length ? ` · the unit has ${have.length}` : ""} (max 15)`)}</p>
  <p class="muted">${L(lang, "اسحب الصورة أو استخدم الأسهم لترتيبها: الأولى هي صورة الغلاف. علّم اللي تتحفظ (لحد 15).", "Drag a photo or use the arrows to order them: the first is the cover. Tick the ones to keep (up to 15).")}</p>
  <ol class="photo-order photo-grid" data-sortable>${order.map((k, pos) => html`<li draggable="true"><label class="thumb"><input type="checkbox" form="apply-form" name="keep_${i.row}" value="${k}"${isOn(k, pos) ? raw(" checked") : ""}><img src="${mine[k].url}" alt="" width="96" height="96" loading="lazy">${mine[k].same_as ? html`<span class="warn">${icon("warn", 16)} ${mine[k].same_as}</span>` : ""}</label>${moveToUnit(i, k)}<span class="row move">${Kit.button({ label: lang === "en" ? "‹" : "›", type: "button", variant: "quiet", size: "sm", data: { move: "up" }, attrs: { "aria-label": L(lang, "قبل", "Earlier") } })}${Kit.button({ label: lang === "en" ? "›" : "‹", type: "button", variant: "quiet", size: "sm", data: { move: "down" }, attrs: { "aria-label": L(lang, "بعد", "Later") } })}</span></li>`)}</ol>
  ${have.length ? html`<details><summary>${L(lang, "صور الوحدة الحالية: علّم اللي تتشال", "The unit's current photos: tick the ones to remove")}</summary><div class="row thumbs">${have.map((x) => html`<label class="thumb"><input type="checkbox" form="apply-form" name="drop_${i.row}" value="${x.id}"${choice?.drop?.includes(x.id) ? raw(" checked") : ""}><img src="${x.url}" alt="" width="64" height="64" loading="lazy"><span class="muted">${L(lang, "شيل", "Remove")}</span></label>`)}</div></details>` : ""}
</div>`;
  };
  // A row an earlier Apply already saved shows a tick and is not sent again; every checkbox says which row it is for.
  const box = (i, on = true) =>
    applied ? "" : doneRows.has(i.row) ? html`<span class="ui-pill ok" role="img" data-row-saved="${i.row}" aria-label="${L(lang, "اتسجلت", "Saved")}">${icon("check", 14)}</span>` : html`<input type="checkbox" name="rows" value="${i.row}" aria-label="${where(i)}"${on ? raw(" checked") : ""}>`;

  // ---- WhatsApp posts: one organised card per unit ----------------------------------------------------------------
  // The rows a photo can be moved between: the post before and after it in the chat (units that will be saved or fixed).
  const movable = items.filter((i) => ["new", "changed", "review", "invalid"].includes(i.kind)).map((i) => i.row).sort((a, b) => a - b);
  const MANDATORY = ["listing_type", "property_type", "compound", "price_value", "area_value", "owner_phone"];
  const UC_GROUPS = [
    { t: ["الوحدة", "Unit"], keys: ["listing_type", "property_type", "compound", "district", "address"] },
    { t: ["السعر والمساحة", "Price and size"], keys: ["price_value", "area_value", "bedrooms", "bathrooms", "floor", "finishing", "delivery"] },
    { t: ["الدفع", "Payment"], keys: ["down_payment_value", "remaining_amount", "installment_value", "installment_frequency"] },
    { t: ["تواصل وملاحظات", "Contact and notes"], keys: ["owner_name", "owner_phone", "features", "notes"] }
  ];
  const UC_LABEL = { district: ["المنطقة", "District"], floor: ["الدور", "Floor"], finishing: ["التشطيب", "Finishing"], delivery: ["التسليم", "Delivery"], bathrooms: ["الحمامات", "Bathrooms"], remaining_amount: ["المتبقي", "Remaining"], installment_value: ["القسط", "Installment"], installment_frequency: ["نظام القسط", "Frequency"], features: ["المميزات", "Features"] };
  const ucLabel = (k) => (UC_LABEL[k] || CELL_LABEL[k] || Edits.FIELD_LABELS[k] || [k, k])[lang === "en" ? 1 : 0];
  const ucValue = (k, v) => (k === "listing_type" ? (v === "rent" ? L(lang, "إيجار", "Rent") : v === "sale" ? L(lang, "بيع", "Sale") : v) : contactValue(k, v));
  // Discard: this unit is thrown out of the review (kept in the plan, never saved, brought back from the bar above the list).
  const discardBtn = (i) => (chat && !applied ? html`${Kit.button({ label: L(lang, "استبعد", "Leave out"), formaction: `/app/import/${imp.id}/discard`, name: "row", value: i.row, variant: "quiet", size: "sm", data: { discard: i.row }, attrs: { formmethod: "post" } })}` : "");
  const chatCard = (i) => {
    const cells = cellsOf.get(i.row) || {};
    const bad = i.kind === "invalid";
    const missing = new Set(bad ? [...(i.needs || []), ...Imports.missingCells(cells, lang)] : []);
    const post = (imp.payload.posts || [])[i.row - 1] || {};
    const title = [cells.property_type, ucValue("listing_type", cells.listing_type), cells.compound].filter(Boolean).join(" · ");
    const known = new Set(UC_GROUPS.flatMap((g) => g.keys).concat("code"));
    const groups = [...UC_GROUPS, { t: ["تانية", "Other"], keys: Object.keys(cells).filter((k) => !known.has(k)) }]
      .map((g) => ({ ...g, keys: g.keys.filter((k) => MANDATORY.includes(k) || missing.has(k) || String(cells[k] ?? "").trim() !== "") }))
      .filter((g) => g.keys.length);
    const kindChip = L(lang, KIND_LABEL[i.kind][0], KIND_LABEL[i.kind][1]);
    return html`<article class="unit-card${bad ? " is-bad" : ""}" data-row="${i.row}" data-card-kind="${i.kind}">
  <header class="uc-head">
    ${applied ? "" : bad || i.kind === "forbidden" ? html`<input type="checkbox" disabled aria-label="${L(lang, "مش هتتضاف قبل ما تكمل البيانات", "Cannot be added until the details are completed")}" title="${L(lang, "مش هتتضاف قبل ما تكمل البيانات", "Cannot be added until the details are completed")}">` : box(i, (i.kind === "new" || i.kind === "changed") && remembered[i.row] !== "unchanged")}
    <div class="uc-title"><strong>${title || L(lang, "وحدة من غير بيانات", "Unit with no details")}</strong>
      <span class="muted">${L(lang, "بوست", "Post")} ${i.row}${post.sender ? html` · ${/^[+\d\s().-]+$/.test(post.sender) ? phoneLtr(post.sender) : post.sender}` : ""}${post.at ? ` · ${post.at}` : ""}</span></div>
    <span class="ui-pill${bad ? " bad" : ""}">${kindChip}</span>
    <span class="uc-code${missing.has("code") ? " missing" : ""}">${i.code || L(lang, "(كود تلقائي)", "(auto code)")}</span>
  </header>
  ${bad ? html`<div class="uc-alert" role="alert" data-missing="${[...missing].join(",")}">${icon("stop", 16)} <strong>${L(lang, "مش هتتضاف قبل ما تكمل البيانات", "Will not be added until the details are completed")}</strong>${i.reasons?.length ? html`<ul>${i.reasons.map((r) => html`<li>${r}</li>`)}</ul>` : ""}</div>` : ""}
  <div class="uc-body">${groups.map((g) => html`<section class="uc-group"><h3>${L(lang, g.t[0], g.t[1])}</h3><dl class="uc-grid">${g.keys.map((k) => {
    const v = String(cells[k] ?? "").trim();
    const miss = missing.has(k) && !v;
    const wrong = missing.has(k) && v;
    return html`<div class="uc-field${miss || wrong ? " missing" : ""}" data-field="${k}"><dt>${ucLabel(k)}</dt><dd>${miss ? html`${L(lang, "ناقص", "Missing")}` : wrong ? html`${ucValue(k, v)}` : ucValue(k, v)}</dd></div>`;
  })}</dl></section>`)}</div>
  ${originalBox(i, false)}
  ${i.kind === "new" && i.warnings?.length ? html`<div class="warn muted">${i.warnings.join(" · ")}</div>` : ""}
  ${i.kind === "changed" ? html`<details open><summary>${L(lang, "هيتغير في الوحدة الحالية", "Changes to the current unit")}</summary><ul class="diff">${i.changes.map((c) => html`<li data-change="${c.field}">${c.label}: <del>${contactValue(c.field, c.from)}</del> ${L(lang, "←", "→")} <ins>${contactValue(c.field, c.to)}</ins></li>`)}</ul></details>` : ""}
  ${i.kind === "review"
    ? html`<div class="stack" data-review-note><p class="muted" data-not-ticked>${L(lang, "مش متعلّمة: اختار تدمجها ولا تضيفها بكود جديد وبعدين علّمها.", "Not ticked: choose merge or a new code, then tick it.")}</p><p class="warn">${i.code_taken ? L(lang, `الكود ${i.merge.code} موجود على وحدة تانية:`, `The code ${i.merge.code} is already on another unit:`) : L(lang, `شكلها نفس الوحدة ${i.dup_code}:`, `Looks like the same unit as ${i.dup_code}:`)} <span class="muted">${i.existing_line}</span></p>
    ${i.merge.changes.length ? html`<details><summary>${L(lang, "لو دمجتها، هيتغير:", "If merged, this changes:")}</summary><ul class="diff">${i.merge.changes.map((c) => html`<li data-change="${c.field}">${c.label}: <del>${contactValue(c.field, c.from)}</del> ${L(lang, "←", "→")} <ins>${contactValue(c.field, c.to)}</ins></li>`)}</ul></details>` : ""}
    <div class="row"><select name="res_${i.row}" form="apply-form" aria-label="${L(lang, "اختار", "Choose")}"><option value="new">${L(lang, "ضيفها كوحدة جديدة بكود جديد", "Add as a new unit with a new code")}</option><option value="merge">${L(lang, `ادمجها في ${i.merge.code} (تحديث وإضافة صور)`, `Merge into ${i.merge.code} (update and add photos)`)}</option></select>
    <input name="code_${i.row}" form="apply-form" aria-label="${L(lang, "كود جديد (سيبه فاضي = تلقائي)", "New code (empty = automatic)")}" placeholder="${L(lang, "كود جديد (سيبه فاضي = تلقائي)", "New code (empty = automatic)")}" maxlength="30"></div></div>`
    : ""}
  ${notesOf(i)}${photosOf(i)}
  <footer class="uc-foot">${editor(i)}${discardBtn(i)}</footer>
</article>`;
  };
  const chatList = (rows) => html`<div class="uc-list">${rows.map(chatCard)}</div>`;

  // Fix-many-rows-at-once (and the failed-rows download) are manager tools: data entry gets the plain review.
  const stats = !applied && sheetRows && !extra.dataEntry ? extra.stats || Imports.batchStats(imp.payload) : null;
  const batch =
    stats && (stats.no_type || stats.several_prices || stats.dollars || stats.unknown_types.length || stats.status_hints.length || Object.keys(stats.remembered).length)
      ? html`<section class="ui-card stack" data-batch>
  <h2>${L(lang, "تعديل جماعي", "Fix many rows at once")}</h2>
  ${stats.no_type
    ? html`<form method="post" action="/app/import/${imp.id}/batch" class="stack" data-batch-form="listing_type"><input type="hidden" name="action" value="listing_type">
    <p>${L(lang, `${stats.no_type} صف من غير بيع أو إيجار.`, `${stats.no_type} rows have no sale or rent.`)}${defaults?.file_type ? html` <span class="muted">${L(lang, "الملف اسمه بيقول", "The file name says")} ${defaults.file_type === "rent" ? L(lang, "إيجار", "rent") : L(lang, "بيع", "sale")}.</span>` : ""}</p>
    <div class="row">${Kit.button({ label: L(lang, "كلهم إيجار", "All rent"), name: "value", value: "rent", variant: "quiet" })}${Kit.button({ label: L(lang, "كلهم بيع", "All sale"), name: "value", value: "sale", variant: "quiet" })}</div></form>`
    : ""}
  ${stats.several_prices
    ? html`<form method="post" action="/app/import/${imp.id}/batch" class="stack" data-batch-form="price_pick"><input type="hidden" name="action" value="price_pick">
    <p>${L(lang, `${stats.several_prices} صف فيهم أكتر من سعر في الخانة (طويل ومدة قصيرة ويومي).`, `${stats.several_prices} rows list several prices in one cell (long term, short term, daily).`)}</p>
    <div class="row">${Kit.button({ label: L(lang, `خد السعر الطويل أو الشهري (${stats.price_pick_ok.long} صف)`, `Use the long-term or monthly price (${stats.price_pick_ok.long} rows)`), name: "value", value: "long", variant: stats.remembered.price_pick === "long" ? "main" : "quiet", data: stats.remembered.price_pick === "long" ? { remembered: "price_pick" } : undefined })}${Kit.button({ label: L(lang, `خد أول سعر (${stats.price_pick_ok.first} صف)`, `Use the first price (${stats.price_pick_ok.first} rows)`), name: "value", value: "first", variant: stats.remembered.price_pick === "first" ? "main" : "quiet", data: stats.remembered.price_pick === "first" ? { remembered: "price_pick" } : undefined })}</div>
    <p class="muted">${L(lang, "السعر اليومي مبيتاخدش أبداً، والنص الأصلي بيتحفظ في الملاحظات.", "A daily price is never used; the original text is kept in the notes.")}</p></form>`
    : ""}
  ${stats.unknown_types.length
    ? html`<div class="stack" data-batch-form="type_map"><p>${L(lang, "كلمات في عمود النوع مش معروفة. مش كلها كمبوند أو نوع وحدة: اختار الخانة اللي تروحلها كل كلمة وقيمتها، وتتطبق على كل الصفوف:", "Words in the type column the app does not know. Not every word is a compound or a unit type: pick the field each one belongs to and its value, and it applies to every row:")}</p>
    ${stats.unknown_types.map((u, n) => {
      const place = (extra.typePlaces || {})[u.value] || null;
      const remembered = Imports.parseWordChoice((stats.remembered.types || {})[u.value]);
      const sug = remembered || Imports.suggestWordField(u.value, place);
      const fieldNames = { type: ["نوع الوحدة", "Unit type"], compound: ["كمبوند / مكان", "Compound / place"], floor: ["الدور", "Floor"], finishing: ["التشطيب", "Finishing"], furnishing: ["الفرش", "Furnishing"], features: ["مميزات", "Features"], notes: ["ملاحظات (يتحفظ في الملاحظات)", "Notes (kept in the notes)"], ignore: ["تجاهله", "Ignore it"] };
      const chosen = sug.field;
      const mem = remembered ? " data-remembered" : ""; // an earlier choice shows as a pre-selected suggestion, never applied on its own
      const val = (f) => (chosen === f ? sug.payload : "");
      return html`<form method="post" action="/app/import/${imp.id}/batch" class="stack" data-type-word="${u.value}" data-word-form><input type="hidden" name="action" value="type_map"><input type="hidden" name="from" value="${u.value}">
      <div class="row"><strong>${u.value}</strong> <span class="muted">×${u.count}</span>${place ? html` ${Kit.tag({ tone: "ok", text: `${L(lang, "كمبوند أو منطقة معروفة", "A known compound or area")}: ${place}`, icon: "pin", data: { "place-match": place } })}` : ""}</div>
      <div class="row">
      <label>${L(lang, "الخانة", "Field")}<select name="field" data-word-field aria-label="${u.value}">${Imports.WORD_FIELDS.map((f) => html`<option value="${f}"${chosen === f ? raw(" selected" + mem) : ""}>${L(lang, fieldNames[f][0], fieldNames[f][1])}</option>`)}</select></label>
      <label data-word-val="type">${L(lang, "النوع", "Type")}<select name="v_type">${Imports.TYPE_KEYS.map((k) => html`<option value="${k}"${val("type") === k ? raw(" selected" + mem) : ""}>${(Describe.TYPE_LABELS[k] || [k, k])[lang === "en" ? 1 : 0]}</option>`)}</select></label>
      <label data-word-val="compound">${L(lang, "الكمبوند (ابحث واختار)", "Compound (search and pick)")}<input name="v_compound" list="wp-${n}" value="${val("compound") || place || u.value}" autocomplete="off" data-place-search maxlength="120"><datalist id="wp-${n}"></datalist></label>
      <label data-word-val="floor">${L(lang, "الدور (0 = أرضي)", "Floor (0 = ground)")}<input name="v_floor" value="${val("floor")}" maxlength="20" inputmode="numeric"></label>
      <label data-word-val="finishing">${L(lang, "التشطيب", "Finishing")}<select name="v_finishing">${Imports.FINISHING_KEYS.map((k) => html`<option value="${k}"${val("finishing") === k ? raw(" selected" + mem) : ""}>${(Describe.FINISHING_LABELS[k] || [k, k])[lang === "en" ? 1 : 0]}</option>`)}</select></label>
      <label data-word-val="furnishing">${L(lang, "الفرش", "Furnishing")}<select name="v_furnishing">${Imports.FURNISHING_KEYS.map((k) => html`<option value="${k}"${val("furnishing") === k ? raw(" selected" + mem) : ""}>${(Describe.FURNISHING_LABELS[k] || [k, k])[lang === "en" ? 1 : 0]}</option>`)}</select></label>
      <label data-word-val="features">${L(lang, "الميزة", "Feature")}<input name="v_features" value="${val("features") || u.value}" maxlength="120"></label>
      ${Kit.button({ label: L(lang, `طبّق على ${u.count} صف`, `Apply to ${u.count} rows`) })}</div></form>`;
    })}</div>`
    : ""}
  ${stats.status_hints.length
    ? html`<form method="post" action="/app/import/${imp.id}/batch" class="stack" data-batch-form="status_words"><input type="hidden" name="action" value="status_words">
    <p>${L(lang, `ملاحظات ${stats.status_hints.reduce((n, h) => n + h.count, 0)} صف بتقول إن الوحدة اتأجرت أو اتباعت أو مش متاحة (${stats.status_hints.map((h) => `${h.count} ${h.status === "sold" ? "اتأجرت/اتباعت" : "مش متاحة"}`).join("، ")}). نسجلهم بالحالة دي؟`, `${stats.status_hints.reduce((n, h) => n + h.count, 0)} rows say in their notes the unit is rented, sold or not available (${stats.status_hints.map((h) => `${h.count} ${h.status === "sold" ? "rented or sold" : "not available"}`).join(", ")}). Save them with that status?`)}</p>
    <div class="row">${Kit.button({ label: L(lang, "أيوه، سجلهم بالحالة", "Yes, save them with that status"), name: "value", value: "yes" })}${Kit.button({ label: L(lang, "لا، سيبهم متاحين", "No, leave them available"), name: "value", value: "no", variant: "quiet" })}</div>
    <p class="muted"${stats.remembered.status_words !== undefined ? raw(' data-remembered="status"') : ""}>${stats.remembered.status_words !== undefined ? L(lang, `المرة اللي فاتت اخترت: ${stats.remembered.status_words ? "أيوه" : "لا"}. بنسألك كل مرة.`, `Last time you chose: ${stats.remembered.status_words ? "yes" : "no"}. We still ask each time.`) : L(lang, "إجابتك بتتحفظ كاقتراح للمرة الجاية.", "Your answer is kept as a suggestion for the next upload.")}</p></form>`
    : ""}
  ${Object.keys(stats.remembered).length
    ? html`<form method="post" action="/app/import/${imp.id}/batch" class="stack" data-prefs-used><input type="hidden" name="action" value="forget_prefs">
    <p class="muted">${L(lang, "اختياراتك القديمة ظاهرة كاقتراحات متحددة مسبقاً. مفيش حاجة بتتطبق من غير ما تدوس.", "Your earlier choices appear as pre-selected suggestions. Nothing is applied until you press a button.")}</p>
    ${Kit.button({ label: L(lang, "امسح إجاباتي المحفوظة", "Reset my saved answers"), variant: "quiet" })}</form>`
    : ""}
  ${stats.dollars
    ? html`<p data-usd-info>${L(lang, `${stats.dollars} صف بالدولار. بيتسجلوا بالدولار من غير تحويل، والبحث بيحولهم بسعر الشركة.`, `${stats.dollars} rows are priced in dollars. They are saved in dollars, not converted; search converts them at the agency rate.`)}</p>`
    : ""}
</section>`
      : "";

  // Kinds as tabs across the top of a long list: one kind at a time, always in view while scrolling.
  const kindNav = paged
    ? html`<nav class="kind-tabs" aria-label="${L(lang, "الأنواع", "Kinds")}" data-kind-nav data-counts>${kinds.map((k) => html`<a class="kind-tab${k === kind ? " on" : ""}" href="${href({ kind: k, tab })}" data-kind-link="${k}"${k === kind ? raw(' aria-current="page"') : ""}>${L(lang, KIND_LABEL[k][0], KIND_LABEL[k][1])}<span class="kind-count">${paged && k === kind && tab ? shown.length : counts[k]}</span></a>`)}</nav>`
    : "";
  const tabsNav =
    !chat && Array.isArray(tabInfos) && tabInfos.length > 1
      ? (() => {
          const per = new Map();
          for (const i of items) if (i.tab) per.set(i.tab, { n: (per.get(i.tab)?.n || 0) + 1, bad: (per.get(i.tab)?.bad || 0) + (i.kind === "invalid" ? 1 : 0) });
          return html`<details class="ui-card" data-tabs${tab ? raw(" open") : ""}><summary>${icon("folder", 16)} ${L(lang, `${tabInfos.filter((t) => t.rows).length} تاب في الملف`, `${tabInfos.filter((t) => t.rows).length} tabs in the file`)}${tab ? html` · <strong>${tab}</strong>` : ""}</summary>
  <p class="row wrap">${Kit.chip({ text: L(lang, "الكل", "All"), href: href({ tab: null }), current: !tab, cls: !tab ? "on" : "" })}${[...per.entries()].map(([name, c]) => Kit.chip({ text: `${name} ${c.n}${c.bad ? ` (${c.bad})` : ""}`, href: href({ tab: name }), current: tab === name, cls: tab === name ? "on" : "", data: { "tab-link": true } }))}</p></details>`;
        })()
      : "";
  const pager =
    paged && pages > 1
      ? Kit.pager({ page, pages, lang, link: (n) => href({ page: n }) })
      : "";
  const todo = (kind) => items.filter((i) => i.kind === kind && Imports.isReadyRow(imp, i, doneRows)).length;
  const ready = todo("new") + todo("changed");
  // The yes/no before "Save all": the same counts the button saves (app.js asks it from data-confirm).
  const confirmText = L(lang, `هنضيف ${todo("new")} وحدة جديدة ونعدّل ${todo("changed")} وحدة موجودة. تقدر تتراجع بعد كده.`, `Add ${todo("new")} new units and change ${todo("changed")} existing ones? You can undo it.`);
  // What Save does by default: only new and changed units are ticked. Errors (and units that are not the person's) never are.
  const earlierUnchanged = (kind) => items.filter((i) => i.kind === kind && remembered[i.row] === "unchanged").length;
  const readyNew = (counts.new || 0) - earlierUnchanged("new");
  const readyChanged = (counts.changed || 0) - earlierUnchanged("changed");
  const errorsN = (counts.invalid || 0) + (counts.forbidden || 0);
  const goneEarlier = [...gone].filter((n) => remembered[n] === "discarded").length;
  // "N already imported · Show": the posts saved by an earlier import of this chat are out of the way until asked for.
  const savedBar =
    chat && !applied && savedBefore.length
      ? Kit.notice({ tone: "ok", data: { "saved-bar": true, saved: savedBefore.length }, text: L(lang, `${savedBefore.length} بوست اتحمل قبل كده`, `${savedBefore.length} already imported`), action: Kit.button({ href: showSaved ? `/app/import/${imp.id}` : `/app/import/${imp.id}?show_saved=1`, label: showSaved ? L(lang, "اخفيهم", "Hide") : L(lang, "اعرضهم", "Show"), variant: "quiet", size: "sm", data: { "saved-toggle": true } }) })
      : "";
  const forgetBar =
    chat && !applied && imp.payload.chat_fp
      ? html`<form method="post" action="/app/import/${imp.id}/forget-decisions" class="row" data-forget-form>${Kit.button({ label: L(lang, "امسح إجاباتي المحفوظة للشات ده", "Reset my saved answers for this chat"), variant: "quiet", size: "sm", data: { "forget-decisions": true } })}</form>`
      : "";
  const discardedBar =
    chat && !applied && gone.size
      ? html`<form method="post" action="/app/import/${imp.id}/discard" class="ui-card stack" data-discarded-bar><input type="hidden" name="on" value="0">
  <div class="row"><span>${icon("trash", 15)} ${L(lang, `${gone.size} وحدة متجاهلة${goneEarlier ? ` (${goneEarlier} من استيراد قبل كده)` : ""}`, `${gone.size} discarded${goneEarlier ? ` (${goneEarlier} discarded earlier)` : ""}`)}</span>${Kit.button({ label: L(lang, "رجّع الكل", "Put all back"), name: "scope", value: "all", variant: "quiet", size: "sm", data: { "restore-all": true } })}</div>
  <details><summary>${L(lang, "اعرضهم", "Show them")}</summary><ul>${[...gone].sort((a, b) => a - b).map((n) => {
    const c = (sheetRows || []).find((r) => r.rowNumber === n)?.cells || {};
    return html`<li><span class="muted">${L(lang, "بوست", "Post")} ${n} · ${[c.property_type, c.compound].filter(Boolean).join(" · ")}</span> ${Kit.button({ label: L(lang, "رجّعها", "Put back"), name: "row", value: n, variant: "quiet", size: "sm", data: { restore: n } })}</li>`;
  })}</ul></details></form>`
      : "";

  // The sheet has no owner phone column: nothing can be saved until every row has one. One phone for the rows is the quick way out.
  const noPhoneCard =
    !chat && !applied && imp.payload.info?.no_phone_column
      ? html`<section class="ui-card stack" data-no-phone>
  <h2>${icon("phone", 18)} ${L(lang, "الشيت مفيهوش عمود تليفون المالك", "The sheet has no owner phone column")}</h2>
  <p>${L(lang, "من غير تليفون المالك الوحدة مبتتسجلش. اكتب رقم واحد لكل الصفوف، أو صلّح كل صف لوحده.", "A unit cannot be saved without the owner's phone. Type one phone for all rows, or fix each row on its own.")}</p>
  ${extra.dataEntry ? "" : html`<form method="post" action="/app/import/${imp.id}/batch" class="stack" data-batch-form="owner_phone"><input type="hidden" name="action" value="owner_phone"><input type="hidden" name="_csrf" value="${extra.csrf || ""}">
  ${phoneField(lang, { name: "value", label: L(lang, "رقم تليفون المالك", "Owner phone"), required: true, autocomplete: "off" })}
  <div class="row">${Kit.button({ label: L(lang, "استخدمه للصفوف اللي من غير رقم", "Use it for rows with no phone"), name: "scope", value: "missing" })}${Kit.button({ label: L(lang, "استخدمه لكل الصفوف", "Use it for all rows"), name: "scope", value: "all", variant: "quiet" })}</div></form>`}
</section>`
      : "";
  const skippedTabs = chat ? [] : tabsNotRead(imp.payload);
  const colsCutTabs = skippedTabs.filter((t) => t.reason === "cols_cut");
  const unreadTabs = skippedTabs.filter((t) => t.reason !== "cols_cut");
  const skippedLine = html`${colsCutTabs.length ? html`<p class="ui-notice bad" role="status" data-cols-cut>${L(lang, "بعض التابات فيها أكتر من 80 عمود — الأعمدة الزيادة اتسابت", "Some tabs have more than 80 columns — extra columns were skipped")}: ${colsCutTabs.map((t) => t.name || "—").join(L(lang, "، ", ", "))}</p>` : ""}${unreadTabs.length
    ? html`<p class="ui-card muted" data-tabs-not-read>${L(lang, "تابات متقراتش", "Tabs not read")}: ${unreadTabs.map((t) => `${t.name || "—"} (${L(lang, ...(SKIP_WHY[t.reason] || [t.reason, t.reason]))})`).join(L(lang, "، ", ", "))}</p>`
    : ""}`;
  const readCard = chat ? "" : readingCard(imp, lang, extra);
  // The batch card, "how we read your file" and the chat's reset bar: one closed box so the page opens on the units.
  const tools = batch || readCard || forgetBar ? html`<details class="ui-card stack" data-tools><summary>${icon("tools", 17)} ${chat ? L(lang, "أدوات", "Tools") : L(lang, "أدوات الشيت", "Sheet tools")}</summary>${batch}${readCard}${forgetBar}</details>` : "";
  return html`<div class="import-review ${chat ? "chat-review" : "sheet-review"}">
${Kit.pageHeading({ title: applied && imp.result ? L(lang, "نتيجة الاستيراد", "Import results") : L(lang, "مراجعة الاستيراد", "Review the import"), description: imp.filename ? html`<bdi>${imp.filename}</bdi>` : "" })}
${!paged && items.length ? html`<ul data-counts>${KIND_ORDER.filter((k) => counts[k]).map((k) => html`<li data-summary-kind="${k}"><strong>${counts[k]}</strong> ${L(lang, ...KIND_LABEL[k])}</li>`)}</ul>` : ""}
${batchWorkspaceCard(imp, extra.batchParts, lang)}
${!applied && !chat && counts.invalid && kind !== "invalid" ? html`<p class="row">${Kit.button({ href: paged ? href({ kind: "invalid", page: 1 }) : "#kind-invalid", label: L(lang, `صلّح الأخطاء الأول (${counts.invalid})`, `Fix errors first (${counts.invalid})`), data: { "fix-first": true } })}</p>` : ""}
${imp.result ? resultCard(imp.result, lang, imp.canUndo ? imp.id : null, applied ? 0 : ready, !extra.dataEntry && !chat ? imp.id : null) : ""}
${noPhoneCard}${skippedLine}
${query.batch_error === "bad_phone" ? Kit.notice({ tone: "bad", data: { "batch-error": "bad_phone" }, text: L(lang, "الرقم مش صحيح. اكتب رقم زي 01012345678، أو رقم أجنبي بـ + وكود الدولة.", "That number is not valid. Type a number like 01012345678, or a foreign one with + and the country code.") }) : ""}
${query.batch_error === "conflict" || query.edit_conflict ? Kit.notice({ tone: "bad", data: { "edit-conflict": true }, text: L(lang, "الخطة اتغيرت وانت بتعدل. افتح التعديل تاني وجرب.", "The plan changed while you were editing. Open the edit again and try once more.") }) : ""}
${query.mapping === "empty" ? Kit.notice({ tone: "bad", data: { "mapping-error": true }, text: L(lang, "بالاختيار ده السعر أو المساحة بقوا فاضيين في كل الصفوف. رجّعنا القراءة زي ما كانت.", "With that choice price or area would be empty on every row. We kept the earlier reading.") }) : ""}
${query.mapping === "confirm" ? Kit.notice({ tone: "bad", data: { "mapping-confirm-error": true }, text: L(lang, "راجع وأكد قراءة الأعمدة الحساسة الأول قبل ما تحفظ.", "Review and confirm the inferred sensitive columns before saving.") }) : ""}
${query.batch ? Kit.notice({ tone: Number(query.batch) ? "ok" : "bad", data: { "batch-done": true }, attrs: { id: "batch-done", tabindex: "-1" }, text: L(lang, `اتغير ${Number(query.batch) || 0} صف.`, `${Number(query.batch) || 0} rows changed.`) }) : ""}
${!applied && !chat && unconfirmedSensitiveCols(imp.payload).length ? html`<p class="ui-notice bad" role="alert" data-needs-mapping-confirm>${Array.isArray(imp.payload.grid?.tabs)
    ? L(lang, "في أعمدة حساسة (سعر / كود / مالك / عملة) اتعرفت بالتخمين. راجعها ودوس «اقرا التاب بالاختيارات دي» عشان تأكدها قبل الحفظ.", "Some sensitive columns (price / code / owner / currency) were inferred from cell values. Review and confirm them before saving.")
    : L(lang, "في أعمدة حساسة (سعر / كود / مالك / عملة) اتعرفت بالتخمين. راجعها تحت ودوس «الأعمدة صح» قبل الحفظ.", "Some sensitive columns (price / code / owner / currency) were inferred from cell values. Check them below and press “Columns are right” before saving.")}</p>` : ""}
${tools}
${kindNav}${tabsNav}
${savedBar}${discardedBar}
<form method="post" action="/app/import/${imp.id}/apply" class="stack" id="apply-form">
${Kit.button({ label: "", attrs: { hidden: true, tabindex: "-1", "aria-hidden": "true" } })}<input type="hidden" name="back" value="${href({ page })}">
${!applied ? html`<p class="row" data-pick-all>${Kit.button({ label: L(lang, "اختار كل الصالح", "Select all valid"), type: "button", variant: "quiet", size: "sm", data: { "rows-valid": true } })}${Kit.button({ label: L(lang, "الغي الكل", "Select none"), type: "button", variant: "quiet", size: "sm", data: { "rows-none": true } })}${chat && errorsN ? html`${Kit.button({ label: L(lang, `تجاهل الوحدات اللي فيها أخطاء (${errorsN})`, `Discard units with errors (${errorsN})`), formaction: `/app/import/${imp.id}/discard`, name: "scope", value: "errors", variant: "quiet", size: "sm", data: { "discard-errors": true }, attrs: { formmethod: "post" } })}` : ""}${counts.unchanged ? html`<a class="chip${hideSame ? " on" : ""}" href="${href({ hide_unchanged: hideSame ? null : "1" })}" data-hide-unchanged>${hideSame ? L(lang, `اعرض اللي مفيش تغيير (${counts.unchanged})`, `Show unchanged (${counts.unchanged})`) : L(lang, `اخفي اللي مفيش تغيير (${counts.unchanged})`, `Hide unchanged (${counts.unchanged})`)}</a>` : ""}${chat && counts.unchanged ? html`${Kit.button({ label: L(lang, `تجاهل الوحدات اللي مفيش تغيير فيها (${counts.unchanged})`, `Discard units with no changes (${counts.unchanged})`), formaction: `/app/import/${imp.id}/discard`, name: "scope", value: "unchanged", variant: "quiet", size: "sm", data: { "discard-unchanged": true }, attrs: { formmethod: "post" } })}` : ""}${chat ? html`<span class="muted">${L(lang, "الوحدات الناقصة أو اللي فيها أخطاء أو مفيش فيها تغيير مش بتتحفظ.", "Units with errors, missing details or no changes are not saved.")}</span>` : ""}</p>` : ""}
${section("review", (rows) => chat ? chatList(rows) : html`<table><thead><tr><th></th><th>${L(lang, "صف", "Row")}</th><th>${L(lang, "الكود", "Code")}</th><th>${L(lang, "الوحدة", "Unit")}</th></tr></thead><tbody>${rows.map(
  (i) => html`<tr data-row="${i.row}" data-card-kind="${i.kind}"><td>${box(i)}</td><td>${i.tab ? where(i) : i.row}</td><td>${i.code || L(lang, "(تلقائي)", "(auto)")}</td><td>${stripMarkdown(Describe.compactLine({ ...i.fields, code: "" }, lang).replace(/^``\s*·\s*/, ""))}
    <p class="warn" data-review-note>${i.code_taken ? L(lang, `الكود ${i.merge.code} موجود على وحدة تانية:`, `The code ${i.merge.code} is already on another unit:`) : L(lang, `شكلها نفس الوحدة ${i.dup_code}:`, `Looks like the same unit as ${i.dup_code}:`)} <span class="muted">${i.existing_line}</span></p>
    ${i.merge.changes.length ? html`<details><summary>${L(lang, "لو دمجتها، هيتغير:", "If merged, this changes:")}</summary><ul class="diff">${i.merge.changes.map((c) => html`<li data-change="${c.field}">${c.label}: <del>${contactValue(c.field, c.from)}</del> ${L(lang, "←", "→")} <ins>${contactValue(c.field, c.to)}</ins></li>`)}</ul></details>` : ""}
    <div class="row"><select name="res_${i.row}" form="apply-form" aria-label="${L(lang, "اختار", "Choose")}"><option value="new">${L(lang, "ضيفها كوحدة جديدة بكود جديد", "Add as a new unit with a new code")}</option><option value="merge">${L(lang, `ادمجها في ${i.merge.code} (تحديث وإضافة صور)`, `Merge into ${i.merge.code} (update and add photos)`)}</option></select>
    <input name="code_${i.row}" form="apply-form" aria-label="${L(lang, "كود جديد (سيبه فاضي = تلقائي)", "New code (empty = automatic)")}" placeholder="${L(lang, "كود جديد (سيبه فاضي = تلقائي)", "New code (empty = automatic)")}" maxlength="30"></div>
    ${notesOf(i)}${photosOf(i)}${editor(i)}</td></tr>`
)}</tbody></table>`)}
${section("new", (rows) => chat ? chatList(rows) : html`<table><thead><tr><th></th><th>${L(lang, "صف", "Row")}</th><th>${L(lang, "الكود", "Code")}</th><th>${L(lang, "الوحدة", "Unit")}</th></tr></thead><tbody>${rows.map(
  (i) => html`<tr data-row="${i.row}" data-card-kind="${i.kind}"><td>${box(i)}</td><td>${i.tab ? where(i) : i.row}</td><td>${i.code || L(lang, "(تلقائي)", "(auto)")}</td><td>${stripMarkdown(Describe.compactLine({ ...i.fields, code: "" }, lang).replace(/^``\s*·\s*/, ""))}${i.warnings.length ? html`<div class="warn muted">${i.warnings.join(" · ")}</div>` : ""}${notesOf(i)}${photosOf(i)}${editor(i)}</td></tr>`
)}</tbody></table>`)}
${section("changed", (rows) => chat ? chatList(rows) : html`<table><thead><tr><th></th><th>${L(lang, "صف", "Row")}</th><th>${L(lang, "الكود", "Code")}</th><th>${L(lang, "التغيير", "Change")}</th></tr></thead><tbody>${rows.map(
  (i) => html`<tr data-row="${i.row}" data-card-kind="${i.kind}"><td>${box(i)}</td><td>${i.tab ? where(i) : i.row}</td><td>${i.code}</td><td><ul class="diff">${i.changes.map((c) => html`<li data-change="${c.field}">${c.label}: <del>${contactValue(c.field, c.from)}</del> ${L(lang, "←", "→")} <ins>${contactValue(c.field, c.to)}</ins></li>`)}</ul>${notesOf(i)}${photosOf(i)}${editor(i)}</td></tr>`
)}</tbody></table>`)}
${section("invalid", (rows) => chat ? chatList(rows) : html`<ul>${rows.map((i) => html`<li data-row="${i.row}">${where(i)}${i.code ? ` (${i.code})` : ""}: ${i.reasons.join("، ")}${unitLine(i)}${notesOf(i)}${editor(i)}</li>`)}</ul>`)}
${section("forbidden", (rows) => html`<ul>${rows.map((i) => html`<li data-row="${i.row}">${i.code} ${discardBtn(i)}</li>`)}</ul>`)}
${section("unchanged", (rows) => html`<ul class="muted">${rows.map((i) => html`<li data-row="${i.row}">${where(i)} (${i.code}): ${L(lang, "نفس اللي في التطبيق، مفيش حاجة هتتغير (مش هتتحفظ ولا هتتلمس)", "Same as in the app, nothing to change (not saved or touched)")}${notesOf(i)} ${discardBtn(i)}</li>`)}</ul>`)}
${pager}
${!extra.dataEntry && (counts.invalid || 0) + (counts.forbidden || 0) ? html`<p class="row" data-failed-download>${Kit.button({ href: `/app/import/${imp.id}/failed.xlsx`, label: L(lang, `نزّل الصفوف اللي مش هتتسجل (${(counts.invalid || 0) + (counts.forbidden || 0)}) إكسيل بعمود السبب`, `Download the rows that will not import (${(counts.invalid || 0) + (counts.forbidden || 0)}) as Excel, with a Reason column`), variant: "quiet", icon: "import", attrs: { download: true } })}</p>` : ""}
  ${!extra.dataEntry && !chat ? html`<p class="row" data-fixed-download>${Kit.button({ href: `/app/import/${imp.id}/fixed.xlsx`, label: L(lang, "نزّل الشيت بعد التعديلات (عشان ترفعه تاني من غير ما تعدّل كل مرة)", "Download the fixed sheet (upload it again later without fixing everything)"), variant: "quiet", icon: "import", attrs: { download: true } })}</p>` : ""}
  ${chat && !applied ? Kit.notice({ tone: "info", data: { "save-summary": true, total: items.length + gone.size, errors: errorsN, unchanged: counts.unchanged || 0, discarded: gone.size }, text: summaryLine(lang, readyNew + readyChanged, readyNew, readyChanged, items.length + gone.size - readyNew - readyChanged, errorsN, counts.unchanged || 0, gone.size) }) : ""}
  ${!applied && !chat && ((ready && (paged || tab)) || (!ready && counts.review)) ? html`<p class="muted" data-save-hint>${ready
    ? L(lang, "حفظ كل الجاهز بيشمل كل الصفحات. لو عايز تحفظ اختياراتك بس، استخدم زر حفظ الصفوف اللي علّمتها.", "Save all ready includes rows on other pages and tabs. To save only your selection, use Save the ticked rows.")
    : L(lang, "راجع الوحدات المتشابهة واختار الصفوف اللي عايز تحفظها.", "Review matching units and select the rows you want to save.")}</p>` : ""}
  ${applied ? "" : html`<div class="row" data-save-actions>${!chat && ready ? html`${Kit.button({ label: L(lang, `احفظ كل الجاهز (${ready})`, `Save all ready (${ready})`), name: "all", value: "1", confirm: confirmText, disabled: !!unconfirmedSensitiveCols(imp.payload).length, icon: "check", data: { "apply-all": true } })}` : ""}${Kit.button({ label: html`${L(lang, paged ? "احفظ الصفوف اللي علّمتها في الصفحة دي" : "احفظ الصفوف اللي علّمتها", paged ? "Save the ticked rows on this page" : "Save the ticked rows")}${chat ? html` (<span data-save-count>${readyNew + readyChanged}</span>)` : ""}`, icon: !chat && ready ? "" : "check", variant: !chat && ready ? "quiet" : "main", confirm: !chat ? L(lang, "نحفظ الصفوف اللي علّمتها؟ تقدر تتراجع بعد كده.", "Save the ticked rows? You can undo it.") : "", disabled: (chat && !(readyNew + readyChanged)) || (!chat && (!(ready + (counts.review || 0)) || !!unconfirmedSensitiveCols(imp.payload).length)), data: { "save-button": true } })}</div>`}
</form>
${editForms}${chatDialogs}</div>`;
}

/** The "Applied" card. `left`: units of the plan still to apply (the plan stays open after a partial Apply). */
function resultCard(r, lang, undoId = null, left = 0, importId = null) {
  const line = (label, list, fmt = String) => (list && list.length ? html`<li><details${list.length <= 5 || list === r.failed ? raw(" open") : ""}><summary>${label}: ${list.length}</summary><bdi class="muted">${list.map(fmt).join(L(lang, "، ", ", "))}</bdi></details></li>` : "");
  // A failed unit says why ("NH-1: owner phone is missing"); results saved before that held the code alone.
  const failed = (f) => Imports.failedLine(f, lang);
  const createdN = (r.created || []).length;
  const updatedN = (r.updated || []).length;
  const totalApplied = createdN + updatedN;
  const rejectedN = (r.failed || []).length + (r.blocked || []).length;
  return html`<div class="ui-card ui-notice" data-result id="import-result" tabindex="-1">
  <h2>${L(lang, "ملخص الحفظ", "Save summary")}</h2>
  ${r.undone ? "" : totalApplied
    ? html`<p class="ui-notice ok" role="status" data-apply-summary>${icon("check", 18)} ${L(lang, `تم استيراد ${totalApplied} وحدة بنجاح — ضفنا ${createdN} جديدة وعدّلنا ${updatedN}.`, `${totalApplied} units applied — ${createdN} added and ${updatedN} updated.`)}</p>`
    : html`<p class="ui-notice bad" role="alert" data-apply-summary>${L(lang, "مفيش وحدة اتطبقت. شوف السبب تحت.", "No unit was applied. See the reason below.")}</p>`}
  ${r.undone ? html`<p data-undone>${icon("undo", 16)} ${L(lang, "اتراجع عنه. الوحدات المتضافة اتمسحت، والمتعدلة رجعت لقيمها.", "Undone. Units it added are deleted; changed units are back to their earlier values.")}</p>` : ""}
  ${(undoId && !r.undone) || (importId && rejectedN) ? html`<p class="row">${undoId && !r.undone ? Kit.button({ href: `/app/import/${undoId}/undo`, label: L(lang, "تراجع عن الاستيراد ده", "Undo this import"), variant: "quiet", icon: "undo", data: { "undo-link": true } }) : ""}${importId && rejectedN ? Kit.button({ href: `/app/import/${importId}/failed.xlsx`, label: L(lang, `نزّل الصفوف المرفوضة (${rejectedN})`, `Download rejected rows (${rejectedN})`), variant: "quiet", icon: "import", data: { "receipt-failed": true }, attrs: { download: true } }) : ""}</p>` : ""}
  ${undoId && !r.undone ? html`<p class="muted">${L(lang, "تقدر تتراجع خلال 30 يوم (آخر 10 عمليات استيراد).", "Undo is available for 30 days (last 10 imports).")}</p>` : ""}
  <ul>
    ${line(L(lang, "اتضافت", "Created"), r.created)}
    ${line(L(lang, "اتعدلت", "Updated"), r.updated)}
    ${line(L(lang, "اتغيرت من شخص تاني بعد المراجعة (متعدلتش)", "Changed by someone else since the review (not applied)"), r.conflicts)}
    ${line(L(lang, "متطبقتش", "Not applied"), r.failed, failed)}
    ${line(L(lang, "مفيش تغيير: اتساب ومتلمسش", "Unchanged, skipped"), r.unchanged)}
    ${line(L(lang, "فيها أخطاء أو مش من حقك: اتساب", "Errors or not yours, skipped"), r.blocked)}
    ${line(L(lang, "مستبعدة: اتساب", "Left out, skipped"), r.discarded)}
    ${line(L(lang, "متسجلتش عشان وصلت للحد الأقصى للوحدات", "Not saved: your unit limit was reached"), r.limit_skipped)}
  </ul>
  ${r.limit ? Kit.notice({ tone: "bad", data: { "unit-limit": true }, text: Plans.unitLimitText(r.limit, lang) }) : ""}
  ${left ? html`<p data-still-open>${L(lang, `لسه ${left} وحدة مستنية في الصفحة تحت. راجعها وطبّق تاني.`, `${left} units are still waiting below. Review them and apply again.`)}</p>` : ""}
</div>`;
}

/** An Excel import being saved in the background: a bar that applypoll.js moves, and a reload when it ends. */
function applyingCard(imp, lang) {
  const p = imp.result?.progress || {};
  const total = Number(p.total) || 0;
  const done = Number(p.done) || 0;
  return html`<div class="import-review">${Kit.pageHeading({ title: L(lang, "بنسجّل الوحدات…", "Saving your units…"), description: imp.filename ? html`<bdi>${imp.filename}</bdi>` : "" })}
<div class="ui-card stack" data-apply-poll="/app/import/${imp.id}/apply-status" role="status">
  <progress class="pbar" max="${total || 1}" value="${done}"></progress>
  <p><span data-apply-count>${total ? `${done} / ${total}` : ""}</span></p>
  <p class="muted">${L(lang, "سيب الصفحة مفتوحة لحد ما نخلّص. لو قفلتها، ارجع لها وهتكمل لوحدها.", "Keep this page open until we finish. If you close it, come back and it carries on by itself.")}</p>
</div></div>`;
}

/** "How we read your file": per tab, which column became which field, what was left out, and (for a fresh plan) a dropdown per column. */
function readingCard(imp, lang, extra) {
  const infos = (Array.isArray(imp.payload.tabs) ? imp.payload.tabs : []).filter((t) => t.rows || (t.cols || []).length);
  if (!infos.length) return "";
  const fieldName = (k) => (CELL_LABEL[k] || Edits.FIELD_LABELS[k] || [k, k])[lang === "en" ? 1 : 0];
  const colName = (c) => c.h || `${L(lang, "عمود", "Column")} ${c.c}`;
  const canChange = imp.status === "ready" && Array.isArray(imp.payload.grid?.tabs) && Imports.appliedRows(imp).size === 0 && !extra.dataEntry;
  const keys = [...new Set(SheetImport.COLUMNS.map(([k]) => k))];
  const confirmedTabs = new Set(Array.isArray(imp.payload.mapping_confirmed_tabs) ? imp.payload.mapping_confirmed_tabs : []);
  const needsReview = (t, c) => Boolean(c.k && isInferred(c) && SENSITIVE_GUESSED.has(c.k) && !confirmedTabs.has(t.name));
  const reviewCount = infos.reduce((n, t) => n + (t.cols || []).filter((c) => needsReview(t, c)).length, 0);
  // Let guessed columns be confirmed in one click whether or not the raw tabs were kept.
  const canConfirmOnly = reviewCount > 0 && imp.status === "ready" && Imports.appliedRows(imp).size === 0 && !extra.dataEntry;
  const statusChip = (t, c) => {
    if (!c.k) return html`<span class="muted">—</span>`;
    if (needsReview(t, c)) return html`<span class="ui-chip tone-warn" data-map-review>${L(lang, "مراجعة", "Review")}</span>`;
    if (isInferred(c)) return html`<span class="ui-chip" data-map-guess>${L(lang, "تلقائي", "Guessed")}</span>`;
    return html`<span class="ui-chip good">✓</span>`;
  };
  return html`<details class="ui-card stack" data-read-card${reviewCount ? raw(" open") : ""}><summary>${icon("search-check", 16)} ${L(lang, "إزاي قرينا الملف", "How we read your file")}${reviewCount ? html` · <span class="ui-chip tone-warn">${reviewCount} ${L(lang, "محتاجة مراجعة", "to review")}</span>` : ""}</summary>
  ${infos.map((t) => html`<div class="stack" data-read-tab="${t.name}">
    <h3>${t.name || "—"} <span class="muted">${t.rows || 0} ${L(lang, "صف", "rows")}</span></h3>
    ${(t.cols || []).length ? html`<table class="mapping-preview"><thead><tr><th>${L(lang, "عمود الإكسيل", "Excel column")}</th><th>${L(lang, "مثال", "Sample")}</th><th>${L(lang, "اتعرف كـ", "Recognized as")}</th><th>${L(lang, "الحالة", "Status")}</th></tr></thead><tbody>${t.cols.map((c) => html`<tr${c.k ? html` data-col-map="${c.k}"` : ""}><td>${colName(c)}</td><td class="muted" dir="auto">${c.sample || "—"}</td><td>${c.k ? fieldName(c.k) : html`<span class="muted">${L(lang, "مش متعرف", "Unmapped")}</span>`}</td><td>${statusChip(t, c)}</td></tr>`)}</tbody></table>` : ""}
    ${t.ignored?.length ? html`<p class="muted" data-ignored>${L(lang, "أعمدة اتساب (منعرفهاش)", "Columns left out (not known)")}: ${t.ignored.join("، ")}</p>` : ""}
    ${t.shifted ? html`<p class="muted" data-shifted>${L(lang, "العناوين كانت مزحزحة عن أعمدتها، فرتبناها حسب اللي جواها.", "The headers were shifted off their columns, so we matched them by what the columns hold.")}</p>` : ""}
    ${t.compound_from_tab ? html`<p class="muted" data-compound-from-tab>${L(lang, `مفيش عمود كمبوند: خدنا اسم التاب «${t.name}» ككمبوند.`, `No compound column: the tab name “${t.name}” is used as the compound.`)}</p>` : ""}
    ${t.mode === "content" || t.mode === "headers+content" ? html`<p class="muted" data-mode>${L(lang, "بعض الأعمدة معرفناهاش من عنوانها، عرفناها من اللي مكتوب فيها.", "Some columns were recognised by what they hold, not by a header.")}</p>` : ""}
    ${canChange && (t.cols || []).length
      ? html`<details${reviewCount && t.cols.some((c) => needsReview(t, c)) ? raw(" open") : ""}><summary>${L(lang, "غيّر قراءة التاب ده", "Change how this tab is read")}</summary>
      <form method="post" action="/app/import/${imp.id}/mapping" class="stack" data-mapping-form>
      <input type="hidden" name="_csrf" value="${extra.csrf || ""}"><input type="hidden" name="tab" value="${t.name}">
      ${t.cols.map((c) => html`<label>${colName(c)}<select name="map_${c.c}"><option value=""${c.k ? "" : raw(" selected")}>${L(lang, "— سيبه —", "— leave out —")}</option>${keys.map((k) => html`<option value="${k}"${c.k === k ? raw(" selected") : ""}>${fieldName(k)}</option>`)}</select></label>`)}
      <p class="muted">${L(lang, "تعديلاتك اليدوية بتفضل محفوظة، والأعمدة اللي مغيرتش قراءتها بس هي اللي بتتقرا تاني.", "Your manual edits are kept; only untouched columns on this tab are re-read.")}</p>
      ${Kit.button({ label: L(lang, "اقرا التاب بالاختيارات دي", "Read the tab with these choices"), variant: "quiet" })}</form></details>` : ""}
  </div>`)}
  ${canConfirmOnly
    ? html`<form method="post" action="/app/import/${imp.id}/mapping" data-confirm-columns><input type="hidden" name="_csrf" value="${extra.csrf || ""}"><input type="hidden" name="confirm_columns" value="1">${Kit.button({ label: L(lang, "الأعمدة صح", "Columns are right"), icon: "check" })}</form>`
    : ""}
</details>`;
}

/** A post's photos from a chat export zip: thumbnails, and a warning when a photo is already on a unit. */
function photosLine(post, lang) {
  const photos = post.photos || [];
  if (!photos.length && !post.missing) return "";
  const same = [...new Set(photos.map((x) => x.same_as).filter(Boolean))];
  const twins = [...new Set(photos.map((x) => x.twin).filter((x) => x !== undefined && x !== null))];
  return html`<div class="stack" data-photos="${photos.length}">
  <p>${icon("photos", 16)} ${L(lang, `${photos.length} صورة`, `${photos.length} photos`)}${post.missing ? html` <span class="muted">· ${L(lang, `${post.missing} مش موجودة في الملف`, `${post.missing} not in the file`)}</span>` : ""}</p>
  ${photos.length ? html`<div class="row thumbs">${photos.slice(0, 6).map((x) => html`<img src="${x.url}" alt="" width="64" height="64" loading="lazy">`)}</div>` : ""}
  ${same.map((code) => html`<p class="warn" data-same-photo="${code}">${icon("warn", 16)} ${L(lang, "نفس صورة الوحدة", "Same photo as unit")} <a href="/app/units/${encodeURIComponent(code)}">${code}</a></p>`)}
  ${twins.map((n) => html`<p class="warn">${icon("warn", 16)} ${L(lang, `نفس صورة في بوست ${n + 1}`, `Same photo as in post ${n + 1}`)}</p>`)}
</div>`;
}

function groupPage(imp, lang, cut = 0) {
  const posts = imp.payload.posts || [];
  const results = imp.payload.results || [];
  const done = results.filter(Boolean).length;
  if (imp.status === "processing") {
    return html`<div id="group-status" hx-get="/app/import/${imp.id}" hx-trigger="every 2s" hx-select="#group-status" hx-swap="outerHTML" class="ui-card">
  ${Kit.pageHeading({ title: L(lang, "بنقرا البوستات", "Reading the posts"), glyph: "chat" })}
  <progress max="${Math.max(1, posts.length)}" value="${done}" aria-label="${L(lang, "قراءة البوستات", "Reading posts")}"></progress>
  <p role="status">${done} / ${posts.length}</p></div>`;
  }
  if (imp.status === "failed") {
    const why = {
      no_posts: L(lang, "ملقيناش بوستات فيها وحدات (سعر ومساحة أو غرف).", "No posts describing a unit (price and area or rooms) were found.")
    }[imp.payload.error] || L(lang, "حصلت مشكلة في قراءة الملف.", "Something went wrong reading the file.");
    return html`<div id="group-status">${Kit.errorPage({ title: why, glyph: "stop", action: Kit.button({ href: "/app/import", label: L(lang, "رجوع", "Back"), variant: "quiet" }) })}</div>`;
  }
  const applied = imp.status !== "ready";
  // A suggestion only: when every post that did say agrees, the button for that type is shown first with the count.
  const said = results.filter((r) => r && !r.error && r.fields?.listing_type).map((r) => r.fields.listing_type);
  const suggest = said.length && said.every((v) => v === said[0]) ? said[0] : null;
  const undecided = !applied && results.some((r) => r && !r.error && !r.fields?.listing_type);
  return html`<div id="group-status">${Kit.pageHeading({ title: L(lang, "استيراد من الجروب", "Group import"), glyph: "chat" })}
${cut > 0 ? Kit.notice({ tone: "info", data: { "cut-notice": true }, text: L(lang, `${cut} بوست مش متحمّلين لأن الحد ${Chat.MAX_POSTS} بوست.`, `${cut} posts were left out (limit ${Chat.MAX_POSTS}).`) }) : ""}
${imp.result ? resultCard(imp.result, lang, imp.canUndo ? imp.id : null) : ""}
${undecided ? html`<section class="ui-card stack" data-group-listing-type><p>${L(lang, "في بوستات مش مكتوب فيها بيع ولا إيجار. اختار للكل:", "Some posts do not say sale or rent. Choose for all of them:")}</p>
<form method="post" action="/app/import/${imp.id}/listing-type" class="row">${suggest ? html`<p class="muted" data-suggest="${suggest}">${L(lang, `${said.length} بوست مكتوب فيهم ${suggest === "rent" ? "إيجار" : "بيع"}.`, `${said.length} post(s) here say ${suggest}.`)}</p>` : ""}${Kit.button({ label: L(lang, "الكل إيجار", "All rent"), name: "value", value: "rent", variant: suggest === "sale" ? "quiet" : "main" })} ${Kit.button({ label: L(lang, "الكل بيع", "All sale"), name: "value", value: "sale", variant: suggest === "rent" ? "quiet" : "main" })}</form></section>` : ""}
<form method="post" action="/app/import/${imp.id}/apply" class="stack">
<ol class="results">${posts.map((p, i) => {
    const r = results[i];
    const twin = r?.same_as !== undefined && r?.same_as !== null;
    const state = !r ? "pending" : r.error ? "error" : r.ok ? (r.duplicate || twin ? "duplicate" : "ok") : "incomplete";
    return html`<li class="ui-card" data-post="${i}" data-state="${state}">
  <div class="row">${!applied && r?.ok ? html`<input type="checkbox" name="rows" value="${i}"${r.duplicate || twin ? "" : raw(" checked")}>` : ""}<strong>${p.sender ? (/^[+\d\s().-]+$/.test(p.sender) ? phoneLtr(p.sender) : p.sender) : L(lang, "بوست", "Post")}</strong> <span class="muted">${p.at || ""}</span></div>
  <p class="muted">${p.text.slice(0, 280)}</p>
  ${photosLine(p, lang)}
  ${r?.ok ? html`<p>${stripMarkdown(Describe.compactLine({ ...r.fields, code: "" }, lang).replace(/^``\s*·\s*/, ""))}</p>` : ""}
  ${r?.duplicate ? html`<p class="warn">${icon("warn", 16)} ${L(lang, "شكلها نفس الوحدة", "Looks like the same unit as")} <a href="/app/units/${encodeURIComponent(r.duplicate)}">${r.duplicate}</a></p>` : ""}
  ${twin ? html`<p class="warn">${icon("warn", 16)} ${L(lang, `شكلها نفس الوحدة في بوست ${r.same_as + 1}`, `Looks like the same unit as post ${r.same_as + 1}`)}</p>` : ""}
  ${r && !r.ok && !r.error ? html`<p class="bad">${icon("stop", 16)} ${r.blockers.join("، ")}</p>` : ""}
  ${r?.error ? html`<p class="bad">${icon("stop", 16)} ${AiBlock.BLOCKS.includes(r.error) ? AiBlock.text(r.error, lang) : L(lang, "مقدرناش نقراه", "Could not be read")}</p>` : ""}
</li>`;
  })}</ol>
${applied ? "" : html`${Kit.button({ label: L(lang, "ضيف المختار", "Add the selected units") })}`}
</form></div>`;
}

/**
 * The import date range, the same options as the app: since the last import of this chat (only once the chat is known), the last 7, 30 or 90
 * days, everything, or a custom range. The bounds come from domain/chatParse.js rangeBounds (the browser and the group form both use it).
 * data: the box is read by chatphotos.js (data-cp-range / data-cp-since / data-cp-until), else the plain form fields range / since / until.
 */
function rangeControls(lang, { data = false, last = true } = {}) {
  const sel = data ? raw("data-cp-range") : raw('name="range"');
  const since = data ? raw("data-cp-since") : raw('name="since"');
  const until = data ? raw("data-cp-until") : raw('name="until"');
  return html`<fieldset class="stack" data-range><legend>${L(lang, "حمّل البوستات من", "Import posts from")}</legend>
  <select ${sel} aria-label="${L(lang, "المدى", "Range")}">
    ${last ? html`<option value="last"${data ? raw(" hidden disabled") : ""}>${L(lang, "من آخر استيراد", "Since last import")}</option>` : ""}
    <option value="7">${L(lang, "آخر 7 أيام", "Last 7 days")}</option>
    <option value="30" selected>${L(lang, "آخر 30 يوم", "Last 30 days")}</option>
    <option value="90">${L(lang, "آخر 90 يوم", "Last 90 days")}</option>
    <option value="all">${L(lang, "الكل", "All")}</option>
    <option value="custom">${L(lang, "تاريخ محدد", "Custom range")}</option>
  </select>
  <span class="row" data-range-custom${data ? raw(" hidden") : ""}><label>${L(lang, "من", "From")}<input type="date" ${since} value="${Chat.defaultSince()}"></label><label>${L(lang, "لحد", "Until")}<input type="date" ${until}></label></span>
  ${data ? html`<span class="muted" data-cp-last-note></span>` : ""}</fieldset>`;
}

function register(web, { pool, page, assets }) {
  const importPage = (req, res, body, status = 200) => page(req, res, { title: L(langOf(req), "استيراد", "Import"), nav: "import", body }, status);

  /**
   * Reopen the relevant tab on error (0 Excel, 1 WhatsApp) with the message above its form.
   */
  const importHub = (req, { notice = null, tab = 0 } = {}) => {
    const lang = langOf(req);
    const dataEntry = isDataEntry(req.session.broker);
    const err = (n) => (notice && tab === n ? notice : "");
    const chatUpload = html`<div class="ui-card stack" data-cp data-lang="${lang}" data-csrf="${req.session.csrf}"
      data-codes-url="/app/import/match/codes" data-plan-url="/app/import/match/plan" data-decisions-url="/app/import/decisions"
      data-summary-url="/app/import/match/summary" data-editor-url="/app/import/match/editor"
      data-plan-photo-url="/app/import/match/p/{id}/photo/{row}" data-log-url="/app/import/match/log" data-heic-url="${assets.url("heic-to.js")}">
  <h2>${L(lang, "وحدات من شات واتساب", "Import listings from WhatsApp")}</h2>
  <p class="muted">${L(lang, "صدّر الشات من واتساب. اختار «إرفاق الوسائط» لملف ZIP بالصور، أو «بدون وسائط» لملف TXT.", "Export the chat from WhatsApp. Choose Attach media for a ZIP with photos, or Without media for a TXT file.")}</p>
  <div class="import-inputs">
    ${rangeControls(lang, { data: true })}
    <label><span>${L(lang, "ملف الشات", "Chat export")} <bdi>ZIP / TXT</bdi></span>
      <input type="file" accept=".zip,.txt,application/zip,text/plain" data-cp-file>
    </label>
  </div>
  <p class="muted">${L(lang, "الملف بيتفتح في متصفحك. راجع الصور ورتّبها قبل الحفظ. بنحفظ الصور اللي تختارها بس، من غير فيديوهات.", "Your browser opens the file locally. Review and reorder photos before saving. Only selected photos are saved. Videos are skipped.")}</p>
  <details class="stack" data-cp-advanced><summary>${icon("settings", 16)} ${L(lang, "إعدادات إضافية", "Advanced")}</summary>
    <label>${L(lang, "أقصى فاصل بين الصور والوصف", "Longest gap between photos and description")}<select data-cp-window>
      <option value="5">5 ${L(lang, "دقايق", "minutes")}</option><option value="10" selected>10 ${L(lang, "دقايق", "minutes")}</option><option value="30">30 ${L(lang, "دقيقة", "minutes")}</option>
    </select></label>
    <label>${L(lang, "ترتيب الصور والوصف", "Order of photos and description")}<select data-cp-pattern>
      <option value="auto">${L(lang, "اكتشف تلقائياً", "Detect automatically")}</option>
      <option value="photos_first">${L(lang, "الصور الأول وبعدها الوصف", "Photos first, then the description")}</option>
      <option value="text_first">${L(lang, "الوصف الأول وبعدها الصور", "Description first, then photos")}</option>
    </select></label>
    <label class="row"><input type="checkbox" data-cp-same checked> ${L(lang, "نفس الشخص اللي بعت الوصف بس", "Only photos from the same person as the description")}</label>
  </details>
  ${Kit.button({ label: L(lang, "اقرأ الملف", "Read the file"), type: "button", icon: "search", data: { "cp-read": true } })}
  <div data-cp-out></div>
</div>`;
    const cpScripts = html`<script src="${assets.url("zipread.js")}"></script><script src="${assets.url("chatparse.js")}"></script><script src="${assets.url("chatmatch.js")}"></script><script src="${assets.url("chatfingerprint.js")}"></script><script src="${assets.url("unitBox.js")}"></script><script src="${assets.url("chatphotos.js")}"></script>`;
    return html`<div class="unit-import">
${Kit.pageHeading({ title: L(lang, "استيراد وحدات", "Import units"), glyph: "import" })}
${tabs("import_tab", [...(dataEntry ? [] : [
  [html`${icon("spreadsheet", 18)}${L(lang, "شيت إكسيل", "Excel sheet")}`, html`${err(0)}<form method="post" action="/app/import/excel" enctype="multipart/form-data" class="ui-card stack" data-xi data-progress data-grid-url="/app/import/excel/grid">
  <input type="hidden" name="_csrf" value="${req.session.csrf}">
  <div class="row between">
    <h2>${L(lang, "قارن الشيت بالمخزون", "Compare with inventory")}</h2>
    ${Kit.button({ href: "/app/import/template.xlsx", label: L(lang, "نزّل النموذج", "Download template"), icon: "import", variant: "quiet", size: "sm", attrs: { download: true } })}
  </div>
  <p class="muted">${L(lang, "مخزونك الحالي مش هيتغير إلا بعد ما تراجع وتأكد الحفظ.", "Your existing inventory stays unchanged until you review and confirm.")}</p>
  ${fileDropzone({ name: "sheet", accept: ".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv", label: L(lang, "ملف الوحدات", "Inventory file"), hint: L(lang, "XLSX أو CSV · لحد 30,000 صف، 60 تاب و80 عمود (CSV لحد 5 ميجا)", "XLSX or CSV · up to 30,000 rows, 60 tabs & 80 columns (CSV up to 5 MB)"), lang })}
  <p class="muted">${L(lang, "المتصفح بيقرأ كل التابات. لو مفيش عمود للكمبوند، بنستخدم اسم التاب.", "Your browser reads every tab. If the compound column is missing, the tab name becomes the compound.")}</p>
  <p data-xi-status class="ui-card ui-notice" role="status" hidden></p>
  ${Kit.button({ label: L(lang, "قارن", "Compare"), icon: "compare" })}
  <script src="${assets.url("zipread.js")}" defer></script><script src="${assets.url("xlsxread.js")}" defer></script><script src="${assets.url("ximport.js")}" defer></script>
</form>`]]),
  [html`${icon("chat", 18)}${L(lang, "استيراد من واتساب", "WhatsApp import")}`, html`${err(1)}${chatUpload}
  <details class="ui-card stack" data-paste-import>
    <summary>${L(lang, "من غير صور: الصق البوستات أو حمل شات (.txt)", "Without photos: paste the posts or upload a chat (.txt)")}</summary>
    <form method="post" action="/app/import/group" enctype="multipart/form-data" class="stack" data-progress>
      <input type="hidden" name="_csrf" value="${req.session.csrf}">
      ${rangeControls(lang, { last: false })}
      <label>${L(lang, "الصق البوستات (سيب سطرين فاضيين بين كل بوست)", "Paste the posts (two empty lines between posts)")}<textarea name="text" rows="6"></textarea></label>
      <label>${L(lang, "أو حمل تصدير الشات من واتساب (.txt)", "Or upload a WhatsApp chat export (.txt)")}<input type="file" name="chat" accept=".txt,text/plain"></label>
      <p class="muted">${L(lang, `بنقرا لحد ${Chat.MAX_POSTS} بوست في المرة، وبنعلّم المكرر.`, `Up to ${Chat.MAX_POSTS} posts at a time; duplicates are flagged.`)}</p>
      ${Kit.button({ label: L(lang, "اقرأ البوستات", "Read the posts") })}
    </form>
  </details>`]
], { open: Math.max(0, tab - (dataEntry ? 1 : 0)), cls: "import-sources" })}${cpScripts}</div>`;
  };

  web.get("/import", (req, res, next) => importersOnly(req, res, next), (req, res) => importPage(req, res, importHub(req, { tab: req.query.tab === "whatsapp" ? 1 : 0 })));



  web.get("/import/template.xlsx", async (req, res) => {
    const lang = langOf(req);
    const buf = await ImportTemplate.build({
      sheetName: "Inventory",
      headers: TEMPLATE_HEADERS,
      required: [1, 2, 3, 4, 5, 19],
      rtl: lang === "ar",
      lists: lang === "ar"
        ? { 3: ["شقة", "فيلا", "تاون هاوس", "توين هاوس", "دوبلكس", "بنتهاوس", "استوديو", "شاليه"], 4: ["بيع", "ايجار"], 10: ["تشطيب كامل", "سوبر لوكس", "نص تشطيب", "بدون تشطيب"], 15: ["شهري", "ربع سنوي", "نصف سنوي", "سنوي"], 18: ["متاحة", "مباعة", "غير متاحة"] }
        : { 3: ["apartment", "villa", "townhouse", "twin villa", "duplex", "penthouse", "studio", "chalet"], 4: ["sale", "rent"], 10: ["fully finished", "super lux", "semi finished", "core and shell"], 15: ["monthly", "quarterly", "semi-annual", "annual"], 18: ["available", "sold", "not available"] },
      samples: [
        ["SAMPLE-1", "Hyde Park", "شقة", "بيع", "8.5 مليون", 150, 3, 2, 4, "تشطيب كامل", "2027 Q3", "3 مليون", "5.5 مليون", 250000, "ربع سنوي", "بحري، ناصية", "التجمع الخامس", "متاحة", "مثال: أحمد", "01000000000", "صف تجريبي، امسحه"],
        ["SAMPLE-2", "Mountain View", "فيلا", "بيع", "21 مليون", 320, 4, 4, "", "سوبر لوكس", "جاهز", "", "", "", "", "حديقة، مسبح", "الشيخ زايد", "متاحة", "مثال: منى", "01100000000", "صف تجريبي، امسحه"]
      ],
      text: [20],
      readme: [
        ["الكود اختياري: لو فاضي هنعمله تلقائي.", "Code is optional: left empty, the system makes one."],
        ["لازم الكمبوند، النوع، بيع/إيجار، السعر والمساحة وتليفون المالك.", "Compound, property type, sale/rent, price, area and the owner phone are needed."],
        ["السعر يقبل «8.5 مليون» أو 8500000.", "Price accepts '8.5 million' or 8500000."],
        ["الاستيراد للمديرين بس، وبتشوف كل صف هيعمل إيه قبل الحفظ.", "Import is for managers; you see what every row will do before anything is saved."]
      ]
    });
    res.type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.set("Content-Disposition", 'attachment; filename="wehdathub-inventory-template.xlsx"');
    return res.send(buf);
  });

  // Imports (Excel, group posts, chat with photos) are for managers. Brokers add single units by form, voice and text.
  const managersOnly = (req, res, next) =>
    isManager(req.session.broker) ? next() : res.status(403).type("text/plain").send(L(langOf(req), "للمديرين بس", "Managers only"));

  // The WhatsApp import is also open to data entry; each unit is still checked with Authz.canEdit when it is planned and applied.
  const importersOnly = (req, res, next) =>
    isManager(req.session.broker) || isDataEntry(req.session.broker) ? next() : res.status(403).type("text/plain").send(L(langOf(req), "للمديرين بس", "Managers only"));

  web.post("/import/excel", managersOnly, uploadSheet, async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const gate = await RateLimit.hit(pool, `upload:broker:${broker.id}`, RateLimit.LIMITS.uploadBroker);
    if (!gate.allowed) return importPage(req, res, importHub(req, { tab: 0, notice: Kit.notice({ tone: "bad", text: html`${L(lang, "حملت ملفات كتير. استنى شوية.", "Too many uploads. Wait a moment.")}` }) }), 429);
    const file = (req.files?.sheet || [])[0];
    if (!file?.buffer?.length) {
      return importPage(req, res, importHub(req, { tab: 0, notice: Kit.notice({ tone: "bad", data: { "import-error": "missing" }, text: L(lang, "اختار ملف إكسيل أو CSV الأول.", "Choose an Excel or CSV file first.") }) }), 422);
    }
    let sheet;
    if (file?.buffer && file.buffer.length > BIG_SERVER_SHEET) {
      return importPage(req, res, importHub(req, { tab: 0, notice: Kit.notice({ tone: "bad", data: { "import-error": "big" }, text: L(lang, "الملف كبير. افتحه من متصفح حديث (كروم أو سفاري) عشان يتقري في المتصفح بدل السيرفر.", "The file is large. Open this page in a current browser (Chrome or Safari) so the file is read in the browser, not on the server.") }) }), 422);
    }
    try {
      // Same reading as the browser's: every visible tab, columns by content, tab name as the compound.
      sheet = await Sheets.readInventoryGrid(file?.buffer, { filename: String(file?.originalname || "").slice(0, 120) });
    } catch (err) {
      const msg = {
        NOT_XLSX: L(lang, "الملف لازم يكون إكسيل .xlsx أو CSV.", "The file must be an .xlsx workbook or a CSV."),
        NOT_TEXT: isOle(file?.buffer) ? L(lang, "ده إكسيل قديم (.xls). احفظ الملف كـ .xlsx وارفعه تاني.", "This is an old Excel file (.xls). Save the file as .xlsx and try again.") : L(lang, "الملف لازم يكون إكسيل .xlsx أو CSV.", "The file must be an .xlsx workbook or a CSV."),
        TOO_LARGE: L(lang, "الملف أكبر من 5 ميجا أو بياناته كتير أوي.", "The file is larger than 5 MB or holds too much data."),
        NO_HEADER: L(lang, "مش لاقيين صف العناوين (الكود، الكمبوند، السعر، المساحة…).", "No header row found (code, compound, price, area, …)."),
        NO_TABS: L(lang, "مش لاقيين صف العناوين (الكود، الكمبوند، السعر، المساحة…).", "No header row found (code, compound, price, area, …)."),
        TOO_MANY_ROWS: L(lang, `أكتر من ${SheetGrid.MAX_TOTAL_ROWS} صف.`, `More than ${SheetGrid.MAX_TOTAL_ROWS} rows.`)
      }[err.code];
      if (!msg) throw err;
      return importPage(req, res, importHub(req, { tab: 0, notice: Kit.notice({ tone: "bad", text: msg }) }), 422);
    }
    const missing = SheetImport.emptyRequired(sheet.rows);
    if (missing.length) {
      const name = { code: L(lang, "الكود", "Code"), price_value: L(lang, "السعر", "Price"), area_value: L(lang, "المساحة", "Area") };
      const list = missing.map((k) => name[k] || k).join("، ");
      return importPage(req, res, importHub(req, { tab: 0, notice: Kit.notice({ tone: "bad", data: { "import-error": "empty-column" }, text: L(lang, `العمود ده فاضي في كل الصفوف: ${list}. مفيش حاجة اتحفظت. ضيف القيم وحمل تاني.`, `These columns are empty on every row: ${list}. Nothing was saved. Fill them in and upload again.`) }) }), 422);
    }
    const plan = await Imports.planExcel(pool, broker, sheet, { lang });
    const id = await Imports.savePlan(pool, broker, "excel", planPayload(plan, sheet, skippedTabsOf(sheet, sheet.skippedTabs), { rawTabs: sheet.rawTabs, byFileRow: sheet.rawTabs?.length === 1 }), { filename: String(file.originalname || "").slice(0, 120) });
    logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, operation_type: "web_import_plan", metadata: { kind: "excel", rows: sheet.rows.length, counts: plan.counts } });
    return res.redirect(303, `/app/import/${id}`);
  });

  /**
   * The browser read the workbook (every tab) and sends only the cells: validated here, mapped tab by tab, planned like an upload.
   * Body: { filename, tabs: [{ name, rows: [{ n, v: [value | null] }] }] }.
   */
  web.post("/import/excel/grid", managersOnly, express.json({ limit: "6mb" }), async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const say = (status, message, extra = {}) => res.status(status).json({ message, ...extra });
    const gate = await RateLimit.hit(pool, `upload:broker:${broker.id}`, RateLimit.LIMITS.uploadBroker);
    if (!gate.allowed) return say(429, L(lang, "حملت ملفات كتير. استنى شوية.", "Too many uploads. Wait a moment."));
    const tabsIn = Array.isArray(req.body?.tabs) ? req.body.tabs : null;
    if (!tabsIn || !tabsIn.length || tabsIn.length > SheetGrid.MAX_TABS) return say(422, L(lang, "الملف مفيهوش تابات صالحة.", "The file has no usable tabs."));
    let rawRows = 0;
    const tabs = [];
    for (const t of tabsIn) {
      const rows = [];
      for (const r of Array.isArray(t?.rows) ? t.rows : []) {
        if (!Array.isArray(r?.v) || !Number.isInteger(r.n) || r.n < 1) continue;
        if (++rawRows > 30000) return say(422, L(lang, "الملف كبير أوي.", "The file is too large."));
        rows.push({ n: r.n, v: r.v.slice(0, 80).map((c) => (typeof c === "number" && Number.isFinite(c) ? c : typeof c === "string" ? c.slice(0, 2000) : null)) });
      }
      tabs.push({ name: String(t?.name ?? "").slice(0, 80), rows });
    }
    let sheet;
    try {
      sheet = SheetGrid.buildSheet(tabs, { filename: String(req.body?.filename || "").slice(0, 120) });
    } catch (err) {
      const msg = {
        NO_HEADER: L(lang, "مش لاقيين صف العناوين ولا أعمدة نعرفها (الكود، الكمبوند، السعر، المساحة…).", "No header row or recognisable columns found (code, compound, price, area, …)."),
        NO_TABS: L(lang, "الملف مفيهوش تابات صالحة.", "The file has no usable tabs."),
        TOO_MANY_TABS: L(lang, `أكتر من ${SheetGrid.MAX_TABS} تاب.`, `More than ${SheetGrid.MAX_TABS} tabs.`),
        TOO_MANY_ROWS: L(lang, `أكتر من ${SheetGrid.MAX_TOTAL_ROWS} صف.`, `More than ${SheetGrid.MAX_TOTAL_ROWS} rows.`)
      }[err.code];
      if (!msg) throw err;
      return say(422, msg);
    }
    const missing = SheetImport.emptyRequired(sheet.rows);
    if (missing.length) {
      const name = { code: L(lang, "الكود", "Code"), price_value: L(lang, "السعر", "Price"), area_value: L(lang, "المساحة", "Area") };
      return say(422, L(lang, `العمود ده فاضي في كل الصفوف: ${missing.map((k) => name[k] || k).join("، ")}. مفيش حاجة اتحفظت.`, `These columns are empty on every row: ${missing.map((k) => name[k] || k).join(", ")}. Nothing was saved.`), { empty: missing });
    }
    const batch = parseBatch(req.body?.batch);
    const plan = await Imports.planExcel(pool, broker, sheet, { lang });
    const id = await Imports.savePlan(pool, broker, "excel", planPayload(plan, sheet, skippedTabsOf(sheet, req.body?.skipped), { rawTabs: tabs, batch }), { filename: String(req.body?.filename || "").slice(0, 120) });
    logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, operation_type: "web_import_plan", metadata: { kind: "excel", rows: sheet.rows.length, tabs: sheet.tabs.length, counts: plan.counts } });
    return res.json({ url: `/app/import/${id}` });
  });

  web.post("/import/group", importersOnly, uploadChat, async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const gate = await RateLimit.hit(pool, `upload:broker:${broker.id}`, RateLimit.LIMITS.uploadBroker);
    if (!gate.allowed) return importPage(req, res, importHub(req, { tab: 1, notice: Kit.notice({ tone: "bad", text: html`${L(lang, "حملت ملفات كتير. استنى شوية.", "Too many uploads. Wait a moment.")}` }) }), 429);
    const file = (req.files?.chat || [])[0];
    const text = [String(req.body.text || ""), await chatText(file)].filter((t) => t.trim()).join("\n\n\n");
    // The range: the same options as the app. "Since last import" needs the chat's remembered decisions (its fingerprint from the file name and first message).
    const range = String(req.body.range || (req.body.since ? "custom" : "30"));
    const chatFp = file && ChatFp.isChatFp(ChatFp.chatFingerprint(file.originalname || "", ChatFp.firstHeaderOf(text))) ? ChatFp.chatFingerprint(file.originalname || "", ChatFp.firstHeaderOf(text)) : null;
    const lastImportAt = range === "last" && chatFp ? (await Decisions.list(pool, broker.agency_id, chatFp)).last_import_at : null;
    const found = Chat.candidatePosts(text, ChatParse.rangeBounds(range, { lastImportAt, since: req.body.since, until: req.body.until }));
    if (file && isZip(file.buffer)) {
      return importPage(req, res, importHub(req, { tab: 1, notice: Kit.notice({ tone: "bad", data: { "import-error": "zip" }, text: L(lang, "الـ zip بالصور بيتفتح من الجزء الأول في الصفحة (استيراد من واتساب).", "A zip with photos goes in the file box at the top of this tab.") }) }), 422);
    }
    if (!found.posts.length) {
      return importPage(req, res, importHub(req, { tab: 1, notice: Kit.notice({ tone: "bad", text: L(lang, "ملقيناش بوستات فيها وحدات (سعر ومساحة أو غرف).", "No posts describing a unit (price and area or rooms) were found.") }) }), 422);
    }
    const id = await Imports.startGroupImport(pool, broker, found.posts, {
      AI,
      ctx: { pool, broker, agency: req.session.agency, lang },
      lang,
      filename: file ? String(file.originalname || "").slice(0, 120) : null
    });
    logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, operation_type: "web_import_plan", metadata: { kind: "group", posts: found.posts.length, skipped: found.skipped, duplicates: found.duplicates } });
    return res.redirect(303, `/app/import/${id}${found.truncated ? `?cut=${found.truncated}` : ""}`);
  });

  // Read one tab again with other columns chosen for its fields. Only a plan nothing was applied from (row numbers must not move).
  web.post("/import/:id/mapping", managersOnly, async (req, res, next) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const imp = await Imports.loadImport(pool, broker, req.params.id);
    const grid = imp?.payload?.grid;
    if (!imp || imp.kind !== "excel" || imp.status !== "ready" || new Date(imp.expires_at) <= new Date() || Imports.appliedRows(imp).size) return next();
    if (req.body?.confirm_columns === "1") {
      const names = [...new Set(unconfirmedSensitiveCols(imp.payload).map((x) => x.tab))];
      const confirmed = [...new Set([...(imp.payload.mapping_confirmed_tabs || []), ...names])];
      await pool.query("UPDATE web_imports SET payload = jsonb_set(payload, '{mapping_confirmed_tabs}', $2::jsonb) WHERE id = $1 AND status = 'ready'", [imp.id, JSON.stringify(confirmed)]);
      return res.redirect(303, `/app/import/${imp.id}`);
    }
    if (!Array.isArray(grid?.tabs)) return next();
    const info = (imp.payload.tabs || []).find((t) => t.name === String(req.body?.tab ?? ""));
    if (!info) return next();
    const allowed = new Set(SheetImport.COLUMNS.map(([k]) => k));
    const overrides = { ...(imp.payload.overrides || {}) };
    const mine = { ...(overrides[info.name] || {}) };
    for (const c of info.cols || []) {
      const v = req.body?.[`map_${c.c}`];
      if (typeof v !== "string" || (v !== "" && !allowed.has(v))) continue;
      if (v !== (c.k || "")) mine[c.c] = v;
    }
    overrides[info.name] = mine;
    let sheet;
    try {
      sheet = SheetGrid.buildSheet(grid.tabs, { filename: String(imp.filename || ""), overrides });
    } catch (err) {
      if (!err.code) throw err;
      return res.redirect(303, `/app/import/${imp.id}?mapping=empty`);
    }
    if (SheetImport.emptyRequired(sheet.rows).length) return res.redirect(303, `/app/import/${imp.id}?mapping=empty`);
    if (grid.by_file_row) for (const r of [...sheet.rows, ...sheet.skipped]) r.rowNumber = r.sheetRow;
    // Keep prior inline edits and batch fixes: full row on other tabs, manual cells on the remapped tab.
    const prevByKey = new Map((imp.payload.rows || []).filter((r) => r.tab).map((r) => [`${r.tab}\0${r.sheetRow}`, r]));
    for (let i = 0; i < sheet.rows.length; i++) {
      const row = sheet.rows[i];
      const prev = prevByKey.get(`${row.tab}\0${row.sheetRow}`);
      if (!prev) continue;
      if (row.tab !== info.name) {
        sheet.rows[i] = { ...prev, rowNumber: row.rowNumber };
      } else if (prev.manual && Object.keys(prev.manual).length) {
        const cells = { ...row.cells };
        for (const [k, v] of Object.entries(prev.manual)) {
          if (v === null) delete cells[k];
          else cells[k] = v;
        }
        sheet.rows[i] = { ...row, cells, manual: prev.manual };
      }
    }
    const plan = await Imports.planExcel(pool, broker, sheet, { lang });
    const old = imp.payload.skipped_tabs || [];
    const beforeInf = new Set((info.cols || []).filter((c) => c.k && isInferred(c) && SENSITIVE_GUESSED.has(c.k)).map((c) => `${c.c}:${c.k}`));
    const afterTab = (sheet.tabs || []).find((t) => t.name === info.name);
    const newInferred = (afterTab?.cols || []).some((c) => c.k && isInferred(c) && SENSITIVE_GUESSED.has(c.k) && !beforeInf.has(`${c.c}:${c.k}`));
    const prevConfirmed = Array.isArray(imp.payload.mapping_confirmed_tabs) ? imp.payload.mapping_confirmed_tabs : [];
    const confirmedTabs = newInferred ? prevConfirmed.filter((name) => name !== info.name) : [...new Set([...prevConfirmed, info.name])];
    const payload = planPayload(plan, sheet, [...old.filter((t) => t.reason !== "no_columns"), ...skippedTabsOf(sheet)], { rawTabs: grid.tabs, overrides, byFileRow: grid.by_file_row, batch: imp.payload.batch || null, confirmedTabs });
    await pool.query("UPDATE web_imports SET payload = $2::jsonb WHERE id = $1 AND status = 'ready'", [imp.id, JSON.stringify(payload)]);
    return res.redirect(303, `/app/import/${imp.id}`);
  });

  // Where a background Apply is (the review page polls this; an Apply whose server stopped is taken up again here).
  web.get("/import/:id/apply-status", async (req, res, next) => {
    const out = await Imports.applyStatus(pool, req.session.broker, req.params.id);
    if (!out) return next();
    return res.set("Cache-Control", "no-store").json(out);
  });

  // Excel files of an import plan (see lib/importFailed.js): one handler for each download link.
  const sendSheet = (path, build, filename) =>
    web.get(path, managersOnly, async (req, res, next) => {
      const imp = await Imports.loadImport(pool, req.session.broker, req.params.id);
      if (!imp || imp.kind !== "excel") return next();
      const { buffer } = await build(imp.payload, { lang: langOf(req), result: imp.result });
      return res
        .set({ "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "no-store" })
        .send(buffer);
    });
  // The whole sheet after the fixes made on the review page, for the next upload.
  sendSheet("/import/:id/fixed.xlsx", FailedRows.fixedRowsWorkbook, "fixed-sheet.xlsx");
  // The rows this import did not take: the sheet's values as they are plus a "Reason" column.
  sendSheet("/import/:id/failed.xlsx", FailedRows.failedRowsWorkbook, "not-imported-rows.xlsx");
  // What Save would change: Code, Tab, Row, Field, From, To.
  sendSheet("/import/:id/diff.xlsx", FailedRows.diffRowsWorkbook, "changes.xlsx");

  // Undo the last applied import: a confirm page with what will happen, then one press to do it.
  web.get("/import/:id/undo", managersOnly, async (req, res, next) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const imp = await Imports.loadImport(pool, broker, req.params.id);
    if (!imp || !(await Imports.canUndo(pool, broker, imp))) return next();
    const plan = await Imports.undoPreview(pool, broker.agency_id, imp);
    const names = (list) => list.map((x) => x.code).join("، ");
    const SKIP_WHY = { changed: ["اتعدلت بإيدك أو اتغيرت من استيراد تاني", "edited by hand or changed by a later import"] };
    return importPage(req, res, html`<section class="ui-card stack" data-undo-confirm>
  ${Kit.pageHeading({ title: L(lang, "تراجع عن الاستيراد ده؟", "Undo this import?"), glyph: "undo" })}
  <p>${L(lang, "ده واحد من آخر ١٠ عمليات استيراد اتطبقت في آخر ٣٠ يوم. بيتراجع عن اللي هو كتبه بس، والوحدات اللي اتغيرت بعده متتلمسش.", "This is one of the last 10 imports applied in the last 30 days. It undoes only what it wrote; units changed since are left alone.")}</p>
  <ul>
    ${plan.archive.length ? html`<li data-undo-archive>${L(lang, `هنمسح ${plan.archive.length} وحدة اتضافت (بتتحسب من الباقة تاني بعد المسح): `, `Delete ${plan.archive.length} units it added (they stop counting against your plan): `)}<span class="muted">${names(plan.archive)}</span></li>` : ""}
    ${plan.restore.length ? html`<li data-undo-restore>${L(lang, `هنرجّع ${plan.restore.length} وحدة اتعدلت لقيمها القديمة: `, `Put back the earlier values of ${plan.restore.length} units it changed: `)}<span class="muted">${names(plan.restore)}</span></li>` : ""}
    ${plan.skipped.length ? html`<li data-undo-skipped>${L(lang, `${plan.skipped.length} وحدة متتلمسش: اتعدلت بعد الاستيراد أو اتشالت. مش هتتغير: `, `${plan.skipped.length} units are left alone: changed or removed since the import. They will not change: `)}<span class="muted">${plan.skipped.map((s) => `${s.code} (${L(lang, ...SKIP_WHY[s.reason])})`).join("، ")}</span></li>` : ""}
  </ul>
  <p class="muted">${L(lang, "الوحدات اللي اتمسحت بتفضل ١٠ أيام في «اتمسحت مؤخراً» وتقدر ترجعها.", "Deleted units stay 10 days in Recently deleted and can be restored.")}</p>
  <form method="post" action="/app/import/${imp.id}/undo" class="row">
    ${Kit.button({ label: L(lang, "أيوه، تراجع", "Yes, undo"), data: { "undo-confirm-button": true } })}
    ${Kit.button({ href: `/app/import/${imp.id}`, label: L(lang, "لا، ارجع", "No, go back"), variant: "quiet" })}
  </form>
</section>`);
  });

  web.post("/import/:id/undo", managersOnly, async (req, res, next) => {
    const out = await Imports.undoExcel(pool, req.session.broker, req.params.id);
    if (!out) return next();
    return res.redirect(303, `/app/import/${req.params.id}?undone=1#import-result`);
  });

  // The remembered decisions of a chat (the browser asks before reading the zip: "since the last import" needs the date). Same service as the app's API.
  web.get("/import/decisions", importersOnly, async (req, res) => {
    const fp = String(req.query.chat_fp || "");
    if (!ChatFp.isChatFp(fp)) {
      if (req.accepts("html") && !req.get("x-requested-with") && String(req.get("accept") || "").includes("text/html")) return res.redirect(303, "/app/import");
      return res.status(400).json({ error: "bad_chat_fp" });
    }
    const out = await Decisions.list(pool, req.session.broker.agency_id, fp);
    return res.set("Cache-Control", "no-store").json({ last_import_at: out.last_import_at, count: Object.keys(out.decisions).length });
  });

  // One Excel row's Edit window, fetched when its button is pressed (the page holds an empty shell for it).
  web.get("/import/:id/dialog/:row", importersOnly, async (req, res, next) => {
    const lang = langOf(req);
    const imp = await Imports.loadImport(pool, req.session.broker, req.params.id);
    const row = Number(req.params.row);
    if (!imp || imp.kind !== "excel" || imp.status !== "ready" || !imp.payload || imp.payload.source === "chat") return next();
    const i = (imp.payload.items || []).find((x) => x.row === row);
    const cells = ((imp.payload.rows || []).find((r) => r.rowNumber === row) || {}).cells;
    if (!i || !cells) return next();
    const areas = await require("../../services/areas").approvedAreas(pool).catch(() => []);
    const place = cells.compound ? await require("../../services/placeSuggest").placeChip(pool, { compound: cells.compound }, lang).catch(() => null) : null;
    const missing = i.kind === "invalid" ? [...new Set([...(i.needs || []), ...Imports.missingCells(cells, lang)])] : [];
    res.set("Cache-Control", "no-store");
    return res.type("html").send(String(editDialogForm(imp, i, cells, lang, { areas, places: new Map([[row, place]]), csrf: req.session.csrf }, { missing })));
  });

  web.get("/import/:id", async (req, res, next) => {
    const lang = langOf(req);
    let imp = await Imports.loadImport(pool, req.session.broker, req.params.id);
    if (!imp) return next();
    // A plan still "applying" is asked about once: one whose server stopped is taken up again, and one that just finished shows its result.
    if (imp.kind === "excel" && imp.status === "applying") {
      await Imports.applyStatus(pool, req.session.broker, imp.id);
      imp = (await Imports.loadImport(pool, req.session.broker, req.params.id)) || imp;
    }
    if (imp.kind === "leads") return res.redirect(303, `/app/leads/import/${imp.id}`);
    if (imp.kind === "excel" && imp.status === "applying") return importPage(req, res, html`${excelPlanPage(imp, lang)}<script src="${assets.url("applypoll.js")}"></script>`);
    imp.canUndo = isManager(req.session.broker) ? await Imports.canUndo(pool, req.session.broker, imp) : false;
    if (imp.kind === "excel" && imp.payload?.source === "chat") {
      // A chat import: the photos of the units that will be updated, so the person can pick which to keep or remove.
      const ids = [...new Set((imp.payload.items || []).map((i) => i.merge?.listing_id || i.listing_id).filter(Boolean))];
      const existing = new Map();
      if (ids.length) {
        const { rows } = await pool.query("SELECT id, listing_id, url FROM listing_images WHERE listing_id = ANY($1::uuid[]) AND agency_id = $2 AND url <> '' ORDER BY position, id", [ids, req.session.broker.agency_id]);
        for (const r of rows) existing.set(r.listing_id, [...(existing.get(r.listing_id) || []), { id: r.id, url: r.url }]);
      }
      const areas = await require("../../services/areas").approvedAreas(pool).catch(() => []);
      const places = await placesOf(pool, imp, lang, req.query || {});
      return importPage(req, res, html`${excelPlanPage(imp, lang, req.query || {}, { existing, areas, places, csrf: req.session.csrf, dataEntry: isDataEntry(req.session.broker) })}<script src="${assets.url("unitBox.js")}"></script><script src="${assets.url("chatreview.js")}"></script>`);
    }
    const stats = imp.kind === "excel" ? Imports.batchStats(imp.payload) : null; // worked out once: the page reuses it
    const typePlaces = imp.kind === "excel" ? await Imports.typeWordPlaces(pool, stats.unknown_types.map((u) => u.value)) : {};
    if (imp.kind === "excel") {
      // Excel rows use the same Edit window as the WhatsApp import (the compound is searched in the list). The window is fetched when
      // its button is pressed, with its own place chip, so the page itself needs no place lookups: they were one query per compound.
      const areas = await require("../../services/areas").approvedAreas(pool).catch(() => []);
      const places = new Map();
      const batchParts = imp.payload?.batch?.id ? await loadBatchParts(pool, req.session.broker, imp.payload.batch.id) : [];
      return importPage(req, res, html`${excelPlanPage(imp, lang, req.query || {}, { typePlaces, areas, places, stats, batchParts, csrf: req.session.csrf, dataEntry: isDataEntry(req.session.broker) })}<script src="${assets.url("unitBox.js")}"></script><script src="${assets.url("chatreview.js")}"></script><script src="${assets.url("wordfields.js")}"></script>`);
    }
    return importPage(req, res, groupPage(imp, lang, Math.min(9999, Number(req.query.cut) || 0)));
  });

  // Edit one row of a ready plan: the whole sheet is planned again with the changed cells (same rules as an upload).
  web.post("/import/:id/edit/:row", importersOnly, async (req, res, next) => {
    const lang = langOf(req);
    const cells = {};
    for (const [k, v] of Object.entries(req.body || {})) if (k.startsWith("c_") && typeof v === "string") cells[k.slice(2)] = v;
    // The structured editor (chat units) also posts the unit box's own fields: place, feature chips.
    const areas = req.body && req.body.compound !== undefined ? await require("../../services/areas").approvedAreas(pool).catch(() => []) : [];
    if (req.body && req.body.compound !== undefined) Object.assign(cells, cellsFromForm(req.body, { areas }));
    const row = Number(req.params.row);
    const ok = await Imports.editExcelRow(pool, req.session.broker, req.params.id, Number(req.params.row), cells, { lang });
    if (!ok) {
      // The plan moved under the edit (another save, a batch change or Apply): say so instead of a blank 404.
      const cur = await Imports.loadImport(pool, req.session.broker, req.params.id);
      if (cur && cur.kind === "excel" && cur.status === "ready" && (cur.payload.items || []).some((i) => i.row === row) && !(cur.payload.applied_rows || []).map(Number).includes(row)) return res.redirect(303, `/app/import/${req.params.id}?edit_conflict=1`);
      return next();
    }
    // A new compound asked for in the window: its Arabic name and map link are kept for after the unit is saved.
    const newPlace = require("../../domain/importEditorCells").newPlaceOf(req.body || {});
    if (newPlace) await Imports.setNewPlace(pool, req.session.broker, req.params.id, Number(req.params.row), newPlace);
    // The photo ticks and order on the page when Save was pressed (sent along by chatreview.js) stay as they were.
    const many = (v) => [].concat(v === undefined ? [] : v).map(String);
    if (req.body[`order_${row}`] !== undefined) {
      await Imports.setPhotoChoice(pool, req.session.broker, req.params.id, row, { order: many(req.body[`order_${row}`]), keep: many(req.body[`keep_${row}`]), drop: many(req.body[`drop_${row}`]) });
    }
    return res.redirect(303, `/app/import/${req.params.id}`);
  });

  // Move one photo to the unit before/after it. The ticks and order on the page come along so nothing is lost.
  web.post("/import/:id/photo-move", importersOnly, async (req, res, next) => {
    const m = /^(\d{1,4}):(\d{1,3}):(prev|next)$/.exec(String(req.body.move || ""));
    if (!m) return next();
    const many = (v) => [].concat(v === undefined ? [] : v).map(String);
    for (const key of Object.keys(req.body || {})) {
      const k = /^order_(\d{1,4})$/.exec(key);
      if (k) await Imports.setPhotoChoice(pool, req.session.broker, req.params.id, Number(k[1]), { order: many(req.body[key]), keep: many(req.body[`keep_${k[1]}`]), drop: many(req.body[`drop_${k[1]}`]) });
    }
    const ok = await Imports.movePhoto(pool, req.session.broker, req.params.id, { row: Number(m[1]), index: Number(m[2]), dir: m[3] });
    if (!ok) return next();
    const back = String(req.body.back || "");
    return res.redirect(303, back.startsWith(`/app/import/${req.params.id}`) ? back : `/app/import/${req.params.id}`);
  });

  // One decision for many rows (rent for the sheet, which price to read, a dollar rate): the sheet is planned again.
  web.post("/import/:id/listing-type", importersOnly, async (req, res, next) => {
    const lang = langOf(req);
    const ok = await Imports.setGroupListingType(pool, req.session.broker, req.params.id, String(req.body.value || ""), { AI, ctx: { pool, broker: req.session.broker, agency: req.session.agency, lang }, lang });
    if (!ok) return next();
    return res.redirect(303, `/app/import/${req.params.id}`);
  });

  web.post("/import/:id/batch", managersOnly, async (req, res, next) => {
    const lang = langOf(req);
    // An unknown word's choice arrives as a field and its value; the service reads "field:value" (a bare type key, compound or ignore as before).
    if (req.body && req.body.action === "type_map" && req.body.field && req.body.value === undefined) {
      const f = String(req.body.field);
      req.body.value = f === "notes" || f === "ignore" ? f : f === "type" ? String(req.body.v_type || "") : f + ":" + String(req.body["v_" + f] || "");
    }
    const out = await Imports.batchExcel(pool, req.session.broker, req.params.id, { action: String(req.body.action || ""), value: String(req.body.value || ""), scope: req.body.scope === "all" ? "all" : "missing", from: String(req.body.from || "").slice(0, 80) }, { lang });
    if (!out) return next();
    if (out.error) return res.redirect(303, `/app/import/${req.params.id}?batch_error=${encodeURIComponent(out.error)}#batch-done`);
    return res.redirect(303, `/app/import/${req.params.id}?batch=${out.touched}#batch-done`);
  });

  // Discard (or restore) units of a chat review: one row, or every row with errors / with no changes, or everything (restore).
  web.post("/import/:id/discard", importersOnly, async (req, res, next) => {
    const scope = ["errors", "unchanged", "all"].includes(req.body?.scope) ? req.body.scope : null;
    const n = await Imports.setDiscarded(pool, req.session.broker, req.params.id, { rows: [].concat(req.body?.row ?? []), scope, on: req.body?.on !== "0" });
    if (n === null) return next();
    return res.redirect(303, `/app/import/${req.params.id}`);
  });

  // Forget what the agency remembered about this chat's posts (every broker, the website and the app): the plan starts plain again.
  web.post("/import/:id/forget-decisions", importersOnly, async (req, res, next) => {
    const n = await Imports.forgetChatDecisions(pool, req.session.broker, req.params.id);
    if (n === null) return next();
    return res.redirect(303, `/app/import/${req.params.id}`);
  });

  web.post("/import/:id/apply", importersOnly, async (req, res, next) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const imp = await Imports.loadImport(pool, broker, req.params.id);
    if (!imp || imp.kind === "leads") return next();
    if (imp.kind === "excel" && unconfirmedSensitiveCols(imp.payload).length) {
      return res.redirect(303, `/app/import/${imp.id}?mapping=confirm`);
    }
    const done = imp.kind === "excel" ? Imports.appliedRows(imp) : new Set();
    const rows = req.body.all === "1" && imp.kind === "excel" ? (imp.payload.items || []).filter((i) => Imports.isReadyRow(imp, i, done)).map((i) => i.row) : [].concat(req.body.rows || []);
    // Chat imports: per row the choice (merge or a new code) and the photos to keep or remove.
    const resolutions = {};
    const photoChoices = {};
    const list = (v) => [].concat(v === undefined ? [] : v).map(String);
    for (const key of Object.keys(req.body || {})) {
      const m = /^(res|code|picked)_(\d{1,4})$/.exec(key);
      if (!m) continue;
      const n = Number(m[2]);
      if (m[1] === "res") resolutions[n] = { ...(resolutions[n] || {}), mode: req.body[key] === "merge" ? "merge" : "new" };
      else if (m[1] === "code") resolutions[n] = { ...(resolutions[n] || {}), code: String(req.body[key] || "").trim().slice(0, 30) };
      else photoChoices[n] = { keep: list(req.body[`keep_${n}`]).map(Number).filter(Number.isInteger), drop: list(req.body[`drop_${n}`]).filter((x) => /^[0-9a-f-]{36}$/.test(x)) };
    }
    // Excel: the rows are saved in the background (the page shows a bar and comes back by itself); a group import is quick and waits.
    const result =
      imp.kind === "excel"
        ? await Imports.startApplyExcel(pool, broker, imp.id, { rows, lang, resolutions, photoChoices })
        : await Imports.applyGroup(pool, broker, imp.id, { rows, lang });
    if (!result) {
      return importPage(req, res, Kit.notice({ tone: "bad", text: html`${L(lang, "الاستيراد ده اتطبق قبل كده أو انتهت صلاحيته.", "This import was already applied or has expired.")} <a href="/app/import/${imp.id}">${L(lang, "عرض", "View")}</a>` }), 409);
    }
    // A small import is finished before the page loads (no flash of the progress bar); a big one is left running and the page polls.
    if (imp.kind === "excel") {
      let timer;
      await Promise.race([Imports.waitForApply(imp.id).catch(() => {}), new Promise((resolve) => (timer = setTimeout(resolve, APPLY_GRACE_MS)))]);
      clearTimeout(timer);
    }
    // Only the lists of a result are counted (an Excel start answers with a status, a limit or a number).
    logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, operation_type: "web_import_apply", metadata: { kind: imp.kind, rows: rows.length, ...Object.fromEntries(Object.entries(result).filter(([, v]) => Array.isArray(v)).map(([k, v]) => [k, v.length])) } });
    return res.redirect(303, `/app/import/${imp.id}#import-result`);
  });

}

module.exports = { register, chatText, TEMPLATE_HEADERS };
