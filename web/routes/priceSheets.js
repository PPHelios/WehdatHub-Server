// web/routes/priceSheets.js — Catalogue prices (Release A, C2), managers: upload a developer's price sheet to a
// project, check the preview (new, changed from → to, no longer listed, invalid, repeated) and apply or discard it;
// announce an increase ("+7% from 1 November"). pricesSection() is the project page's prices card (freshness badge,
// units with price per m², sheets, increases). services/priceSheets.js does the work. Release B C5: a PDF or photos
// of a price list read by AI into the same preview (services/priceReading.js), when the app owner switched it on.
// C9: a project linked to the developer's shared Google Sheet, checked daily (services/sheetSync.js).
"use strict";

const express = require("express");
const Kit = require("../views/kit");

const Stages = require("../../domain/leadStages");
const PriceSheets = require("../../services/priceSheets");
const PriceReading = require("../../services/priceReading");
const SheetSync = require("../../services/sheetSync");
const Reading = require("../../domain/priceReading");
const Catalogue = require("../../services/catalogue");
const Commission = require("../../domain/commission");
const Plans = require("../../domain/plans");
const RateLimit = require("../../lib/rateLimit");
const Sheets = require("../../lib/sheets");
const ImportFailed = require("../../lib/importFailed");
const Session = require("../session");
const { isManager } = require("../../lib/authz");
const { uploads } = require("../uploads");
const { html } = require("../html");
const { icon } = require("../icons");
const { fileDropzone } = require("../views/ui");

const { L } = require("../../lib/copy");
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const money = (n, lang) => (n === null || n === undefined ? "—" : Commission.money(n, lang));
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : "—");
const SHEET = { name: "sheet", maxCount: 1, accept: /^(text\/(csv|plain|comma-separated-values)|application\/(vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet|vnd\.ms-excel|csv|octet-stream|zip))$/ };
const uploadSheet = uploads([SHEET], { maxMb: 5 });
Session.allowMultipart(/^\/catalogue\/projects\/[^/]+\/sheets$/);
const DOC = { name: "doc", maxCount: Reading.MAX_PAGES, accept: /^(application\/pdf|image\/(jpeg|png|webp|heic|heif))$/ };
const uploadDoc = uploads([DOC], { maxMb: 15 });
Session.allowMultipart(/^\/catalogue\/projects\/[^/]+\/sheets\/(read|estimate)$/);

const READ_ERRORS = {
  NOT_XLSX: ["الملف لازم يكون إكسيل .xlsx أو CSV.", "The file must be an .xlsx workbook or a CSV."],
  NOT_TEXT: ["الملف لازم يكون إكسيل .xlsx أو CSV.", "The file must be an .xlsx workbook or a CSV."],
  TOO_LARGE: ["الملف أكبر من 5 ميجا أو بياناته كتير أوي.", "The file is larger than 5 MB or holds too much data."],
  TOO_MANY_ROWS: [`الشيت فيه أكتر من ${Sheets.MAX_ROWS.toLocaleString("en")} صف.`, `The sheet has more than ${Sheets.MAX_ROWS.toLocaleString("en")} rows.`],
  NO_HEADER: ["مش لاقيين صف العناوين (كود الوحدة، النوع، المساحة، السعر…).", "No header row found (unit code, type, area, price…)."],
  NO_PRICE: ["الشيت مفيهوش عمود سعر.", "The sheet has no price column."],
  OFF: ["قراءة ملفات PDF والصور مش مفعّلة لشركتك.", "Reading PDFs and photos isn't switched on for your agency."],
  NO_FILE: ["اختار ملف PDF أو صور.", "Choose a PDF or photos."],
  ONE_PDF: ["ملف PDF واحد بس في المرة.", "One PDF at a time."],
  NOT_PDF: ["الملف ده مش PDF مقروء.", "That file isn't a readable PDF."],
  NOT_SUPPORTED: ["PDF أو صور (JPG / PNG) بس.", "A PDF or photos (JPG / PNG) only."],
  pages_required: ["اكتب أرقام الصفحات اللي فيها الأسعار (مثلاً 2-4).", "Enter the pages that hold the prices (e.g. 2-4)."],
  pages_invalid: ["أرقام الصفحات مش مظبوطة.", "The page numbers aren't valid."],
  too_many_pages: [`${Reading.MAX_PAGES} صفحات بالكتير في المرة.`, `At most ${Reading.MAX_PAGES} pages at a time.`],
  CONFIRM: ["القراية دي كبيرة. اتأكد من عدد الصفحات والتكلفة وادوس اقرا تاني (هتظهر رسالة تأكيد).", "This is a large read. Check the page count and cost, then press Read again and confirm."],
  ALLOWANCE: ["رصيد الشهر مش كفاية للملف ده.", "This month's credits aren't enough for this file."],
  AI_FAILED: ["القراءة فشلت؛ جرب تاني أو حمل شيت إكسيل.", "Reading failed; try again or upload an Excel sheet."],
  NO_ROWS: ["ملقيناش جدول أسعار في الصفحات دي.", "No price table found on those pages."]
};
const ROW_ERRORS = {
  price: ["سعر ناقص أو مش مفهوم", "Missing or unreadable price"],
  currency: ["السعر بعملة أجنبية (لازم جنيه مصري)", "Price in a foreign currency (EGP required)"],
  area: ["مساحة مش مفهومة", "Unreadable area"],
  property_type: ["نوع مش معروف (أو موديل من غير نوع)", "Unknown type (or a model without a type)"],
  status: ["حالة مش مفهومة (متاح / مباع)", "Unreadable status (available / sold)"]
};
const typeLabel = (t) => t || "—";
const areaText = (e, lang) => (e.area ? `${e.area}${e.area_to ? `–${e.area_to}` : ""} ${L(lang, "م²", "m²")}` : "—");

/** The project page's prices card (C2). */
const SYNC_STATUS = {
  same: ["مفيش تغيير", "no change"],
  no_changes: ["مفيش تغيير", "no change"],
  preview: ["فيه تغييرات مستنية مراجعتك", "changes waiting for your review"],
  applied: ["التغييرات اتطبقت", "changes applied"],
  error: ["مش بيتقري", "can't be read"]
};
const SYNC_ERRORS = {
  sheet_link: ["ده مش لينك شيت جوجل صحيح.", "That isn't a valid Google Sheets link."],
  sheet_not_shared: ["الشيت مش متشارك «أي حد معاه اللينك».", "The sheet isn't shared with \"anyone with the link\"."],
  sheet_fetch: ["مقدرناش نوصل للشيت؛ جرب تاني.", "Couldn't reach the sheet; try again."],
  TOO_LARGE: ["الشيت أكبر من 5 ميجا أو بياناته كتير أوي.", "The sheet is larger than 5 MB or holds too much data."],
  NO_HEADER: ["مش لاقيين صف العناوين في الشيت.", "No header row found in the sheet."]
};

/** C9: the project's Google Sheet link, its last check and "Check now" (managers). */
function syncForm(lang, base, project) {
  const s = project.sheet_sync || {};
  const status = s.status ? (SYNC_STATUS[s.status] || SYNC_STATUS.error)[lang === "en" ? 1 : 0] : null;
  return html`<details class="stack" data-sheet-sync${s.id ? html` open` : ""}><summary>${icon("link", 16)} ${L(lang, "ربط بشيت جوجل من المطور", "Link the developer's Google Sheet")}</summary>
    <form method="post" action="${base}/sheet-sync" class="stack">
      <label>${L(lang, "لينك الشيت (متشارك «أي حد معاه اللينك»)", "Sheet link (shared with \"anyone with the link\")")} <input name="url" type="url" dir="ltr" maxlength="500" value="${s.url || ""}" placeholder="https://docs.google.com/spreadsheets/d/…"></label>
      <label class="check"><input type="checkbox" name="auto_apply" value="1"${s.auto_apply ? html` checked` : ""}> ${L(lang, "طبّق التغييرات لوحدها (من غير ما أراجع)", "Apply changes on their own (without my review)")}</label>
      <p class="muted">${L(lang, "بنقرا الشيت مرة كل يوم. لو اتغير بتجيلك معاينة تراجعها، أو بيتطبق لوحده لو علّمت فوق. الوحدات اللي اختفت من الشيت مش بتتعلم مباعة لوحدها أبداً. سيبه فاضي عشان تشيل الربط.", "We read the sheet once a day. When it changes you get a preview to review, or it applies on its own if ticked. Units that disappear from the sheet are never marked sold automatically. Leave it empty to remove the link.")}</p>
      ${Kit.button({ label: L(lang, "احفظ الربط", "Save link"), variant: "quiet" })}
    </form>
    ${s.id ? html`<p data-sync-status="${s.status || "never"}">${L(lang, "آخر مراجعة", "Last check")}: <span dir="ltr">${s.checked_at ? Stages.toCairoLocal(s.checked_at).replace("T", " ") : "—"}</span>${status ? ` · ${status}` : ""}${s.status === "error" && SYNC_ERRORS[s.error] ? ` (${SYNC_ERRORS[s.error][lang === "en" ? 1 : 0]})` : ""}${s.status === "preview" && s.sheet_id ? html` · <a href="${base}/sheets/${s.sheet_id}">${L(lang, "راجع", "Review")}</a>` : ""}</p>
    <form method="post" action="${base}/sheet-sync/check">${Kit.button({ label: L(lang, "راجع دلوقتي", "Check now"), variant: "quiet" })}</form>` : ""}
  </details>`;
}

/** The AI reader's form (C5): only when the owner switched it on for the agency. */
function readForm(lang, base, reading) {
  if (!reading?.enabled) return "";
  return html`<form method="post" action="${base}/sheets/read" enctype="multipart/form-data" class="stack" data-ai-read>
    <label>${icon("spark", 15)} ${L(lang, "أو حمل قايمة الأسعار PDF أو صورها", "Or upload the price list as a PDF or photos")} <input type="file" name="doc" accept="application/pdf,image/jpeg,image/png,image/webp" multiple required></label>
    <label>${L(lang, "صفحات الأسعار في الـ PDF", "Price pages in the PDF")} <input name="pages" dir="ltr" placeholder="2-4, 7" maxlength="40"></label>
    <input type="hidden" name="confirmed" value="0" data-confirmed>
    <p class="muted" data-ai-estimate aria-live="polite">${L(lang, `كل صفحة = ${reading.credits_per_page} رصيد (المتبقي ${reading.credits_left}). اختار الملف والصفحات وهيظهر التكلفة بالظبط قبل ما تدوس.`, `Each page = ${reading.credits_per_page} credits (${reading.credits_left} left). Pick the file and pages and the exact cost shows before you press.`)}</p>
    <p class="muted" data-pages-left="${reading.left}">${L(lang, `افتح الملف واكتب أرقام صفحات جداول الأسعار بس (${Reading.MAX_PAGES} بالكتير). الرصيد يكفي لـ ${reading.left} صفحة الشهر الحالي. الذكاء الاصطناعي بينقل اللي مكتوب بس، وهتراجع كل حاجة قبل الحفظ.`, `Open the file and enter only the pages with price tables (at most ${Reading.MAX_PAGES}). Your credits cover ${reading.left} pages this month. The AI copies only what the page shows, and you check everything before it is saved.`)}</p>
    ${Kit.button({ label: html`${L(lang, "اقرا وراجع قبل الحفظ", "Read and preview")} <span class="muted" data-estimate-cost></span>`, variant: "quiet" })}
  </form>`;
}

function pricesSection(lang, manager, { project, units, sheets, increases, phases, reading = null, assets = null, now = new Date() }) {
  const base = `/app/catalogue/projects/${project.id}`;
  const fresh = PriceSheets.freshness(project, { now });
  const badge = project.prices_updated_at
    ? html`<p data-prices-fresh="${fresh}">${fresh === "stale" ? icon("bell", 15) : icon("tag", 15)} ${L(lang, "الأسعار من شيت", "Prices from the sheet of")} <span dir="ltr">${day(project.prices_updated_at)}</span>${fresh === "stale" ? html` · <strong>${L(lang, "عدى عليها أكتر من 30 يوم، السعر ممكن يكون اتغير", "over 30 days old; prices may have changed")}</strong>` : ""}</p>`
    : html`<p class="muted" data-prices-fresh="none">${L(lang, "لسه مفيش شيت أسعار للمشروع ده.", "No price sheet for this project yet.")}</p>`;
  const priced = units.filter((u) => u.price_value);
  return html`<section class="ui-card" id="prices">
  <h2>${icon("tag", 18)} ${L(lang, "الأسعار", "Prices")}</h2>
  ${badge}
  ${priced.length ? html`<div class="scroll"><table><thead><tr><th>${L(lang, "الكود", "Code")}</th><th>${L(lang, "كود المطور", "Developer code")}</th><th>${L(lang, "النوع", "Type")}</th><th>${L(lang, "المساحة", "Area")}</th><th>${L(lang, "السعر", "Price")}</th><th>${L(lang, "للمتر", "Per m²")}</th></tr></thead>
  <tbody>${priced.map((u) => html`<tr data-unit-price="${u.code}"><td><a href="/app/units/${encodeURIComponent(u.code)}">${u.code}</a></td><td dir="ltr">${u.developer_unit_code || (u.inventory_type === "developer_model" ? L(lang, "موديل", "Model") : "—")}</td><td>${typeLabel(u.property_type)}${u.bedrooms !== null && u.bedrooms !== undefined ? ` · ${u.bedrooms} ${L(lang, "غرف", "bd")}` : ""}</td><td dir="ltr">${u.area_value ? `${Number(u.area_value)}${u.details?.area_to ? `–${u.details.area_to}` : ""}` : "—"}</td><td>${u.details?.price_from ? L(lang, "من ", "from ") : ""}${money(Number(u.price_value), lang)}${u.status === "sold" ? html` <span class="muted">(${L(lang, "مباعة", "sold")})</span>` : ""}</td><td>${u.area_value ? money(Math.round(Number(u.price_value) / Number(u.area_value)), lang) : "—"}</td></tr>`)}</tbody></table></div>` : ""}
  ${manager ? html`<form method="post" action="${base}/sheets" enctype="multipart/form-data" class="stack" data-sheet-upload data-people-grid data-grid-url="${base}/sheets/grid" data-no-split="1" data-progress>
    ${fileDropzone({ name: "sheet", accept: ".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", label: L(lang, "حمل شيت المطور (.xlsx أو CSV)", "Upload the developer's sheet (.xlsx or CSV)"), hint: L(lang, `XLSX أو CSV · لحد ${Sheets.MAX_ROWS.toLocaleString("en")} صف (CSV لحد 5 ميجا)`, `XLSX or CSV · up to ${Sheets.MAX_ROWS.toLocaleString("en")} rows (CSV up to 5 MB)`), lang })}
    <p class="muted">${L(lang, "الأعمدة: كود الوحدة، النوع، المبنى أو المرحلة، الدور، المساحة (أو من–إلى)، الغرف، الحديقة، الروف، السعر، الحالة. صف من غير كود = موديل «يبدأ من». هتشوف الجديد والمتغير قبل أي حفظ.", "Columns: unit code, type, building or phase, floor, area (or from–to), bedrooms, garden, roof, price, status. A row without a code is a model (\"from\" price). You see what is new and what changed before anything is saved.")}</p>
    <p class="muted">${L(lang, "المطلوب في كل صف: السعر بس.", "Required in each row: the price only.")} <a href="/app/static/samples/price-sheet-sample.csv" download>${L(lang, "نزّل شيت مثال", "Download a sample sheet")}</a></p>
    <div data-pg-status hidden></div>
    ${Kit.button({ label: L(lang, "معاينة الشيت", "Preview the sheet"), variant: "quiet" })}
  </form>
  ${assets ? html`<script src="${assets.url("zipread.js")}" defer></script><script src="${assets.url("xlsxread.js")}" defer></script><script src="${assets.url("peopleImport.js")}" defer></script>` : ""}
  ${readForm(lang, base, reading)}
  ${syncForm(lang, base, project)}
  <form method="post" action="${base}/increases" class="row" data-increase-form>
    <label>${L(lang, "زيادة معلنة %", "Announced change %")} <input name="pct" required inputmode="decimal" dir="ltr" size="5" placeholder="7"></label>
    <label>${L(lang, "من يوم", "From")} <input name="effective_on" type="date" required value="${Stages.cairoDay()}"></label>
    ${phases.length ? html`<label>${L(lang, "المرحلة", "Phase")} <select name="phase_id"><option value="">${L(lang, "كل المشروع", "Whole project")}</option>${phases.map((p) => html`<option value="${p.id}">${p.name}</option>`)}</select></label>` : ""}
    ${Kit.button({ label: L(lang, "سجّل الزيادة", "Schedule it"), variant: "quiet" })}
  </form>
  <p class="muted">${L(lang, "في اليوم ده كل وحدات المشروع (أو المرحلة) المتاحة بتزيد بالنسبة دي، مقربة لأقرب 1,000. اكتب -5 للتخفيض. لو اخترت النهاردة هتتطبق فوراً.", "On that date every available unit of the project (or phase) moves by that %, rounded to the nearest 1,000. Type -5 for a cut. Picking today applies immediately.")}</p>` : ""}
  ${increases.length ? html`<ul>${increases.map((i) => html`<li data-increase="${i.id}" data-increase-status="${i.status}">${Number(i.pct) > 0 ? "+" : ""}${Number(i.pct)}% · <span dir="ltr">${day(i.effective_on)}</span>${i.phase_name ? ` · ${i.phase_name}` : ""} · ${i.status === "applied" ? L(lang, `اتطبقت على ${i.units ?? 0} وحدة`, `applied to ${i.units ?? 0} units`) : L(lang, "مستنية ميعادها", "scheduled")}${manager && i.status === "scheduled" ? html` <form method="post" action="${base}/increases/${i.id}/cancel" class="inline" data-confirm="${L(lang, `تلغي زيادة ${Number(i.pct)}%؟ مش هينفع ترجع.`, `Cancel the ${Number(i.pct)}% increase? This can't be undone.`)}">${Kit.button({ label: L(lang, "إلغاء", "Cancel"), variant: "quiet", size: "sm" })}</form>` : ""}</li>`)}</ul>` : ""}
  ${manager && sheets.length ? html`<details><summary>${L(lang, "الشيتات السابقة", "Earlier sheets")}</summary><ul>${sheets.map((s) => html`<li data-sheet="${s.id}"><span dir="ltr">${day(s.created_at)}</span> · ${s.file_name || "—"} · ${s.status === "applied" ? L(lang, "اتطبق", "applied") : html`<a href="${base}/sheets/${s.id}">${L(lang, "معاينة", "preview")}</a>`} · ${L(lang, "جديد", "new")} ${s.summary?.new ?? 0} · ${L(lang, "متغير", "changed")} ${s.summary?.changed ?? 0}</li>`)}</ul></details>` : ""}
</section>`;
}

function previewPage(lang, project, sheet) {
  const base = `/app/catalogue/projects/${project.id}`;
  const by = (a) => sheet.entries.filter((e) => e.action === a);
  const s = sheet.summary || {};
  const errText = (e) => ROW_ERRORS[e]?.[lang === "en" ? 1 : 0] || require("../../lib/errorText").ofOrGeneric(e, lang);
  const row = (e, extra = "") => html`<tr><td dir="ltr">${e.rowNumber ?? ""}</td><td dir="ltr">${e.dev_code || L(lang, "موديل", "Model")}</td><td>${typeLabel(e.property_type)}${e.bedrooms !== null && e.bedrooms !== undefined ? ` · ${e.bedrooms}` : ""}</td><td dir="ltr">${areaText(e, lang)}</td>${extra}</tr>`;
  const live = sheet.status === "preview";
  return html`<p>${Kit.button({ href: `${base}#prices`, label: project.name, icon: "back", variant: "quiet", size: "sm" })}</p>
${Kit.pageHeading({ title: L(lang, "مراجعة شيت الأسعار", "Price sheet preview"), glyph: "tag" })}
${sheet.source === "ai" ? Kit.notice({ tone: "info", data: { "ai-sheet": true }, text: html`${L(lang, "الأسعار دي اتقرت بالذكاء الاصطناعي من الملف؛ راجعها مع الملف قبل التطبيق. رقم الصف = الصفحة × 1000 + الصف.", "These prices were read by AI from the file; check them against it before applying. Row number = page × 1000 + row.")}${sheet.summary?.ai?.failed?.length ? html` <strong>${L(lang, `صفحات متقرتش: ${sheet.summary.ai.failed.join("، ")}`, `Pages not read: ${sheet.summary.ai.failed.join(", ")}`)}</strong>` : ""}` }) : ""}
<p class="muted">${sheet.file_name || ""} · <span dir="ltr">${day(sheet.created_at)}</span>${live ? "" : html` · <strong>${sheet.status === "applied" ? L(lang, "اتطبق", "Applied") : L(lang, "اتلغى", "Discarded")}</strong>`}</p>
<p data-summary>${s.new || 0} ${L(lang, "جديد", "new")} · ${s.changed || 0} ${L(lang, "متغير", "changed")} · ${s.removed || 0} ${L(lang, "مش موجود في الشيت", "no longer listed")} · ${s.same || 0} ${L(lang, "زي ما هو", "unchanged")} · ${(s.invalid || 0) + (s.repeated || 0)} ${L(lang, "صفوف فيها مشكلة", "rows with problems")}</p>
${s.unmapped?.length ? html`<p class="muted">${L(lang, "أعمدة اتجاهلت", "Ignored columns")}: ${s.unmapped.join(L(lang, "، ", ", "))}</p>` : ""}
<form method="post" action="${base}/sheets/${sheet.id}/apply" class="stack">
${by("new").length ? html`<section class="ui-card"><h2>${icon("plus", 16)} ${L(lang, "وحدات جديدة", "New units")}</h2><div class="scroll"><table><thead><tr><th>#</th><th>${L(lang, "كود المطور", "Developer code")}</th><th>${L(lang, "النوع", "Type")}</th><th>${L(lang, "المساحة", "Area")}</th><th>${L(lang, "السعر", "Price")}</th><th>${L(lang, "للمتر", "Per m²")}</th></tr></thead><tbody>${by("new").map((e) => row(e, html`<td data-new-price>${e.price_from ? L(lang, "من ", "from ") : ""}${money(e.price, lang)}</td><td>${money(e.per_m2, lang)}</td>`))}</tbody></table></div></section>` : ""}
${by("changed").length ? html`<section class="ui-card"><h2>${icon("edit", 16)} ${L(lang, "اتغيرت", "Changed")}</h2><div class="scroll"><table><thead><tr><th>#</th><th>${L(lang, "كود المطور", "Developer code")}</th><th>${L(lang, "النوع", "Type")}</th><th>${L(lang, "المساحة", "Area")}</th><th>${L(lang, "السعر", "Price")}</th><th>${L(lang, "الحالة", "Status")}</th></tr></thead><tbody>${by("changed").map((e) => row(e, html`<td data-changed="${e.code}">${money(e.old_price, lang)} → <strong>${money(e.price, lang)}</strong></td><td>${e.sold ? Kit.tag({ tone: "bad", text: L(lang, "مباعة", "Sold") }) : e.old_status === "sold" ? Kit.tag({ tone: "ok", text: L(lang, "رجعت متاحة", "Available again") }) : ""}</td>`))}</tbody></table></div></section>` : ""}
${by("removed").length ? html`<section class="ui-card"><h2>${L(lang, "مش موجودة في الشيت الجديد", "No longer listed")}</h2><p class="muted">${L(lang, "علّم اللي اتباعت عشان تختفي من البحث. اللي مش متعلم بيفضل زي ما هو.", "Tick the ones that sold so they leave search. Unticked ones stay as they are.")}</p><div class="stack">${by("removed").map((e) => html`<label class="check"><input type="checkbox" name="sold" value="${e.listing_id}"${live ? "" : " disabled"}> <span>${e.code}${e.dev_code ? ` · ${e.dev_code}` : ""} · ${typeLabel(e.property_type)} · ${money(e.old_price, lang)}</span></label>`)}</div></section>` : ""}
${by("invalid").length || by("repeated").length ? html`<section class="ui-card"><h2>${icon("bell", 16)} ${L(lang, "صفوف مش هتتحفظ", "Rows that will not be saved")}</h2><ul>${by("invalid").map((e) => html`<li data-invalid-row="${e.rowNumber}">${L(lang, "صف", "Row")} ${e.rowNumber}: ${errText(e.error)}</li>`)}${by("repeated").map((e) => html`<li data-repeated-row="${e.rowNumber}">${L(lang, "صف", "Row")} ${e.rowNumber}: ${L(lang, `الكود ${e.dev_code || ""} متكرر في الشيت`, `code ${e.dev_code || ""} appears twice in the sheet`)}</li>`)}</ul><p>${Kit.button({ href: `${base}/sheets/${sheet.id}/failed.xlsx`, label: L(lang, "نزّل الصفوف اللي فيها مشكلة (.xlsx)", "Download problem rows (.xlsx)"), icon: "spreadsheet", variant: "quiet", size: "sm", attrs: { download: true } })}</p></section>` : ""}
${live ? html`${Kit.button({ label: L(lang, "تطبيق الشيت", "Apply the sheet") })}` : ""}
</form>
${live ? html`<form method="post" action="${base}/sheets/${sheet.id}/discard" data-confirm="${L(lang, `تلغي الشيت ${sheet.file_name || ""}؟ مش هينفع ترجع.`, `Discard the sheet ${sheet.file_name || ""}? This can't be undone.`)}">${Kit.button({ label: L(lang, "إلغاء الشيت", "Discard"), variant: "quiet" })}</form>` : ""}`;
}

function register(web, { pool, page }) {
  const forbidden = (req, res) => res.status(403).type("text/plain").send(L(langOf(req), "للمديرين بس", "Managers only"));
  const notFound = (req, res) => res.status(404).type("text/plain").send(L(langOf(req), "مش موجود", "Not found"));
  const back = (req, extra) => `/app/catalogue/projects/${req.params.id}?${extra}#prices`;
  const projectOf = async (req) => (await Catalogue.getProject(pool, req.session.broker, req.params.id))?.project || null;

  web.post("/catalogue/projects/:id/sheets/grid", express.json({ limit: "6mb" }), async (req, res) => {
    const lang = langOf(req);
    const broker = req.session.broker;
    const say = (status, message) => res.status(status).json({ message });
    if (!isManager(broker)) return say(403, L(lang, "للمديرين بس", "Managers only"));
    const gate = await RateLimit.hit(pool, `upload:broker:${broker.id}`, RateLimit.LIMITS.uploadBroker);
    if (!gate.allowed) return say(429, L(lang, "حملت ملفات كتير. استنى شوية.", "Too many uploads. Wait a moment."));
    const r = await PriceSheets.uploadGrid(pool, broker, req.params.id, req.body?.tabs, { fileName: String(req.body?.filename || "").slice(0, 200) });
    if (r.error === "forbidden") return say(403, L(lang, "للمديرين بس", "Managers only"));
    if (r.error === "not_found") return say(404, L(lang, "مش موجود", "Not found"));
    if (r.error) return say(422, (READ_ERRORS[r.error] || READ_ERRORS.NO_HEADER)[lang === "en" ? 1 : 0]);
    return res.json({ url: `/app/catalogue/projects/${req.params.id}/sheets/${r.sheet.id}` });
  });

  web.post("/catalogue/projects/:id/sheets", uploadSheet, async (req, res) => {
    const lang = langOf(req);
    const broker = req.session.broker;
    if (!isManager(broker)) return forbidden(req, res);
    const gate = await RateLimit.hit(pool, `upload:broker:${broker.id}`, RateLimit.LIMITS.uploadBroker);
    if (!gate.allowed) return res.status(429).type("text/plain").send(L(lang, "حملت ملفات كتير. استنى شوية.", "Too many uploads. Wait a moment."));
    const file = req.files?.sheet?.[0];
    if (!file || !/\.(xlsx|csv)$/i.test(String(file.originalname || ""))) return res.redirect(303, back(req, "sheet_error=NOT_XLSX"));
    const r = await PriceSheets.upload(pool, broker, req.params.id, file.buffer, { fileName: file.originalname });
    if (r.error === "forbidden") return forbidden(req, res);
    if (r.error === "not_found") return notFound(req, res);
    if (r.error) return res.redirect(303, back(req, `sheet_error=${encodeURIComponent(r.error)}`));
    return res.redirect(303, `/app/catalogue/projects/${req.params.id}/sheets/${r.sheet.id}`);
  });

  web.post("/catalogue/projects/:id/sheets/read", uploadDoc, async (req, res) => {
    const lang = langOf(req);
    const broker = req.session.broker;
    if (!isManager(broker)) return forbidden(req, res);
    const gate = await RateLimit.hit(pool, `upload:broker:${broker.id}`, RateLimit.LIMITS.uploadBroker);
    if (!gate.allowed) return res.status(429).type("text/plain").send(L(lang, "حملت ملفات كتير. استنى شوية.", "Too many uploads. Wait a moment."));
    // A large read needs the manager's yes to the page count and cost (the form asks; this keeps a form without it honest).
    if (req.body.confirmed !== "1") {
      const e = await PriceReading.estimate(pool, broker, req.params.id, { files: req.files?.doc || [], pages: req.body.pages });
      if (e.ok && e.confirm) return res.redirect(303, back(req, `sheet_error=CONFIRM&needed=${e.credits}&left=${e.left}`));
    }
    const r = await PriceReading.read(pool, broker, req.params.id, { files: req.files?.doc || [], pages: req.body.pages });
    if (r.error === "forbidden") return forbidden(req, res);
    if (r.error === "not_found") return notFound(req, res);
    if (r.error) return res.redirect(303, back(req, `sheet_error=${encodeURIComponent(r.error)}${r.error === "ALLOWANCE" ? `&left=${r.left}&needed=${r.needed}` : ""}`));
    return res.redirect(303, `/app/catalogue/projects/${req.params.id}/sheets/${r.sheet.id}`);
  });

  // The cost of a read before the button: the pages, their credits against what is left, and a warning when this agency read them before (no AI call).
  web.post("/catalogue/projects/:id/sheets/estimate", uploadDoc, async (req, res) => {
    const lang = langOf(req);
    const broker = req.session.broker;
    if (!isManager(broker)) return res.status(403).json({ error: "forbidden" });
    const r = await PriceReading.estimate(pool, broker, req.params.id, { files: req.files?.doc || [], pages: req.body.pages });
    if (r.error) return res.json({ error: r.error, text: (READ_ERRORS[r.error] || ["", ""])[lang === "en" ? 1 : 0] });
    const text = L(
      lang,
      `${r.pages} صفحة = ${r.credits} رصيد. المتبقي ${r.left}${r.enough ? "" : " — مش كفاية، اطلب رصيد زيادة من صفحة الباقة"}.${r.repeat ? " الشركة قرت الملف ده قبل كده، والرصيد بيتحسب تاني." : ""}`,
      `${r.pages} page(s) = ${r.credits} credits. ${r.left} left${r.enough ? "" : " — not enough, ask for more on the Plan page"}.${r.repeat ? " Your agency already read this document; it is charged again." : ""}`
    );
    return res.json({ ...r, text });
  });

  web.post("/catalogue/projects/:id/sheet-sync", async (req, res) => {
    const r = await SheetSync.setLink(pool, req.session.broker, req.params.id, { url: req.body.url, autoApply: req.body.auto_apply === "1" });
    if (r.error === "forbidden") return forbidden(req, res);
    if (r.error === "not_found") return notFound(req, res);
    if (r.error) return res.redirect(303, back(req, `sync_error=${r.error}`));
    if (!r.sync.id) return res.redirect(303, back(req, "sync=removed"));
    // Check straight away, so a wrong link shows now rather than tomorrow.
    const c = await SheetSync.checkNow(pool, req.session.broker, req.params.id);
    return res.redirect(303, c.status === "error" ? back(req, `sync_error=${c.error}`) : back(req, `sync=${c.status}`));
  });

  web.post("/catalogue/projects/:id/sheet-sync/check", async (req, res) => {
    const c = await SheetSync.checkNow(pool, req.session.broker, req.params.id);
    if (c.error === "forbidden") return forbidden(req, res);
    if (c.error === "not_found") return notFound(req, res);
    if (c.status === "preview") return res.redirect(303, `/app/catalogue/projects/${req.params.id}/sheets/${c.sheet.id}`);
    return res.redirect(303, c.status === "error" ? back(req, `sync_error=${c.error}`) : back(req, `sync=${c.status}`));
  });

  web.get("/catalogue/projects/:id/sheets/:sid/failed.xlsx", async (req, res) => {
    const lang = langOf(req);
    const broker = req.session.broker;
    if (!isManager(broker)) return forbidden(req, res);
    const project = await projectOf(req);
    const sheet = project && (await PriceSheets.getSheet(pool, broker, project.id, req.params.sid));
    if (!sheet) return notFound(req, res);
    const errText = (e) => ROW_ERRORS[e]?.[lang === "en" ? 1 : 0] || require("../../lib/errorText").ofOrGeneric(e, lang);
    const rows = [];
    for (const e of sheet.entries || []) {
      if (e.action === "invalid") {
        rows.push({
          row: e.rowNumber ?? "",
          dev_code: e.raw?.dev_code || "",
          type: e.raw?.property_type || "",
          area: e.raw?.area || "",
          price: e.raw?.price || e.raw?.price_from || "",
          reason: errText(e.error)
        });
      } else if (e.action === "repeated") {
        rows.push({
          row: e.rowNumber ?? "",
          dev_code: e.dev_code || "",
          type: e.property_type || "",
          area: e.area || "",
          price: e.price || "",
          reason: L(lang, `الكود ${e.dev_code || ""} متكرر في الشيت`, `code ${e.dev_code || ""} appears twice in the sheet`)
        });
      }
    }
    if (!rows.length) return res.status(404).type("text/plain").send(L(lang, "مفيش صفوف فيها مشكلة.", "No problem rows."));
    const { buffer } = await ImportFailed.simpleFailedWorkbook(rows, [
      { key: "row", ar: "صف", en: "Row", width: 10 },
      { key: "dev_code", ar: "كود المطور", en: "Developer code", width: 18 },
      { key: "type", ar: "النوع", en: "Type", width: 18 },
      { key: "area", ar: "المساحة", en: "Area", width: 14 },
      { key: "price", ar: "السعر", en: "Price", width: 18 },
      { key: "reason", ar: "السبب", en: "Reason", width: 42 }
    ], { lang });
    res.type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.set("Content-Disposition", 'attachment; filename="price-sheet-failed.xlsx"');
    return res.send(buffer);
  });

  web.get("/catalogue/projects/:id/sheets/:sid", async (req, res) => {
    const broker = req.session.broker;
    if (!isManager(broker)) return forbidden(req, res);
    const project = await projectOf(req);
    const sheet = project && (await PriceSheets.getSheet(pool, broker, project.id, req.params.sid));
    if (!sheet) return notFound(req, res);
    return page(req, res, { title: L(langOf(req), "معاينة الشيت", "Sheet preview"), body: previewPage(langOf(req), project, sheet) });
  });

  web.post("/catalogue/projects/:id/sheets/:sid/apply", async (req, res) => {
    const lang = langOf(req);
    const r = await PriceSheets.apply(pool, req.session.broker, req.params.id, req.params.sid, { markSold: [].concat(req.body.sold || []) });
    if (r.error === "forbidden") return forbidden(req, res);
    if (r.error === "not_found") return notFound(req, res);
    if (r.error === "unit_limit") return res.status(403).type("text/plain").send(Plans.unitLimitText(r.limit, lang));
    if (r.error && r.error !== "stale") return res.status(422).type("text/plain").send(L(lang, "مقدرناش نطبق الشيت وماحصلش أي تغيير. جرّب تاني أو راجع الصفوف.", "Could not apply the sheet. Nothing was changed. Try again or check the rows."));
    if (r.error) return res.status(409).type("text/plain").send(L(lang, "الشيت ده اتطبق أو اتلغى قبل كده.", "This sheet was already applied or discarded."));
    return res.redirect(303, back(req, `applied=${r.created}.${r.updated}.${r.sold}`));
  });

  web.post("/catalogue/projects/:id/sheets/:sid/discard", async (req, res) => {
    const r = await PriceSheets.discard(pool, req.session.broker, req.params.id, req.params.sid);
    if (r.error === "forbidden") return forbidden(req, res);
    if (r.error) return notFound(req, res);
    return res.redirect(303, back(req, "discarded=1"));
  });

  web.post("/catalogue/projects/:id/increases", async (req, res) => {
    const r = await PriceSheets.scheduleIncrease(pool, req.session.broker, req.params.id, { pct: req.body.pct, effectiveOn: req.body.effective_on, phaseId: req.body.phase_id || null });
    if (r.error === "forbidden") return forbidden(req, res);
    if (r.error === "not_found") return notFound(req, res);
    if (r.error) return res.redirect(303, back(req, `increase_error=${encodeURIComponent(r.field)}`));
    return res.redirect(303, back(req, r.applied ? `increased=${r.applied.units}` : "scheduled=1"));
  });

  web.post("/catalogue/projects/:id/increases/:iid/cancel", async (req, res) => {
    const r = await PriceSheets.cancelIncrease(pool, req.session.broker, req.params.id, req.params.iid);
    if (r.error === "forbidden") return forbidden(req, res);
    if (r.error) return notFound(req, res);
    return res.redirect(303, back(req, "saved=1"));
  });
}

/** The notice for the redirects above (shown on the project page). */
function pricesNotice(query, lang) {
  if (query.sheet_error) {
    const extra = query.sheet_error === "ALLOWANCE" ? L(lang, ` محتاج ${Number(query.needed) || 0} وفاضل ${Number(query.left) || 0}.`, ` Needs ${Number(query.needed) || 0}, ${Number(query.left) || 0} left.`) : "";
    return Kit.notice({ tone: "bad", text: html`${(READ_ERRORS[query.sheet_error] || READ_ERRORS.NOT_XLSX)[lang === "en" ? 1 : 0]}${extra}` });
  }
  if (query.sync_error) return Kit.notice({ tone: "bad", text: (SYNC_ERRORS[query.sync_error] || SYNC_ERRORS.sheet_fetch)[lang === "en" ? 1 : 0] });
  if (query.sync) {
    const text = { removed: ["الربط اتشال.", "Link removed."], same: ["الشيت زي ما هو.", "The sheet hasn't changed."], no_changes: ["مفيش تغيير في الأسعار.", "No price changes."], applied: ["التغييرات اتطبقت من الشيت.", "Changes applied from the sheet."] }[query.sync];
    if (text) return Kit.notice({ tone: "ok", text: text[lang === "en" ? 1 : 0] });
  }
  if (query.increase_error) return Kit.notice({ tone: "bad", text: query.increase_error === "pct" ? L(lang, "النسبة رقم بين -50 و 100 (ومش صفر).", "The % is a number from -50 to 100 (not zero).") : L(lang, "اختار اليوم.", "Pick the date.") });
  if (query.applied) {
    const [c, u, s] = String(query.applied).split(".").map((n) => Number(n) || 0);
    return Kit.notice({ tone: "ok", text: html`${L(lang, `اتطبق: ${c} جديد، ${u} اتغير، ${s} اتعلم مباع.`, `Applied: ${c} new, ${u} changed, ${s} marked sold.`)}` });
  }
  if (query.increased) return Kit.notice({ tone: "ok", text: html`${L(lang, `اتطبقت على ${Number(query.increased) || 0} وحدة.`, `Applied to ${Number(query.increased) || 0} units.`)}` });
  if (query.scheduled) return Kit.notice({ tone: "ok", text: L(lang, "الزيادة اتسجلت وهتتطبق في ميعادها.", "Scheduled; it applies on its date.") });
  if (query.discarded) return Kit.notice({ tone: "ok", text: L(lang, "الشيت اتلغى.", "Sheet discarded.") });
  return null;
}

module.exports = { register, pricesSection, pricesNotice };
