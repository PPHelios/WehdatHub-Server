// web/views/leads.js — Lead pages: the list row, the add form (fill from a message or a voice note),
// the lead card with real Call and WhatsApp buttons, and the timeline. Every value goes through html``.
"use strict";

const Kit = require("./kit");

const { icon } = require("../icons");
const Card = require("../../domain/leadCard");
const Stages = require("../../domain/leadStages");
const Phone = require("../../domain/phone");
const { PROPERTY_TYPES } = require("../../domain/fieldRules");
const Places = require("../../domain/places");
const { typeLabel } = require("../../domain/describe");
const { phoneField } = require("./phoneHelp");
const CHECK = 'hx-post="/app/leads/check" data-no-lock hx-trigger="change" hx-target="#dup" hx-include="#lead-form"';
const Credits = require("../../services/credits");
const { html, raw, phoneOrText } = require("../html");
const { assignee } = require("./assignee");

const { L } = require("../../lib/copy");
const sel = (on) => (on ? raw(" selected") : "");
const chk = (on) => (on ? raw(" checked") : "");
const WHEN_OPTS = { timeZone: "Africa/Cairo", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" };
const WHEN_EN = new Intl.DateTimeFormat("en-GB", WHEN_OPTS);
const WHEN_AR = new Intl.DateTimeFormat("ar-EG-u-nu-latn", WHEN_OPTS);
// The year shows only when it is not this one (a follow-up set for next year, an old entry).
const WHEN_YEAR = { en: new Intl.DateTimeFormat("en-GB", { ...WHEN_OPTS, year: "numeric" }), ar: new Intl.DateTimeFormat("ar-EG-u-nu-latn", { ...WHEN_OPTS, year: "numeric" }) };
const cairoYear = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", year: "numeric" });
function when(d, lang) {
  if (!d) return "";
  const at = new Date(d);
  if (cairoYear.format(at) !== cairoYear.format(new Date())) return WHEN_YEAR[lang === "en" ? "en" : "ar"].format(at);
  return (lang === "en" ? WHEN_EN : WHEN_AR).format(at);
}
const leadPath = (lead, sub = "") => `/app/leads/${Card.refLabel(lead.ref)}${sub}`;

// Same colours as the app's stageTone (components/LeadCard.tsx).
const stageTone = (stage) => (stage === "won" || stage === "new" ? "ok" : stage === "negotiation" || stage === "reservation" ? "warn" : stage === "lost" || stage === "junk" ? "neutral" : stage === "future_opportunity" ? "accent" : "");

function leadSource(lead, lang) {
  const source = Stages.sourceLabel(lead.source, lang) || L(lang, "من غير مصدر", "No source");
  return html`<span class="lead-source">${icon("tag", 14)} ${L(lang, "المصدر", "Source")} · <bdi>${source}</bdi></span>`;
}

function leadRow(lead, lang, { manager = false, now = new Date(), selectable = false, backTo = "/app/leads", canNudge = false } = {}) {
  const overdue = lead.follow_up_status === "open" && new Date(lead.next_follow_up_at) < now;
  const phone = (lead.phones || [])[0];
  const digits = phone ? String(phone).replace(/\D/g, "") : "";
  return html`<li class="ui-card leadcard${overdue ? " is-overdue" : ""}" data-lead="${Card.refLabel(lead.ref)}">
  ${selectable ? html`<input class="pick" form="lead-bulk" type="checkbox" name="lead" value="${Card.refLabel(lead.ref)}:${lead.version}" aria-label="${L(lang, "اختار", "Select")} ${Card.refLabel(lead.ref)}">` : ""}

  <a class="lc-main" href="${leadPath(lead)}">
    <span class="lc-top"><strong>${phoneOrText(Card.displayName(lead, lang))}</strong><span class="muted ui-small" dir="ltr">${Card.refLabel(lead.ref)}</span></span>
    <span class="tags">${Kit.tag({ text: Stages.stageLabel(lead.stage, lang), tone: { ok: "ok", warn: "warn", accent: "info" }[stageTone(lead.stage)] || "" })}${lead.hot_at ? Kit.tag({ text: L(lang, "مهتم جداً", "Very interested"), tone: "warn", cls: "hot" }) : ""}<span class="muted ui-small">${Stages.kindLabel(lead.kind, lang)}</span>${leadSource(lead, lang)}</span>
    <span class="lead-followup"><span class="${overdue ? "bad-text" : "muted"} ui-small">${!Stages.isClosed(lead.stage) ? icon("calendar", 14) : ""} ${lead.follow_up_status === "open"
      ? `${when(lead.next_follow_up_at, lang)}${overdue ? L(lang, " (متأخرة)", " (overdue)") : ""}`
      : Stages.isClosed(lead.stage) ? "" : L(lang, "مفيش خطوة جاية", "No next step")}</span>
    ${assignee(lead, lang)}</span>
  </a>
  <div class="lead-card-actions">
  ${Stages.isClosed(lead.stage) ? "" : callButtons(lead, lang, backTo)}
  ${canNudge && overdue && lead.assigned_broker_id ? html`<form class="lc-acts" method="post" action="${leadPath(lead, "/nudge")}"><input type="hidden" name="back_to" value="${backTo}">${Kit.button({ label: L(lang, "ذكّره", "Remind"), variant: "quiet", size: "sm", icon: "bell", attrs: { title: L(lang, "ابعت تذكير للبروكر", "Remind the broker") } })}</form>` : ""}
  ${digits ? html`<a class="lc-call" href="tel:+${digits}" aria-label="${L(lang, "اتصال", "Call")} ${Card.displayName(lead, lang)}">${raw('<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z"/></svg>')}</a>` : ""}
  </div>
</li>`;
}

// Table view row (?view=table): same links, forms and hooks as leadRow; collapses to a card on phones (ui.css). Missing = muted dash.
const dash = html`<span class="ui-muted">—</span>`;
const dotTone = (stage) => ({ ok: "ok", warn: "warn", neutral: "", accent: "info" })[stageTone(stage)] ?? "";
function leadTableRow(lead, lang, { now = new Date(), selectable = false, backTo = "/app/leads", canNudge = false } = {}) {
  const overdue = lead.follow_up_status === "open" && new Date(lead.next_follow_up_at) < now;
  const digits = String((lead.phones || [])[0] || "").replace(/\D/g, "");
  const ref = Card.refLabel(lead.ref);
  const name = Card.displayName(lead, lang);
  const meta = [Stages.kindLabel(lead.kind, lang), lead.source ? Stages.sourceLabel(lead.source, lang) : ""].filter(Boolean).join(" · ");
  return html`<tr data-lead="${ref}" class="${overdue ? "is-overdue" : ""}">
  <td class="primary"><div class="ui-person">${selectable ? html`<input class="pick" form="lead-bulk" type="checkbox" name="lead" value="${ref}:${lead.version}" aria-label="${L(lang, "اختار", "Select")} ${ref}">` : ""}<div><b><a href="${leadPath(lead)}">${phoneOrText(name)}</a></b><small><span dir="ltr">${ref}</span>${meta ? ` · ${meta}` : ""}</small></div></div></td>
  <td data-label="${L(lang, "المرحلة", "Stage")}"><span class="ui-dot ${dotTone(lead.stage)}">${Stages.stageLabel(lead.stage, lang)}</span>${lead.hot_at ? html` <span class="ui-pill warn">${L(lang, "مهتم جداً", "Very interested")}</span>` : ""}</td>
  <td data-label="${L(lang, "الخطوة الجاية", "Next step")}" class="nowrap">${lead.follow_up_status === "open" ? html`<span class="${overdue ? "ui-overdue" : ""}">${icon("calendar", 14)} ${when(lead.next_follow_up_at, lang)}${overdue ? L(lang, " (متأخرة)", " (overdue)") : ""}</span>` : Stages.isClosed(lead.stage) ? dash : html`<span class="ui-muted">${L(lang, "مفيش خطوة جاية", "No next step")}</span>`}</td>
  <td data-label="${L(lang, "المسؤول", "Assignee")}">${assignee(lead, lang)}</td>
  <td class="acts">${Stages.isClosed(lead.stage) ? "" : callButtons(lead, lang, backTo)}${canNudge && overdue && lead.assigned_broker_id ? html`<form class="lc-acts" method="post" action="${leadPath(lead, "/nudge")}"><input type="hidden" name="back_to" value="${backTo}">${Kit.button({ label: L(lang, "ذكّره", "Remind"), variant: "quiet", size: "sm", icon: "bell", attrs: { title: L(lang, "ابعت تذكير للبروكر", "Remind the broker") } })}</form>` : ""}${digits ? Kit.button({ href: `tel:+${digits}`, label: "", icon: "phone", variant: "quiet", size: "sm", attrs: { "aria-label": `${L(lang, "اتصال", "Call")} ${Card.displayName(lead, lang)}` } }) : ""}</td>
</tr>`;
}

/** One-click "I called" and "No answer" on a list row: the app's POST contacted with the outcome. */
function callButtons(lead, lang, backTo) {
  return html`<form class="lc-acts" method="post" action="${leadPath(lead, "/contacted")}"><input type="hidden" name="version" value="${lead.version}"><input type="hidden" name="back_to" value="${backTo}">
    ${Kit.button({ label: L(lang, "كلمته", "Called"), name: "outcome", value: "answered", variant: "quiet", size: "sm", icon: "check", attrs: { title: L(lang, "سجّل إنك كلمته", "Mark as called") } })}
    ${Kit.button({ label: L(lang, "ما ردش", "No answer"), name: "outcome", value: "no_answer", variant: "quiet", size: "sm", icon: "phone", attrs: { title: L(lang, "ما ردش", "No answer") } })}</form>`;
}

/** "Name · 3 open · away" for the assign lists, so a manager sees who is free. */
function brokerLabel(b, lang, now = new Date()) {
  const away = b.away_until && new Date(b.away_until) > now;
  const n = Number(b.open_leads || 0);
  const openAr = n === 1 ? "ليد واحد مفتوح" : n === 2 ? "ليدين مفتوحين" : n >= 3 && n <= 10 ? `${n} ليدز مفتوحين` : `${n} ليد مفتوح`;
  return `${b.name} · ${L(lang, openAr, `${n} open`)}${away ? ` · ${L(lang, "في إجازة", "away")}` : ""}`;
}

const PREVIEW_ATTRS = { "hx-post": "/app/leads/request-preview", "data-no-lock": true, "hx-trigger": "change, keyup delay:400ms", "hx-target": "#request-preview", "hx-include": "#lead-form" };
const PREVIEW = Object.entries(PREVIEW_ATTRS).map(([k, v]) => (v === true ? k : `${k}="${v}"`)).join(" ");

function placeOptions(lang) {
  return Object.keys(Places.COMPOUNDS).map((key) => Places.placeName("compound", key)?.[lang === "en" ? "en" : "ar"]).filter(Boolean);
}

function requestFields(lang, v = {}, { card = false } = {}) {
  const title = L(lang, "طلب الليد (اختياري)", "Client request (optional)");
  // On the add form it shows open for a buyer or tenant, as in the app (app.css hides it for a seller or landlord).
  const selectedTypes = Array.isArray(v.request_type) ? v.request_type : (v.request_type ? [v.request_type] : []);
  const body = html`<div class="fbody grid">
      <label>${L(lang, "المنطقة أو الكمبوند", "Area or compound")}<input name="request_place" list="request-place-list" data-suggest data-place-suggest autocomplete="off" maxlength="120" value="${v.request_place || ""}" ${raw(PREVIEW)}><span class="ubox-list area-list" data-suggest-list role="listbox" hidden></span></label>
      <datalist id="request-place-list">${placeOptions(lang).map((name) => html`<option value="${name}"></option>`)}</datalist>
      <label><span class="request-sale-budget">${L(lang, "أقصى سعر شراء", "Maximum purchase price")}</span><span class="request-rent-budget">${L(lang, "أقصى إيجار شهري", "Maximum monthly rent")}</span><input name="request_budget" dir="ltr" inputmode="numeric" maxlength="16" data-money value="${v.request_budget || ""}" ${raw(PREVIEW)}></label>
      <label>${L(lang, "العملة", "Currency")}<select name="request_currency" ${raw(PREVIEW)}>${["EGP", "USD", "EUR"].map((currency) => html`<option${sel(v.request_currency === currency)}>${currency}</option>`)}</select></label>
      <label>${L(lang, "غرف من", "Bedrooms from")}<input name="request_bedrooms_min" dir="ltr" inputmode="numeric" maxlength="2" value="${v.request_bedrooms_min || ""}" ${raw(PREVIEW)}></label>
      <label>${L(lang, "غرف لحد", "Bedrooms up to")}<input name="request_bedrooms_max" dir="ltr" inputmode="numeric" maxlength="2" value="${v.request_bedrooms_max || ""}" ${raw(PREVIEW)}></label>
    </div>
    <fieldset class="stack"><legend class="ui-form-hint">${L(lang, "نوع الوحدة (تقدر تختار أكتر من نوع)", "Unit type (pick one or more)")}</legend>
      <div class="pills">${PROPERTY_TYPES.map((type) => Kit.checkbox({ name: "request_type", value: type, checked: selectedTypes.includes(type), label: typeLabel({ property_type: type }, lang), attrs: PREVIEW_ATTRS }))}</div>
    </fieldset>
    <div id="request-preview" aria-live="polite"></div>
    <p class="ui-form-hint">${L(lang, "التنبيهات بتشتغل لما تحدد كمبوند أو منطقة فرعية، نوع وحدة، وميزانية (الطلب الأوسع بيتحفظ من غير تنبيهات).", "Alerts turn on when you pick a compound or subarea, a unit type, and a budget (broader requests save with alerts off).")}</p>`;
  if (card) return html`<section class="ui-card stack lead-request-fields"><h2>${title}</h2>${body}</section>`;
  return html`<details class="fgroup lead-request-fields"${v.request_place || v.request_type || v.request_budget || v.request_bedrooms_min || v.request_bedrooms_max ? raw(" open") : ""}>
    <summary>${title}</summary>
    ${body}
  </details>`;
}

/** The add form. values: { message, name, phone1..3, kind, source, source_other, lawful_basis, notes, assign_to, request (a search token saved as the client's request) } */
function leadForm({ values: v = {}, lang = "ar", csrf = "", brokers = null, notice = null, error = null, duplicate = null, erased = false, extraSources = [], campaigns = [] }) {
  const known = Stages.SOURCES.some(([en]) => en === v.source) || extraSources.includes(v.source);
  // After a refused save, the numbers the server could not read are marked so their note shows.
  const bad = (k) => Boolean(error && v[k] && !Phone.toE164(v[k]));
  return html`<form id="lead-form" method="post" action="/app/leads/new" class="stack ui-form">
  <input type="hidden" name="_csrf" value="${csrf}">
  ${v.request ? html`<input type="hidden" name="request" value="${v.request}">` : ""}
  ${v.review_item ? html`<input type="hidden" name="review_item" value="${v.review_item}">` : ""}
  ${notice ? Kit.notice({ tone: "info", text: notice }) : ""}
  ${error ? Kit.notice({ tone: "bad", text: error }) : ""}
  <section class="ui-card stack">
    <h2>${icon("spark", 18)} ${L(lang, "املأ من الرسالة", "Fill from the message")}</h2>
    <label>${L(lang, "رسالة الليد (انسخها وحطّها هنا)", "The lead's message (paste it here)")}<textarea name="message" rows="4">${v.message || ""}</textarea></label>
    <div class="row">
      ${Kit.button({ label: html`${L(lang, "حوّل الكلام لطلب", "Convert message to request")} <span class="muted">(${L(lang, `${Credits.costOf("text")} رصيد`, `${Credits.costOf("text")} ${Credits.costOf("text") === 1 ? "credit" : "credits"}`)})</span>`, type: "button", variant: "quiet", data: { ai: "clients_text" }, attrs: { "hx-post": "/app/leads/extract", "hx-encoding": "multipart/form-data", "hx-include": "#lead-form", "hx-target": "#lead-form", "hx-swap": "outerHTML" } })}
      ${Kit.button({ label: html`${L(lang, "سجّل فويس", "Record voice")} <span class="muted">(${L(lang, `${Credits.costOf("voice")} رصيد`, `${Credits.costOf("voice")} credits`)})</span>`, type: "button", variant: "quiet", icon: "mic", data: { ai: "voice_clients", "voice-target": "#lead-form", "voice-url": "/app/leads/extract", stop: `■ ${L(lang, "إيقاف وإرسال", "Stop and send")}`, unsupported: L(lang, "المتصفح ده مش بيدعم التسجيل", "Recording is not supported here") } })}
      <span class="spinner" aria-hidden="true"></span>
    </div>
    <p class="muted">${L(lang, "اللي الذكاء الاصطناعي يفهمه بيتملى في الخانات تحت؛ راجعه قبل الحفظ.", "What the AI understands fills the fields below; check it before saving.")}</p>
  </section>
  <section class="ui-card stack"><h2>${icon("leads", 18)} ${L(lang, "الليد", "Lead")}</h2>
  <div class="pills" role="group" aria-label="${L(lang, "النوع", "Type")}">${Stages.KINDS.map((k) => Kit.choice({ name: "kind", value: k, checked: (v.kind || "buyer") === k, text: Stages.kindLabel(k, lang) }))}</div>
  <div class="grid">
    ${phoneField(lang, { name: "phone1", label: L(lang, "الموبايل *", "Phone *"), value: v.phone1, required: true, bad: bad("phone1"), attrs: CHECK })}
    <label>${L(lang, "الاسم", "Name")}<input name="name" value="${v.name || ""}" maxlength="60"></label>

    <label>${L(lang, "المصدر", "Source")}<select name="source"><option value="">—</option>${Stages.SOURCES.map(([en, ar]) => html`<option value="${en}"${sel(v.source === en)}>${lang === "en" ? en : ar}</option>`)}${extraSources.map((x) => html`<option value="${x}"${sel(v.source === x)}>${x}</option>`)}<option value="other"${sel(v.source && !known)}>${L(lang, "أخرى", "Other")}</option></select></label>
    ${campaigns.length ? html`<label>${L(lang, "الحملة", "Campaign")}<select name="campaign_id" data-campaign-pick><option value="">${L(lang, "تلقائي (حسب المصدر)", "Automatic (by source)")}</option>${campaigns.map((c) => html`<option value="${c.id}"${sel(v.campaign_id === c.id)}>${c.name} · ${c.platform}</option>`)}</select></label>` : ""}
    ${brokers
      ? html`<label>${L(lang, "يتسلم لـ", "Assign to")}<select name="assign_to"><option value="">${L(lang, "مش متسلم لحد", "Unassigned")}</option>${brokers.map((b) => html`<option value="${b.id}"${sel(v.assign_to === b.id)}${b.away_until && new Date(b.away_until) > new Date() ? raw(" disabled") : ""}>${brokerLabel(b, lang)}</option>`)}</select></label>`
      : ""}
  </div>
  <div id="dup">${duplicate || ""}</div>
  <details class="fgroup"${v.phone2 || v.phone3 || v.notes || (v.source && !known) || v.source_other ? raw(" open") : ""}><summary>${L(lang, "تفاصيل أكتر", "More details")}</summary><div class="fbody grid">
    ${phoneField(lang, { name: "phone2", label: L(lang, "رقم تاني", "Second phone"), value: v.phone2, bad: bad("phone2"), attrs: CHECK })}
    ${phoneField(lang, { name: "phone3", label: L(lang, "رقم تالت", "Third phone"), value: v.phone3, bad: bad("phone3") })}
    <label>${L(lang, "مصدر تاني (اكتبه)", "Other source (type it)")}<input name="source_other" value="${v.source && !known ? v.source : v.source_other || ""}" maxlength="60"></label>
  </div>
  <label>${L(lang, "ملاحظات (داخلية)", "Notes (internal)")}<textarea name="notes" rows="2" maxlength="1000">${v.notes || ""}</textarea></label>
  </details>
  </section>
  ${v.request ? "" : requestFields(lang, v, { card: true })}
  <details class="ui-card fgroup lawful"${erased || (v.lawful_basis && v.lawful_basis !== "client_request") ? raw(" open") : ""}><summary><span>${L(lang, "سبب التواصل (إذن الليد)", "Lawful basis")}: <b>${Stages.basisLabel(v.lawful_basis || "client_request", lang)}</b></span></summary>
  <fieldset class="stack"><legend class="sr-only">${L(lang, "سبب التواصل (إذن الليد) *", "Lawful basis *")}</legend>
    ${Stages.LAWFUL_BASES.map((b) => html`<label class="check"><input type="radio" name="lawful_basis" value="${b}"${chk((v.lawful_basis || "client_request") === b)} required> ${Stages.basisLabel(b, lang)}</label>`)}
    ${erased ? html`<label class="check"><input type="checkbox" name="allow_erased" value="1"> ${L(lang, "الليد طلب يتمسح قبل كده، وهو اللي كلمنا تاني", "The lead asked to be deleted before, and contacted us again")}</label>` : ""}
  </fieldset>
  </details>
  ${Kit.button({ label: L(lang, "حفظ الليد", "Save the lead"), data: { "tg-main": true } })}
</form>`;
}

/** The lead's header: every number with a real Call link, stage, kind, next step, assignee, notes. */
function leadHeader(lead, lang) {
  const open = lead.follow_up_status === "open";
  const late = open && new Date(lead.next_follow_up_at) < new Date();
  const next = open ? html`<span class="${late ? "bad-text" : ""}">${icon("calendar", 16)} ${lead.follow_up_kind === "viewing" ? L(lang, "معاينة", "Showing") : L(lang, "متابعة", "Follow-up")} · ${when(lead.next_follow_up_at, lang)}</span>`
    : Stages.isClosed(lead.stage) ? "—" : html`<a href="#follow-up">${icon("calendar",16)} ${L(lang, "حدّد متابعة", "Schedule follow-up")}</a>`;
  return html`<article class="ui-card leadhead" data-lead="${Card.refLabel(lead.ref)}" data-version="${lead.version}">
  <div class="lc-top"><h1>${phoneOrText(Card.displayName(lead, lang))}</h1><span class="ui-pill" dir="ltr">${Card.refLabel(lead.ref)}</span>
    ${Kit.tag({ text: Stages.stageLabel(lead.stage, lang), tone: { ok: "ok", warn: "warn", accent: "info" }[stageTone(lead.stage)] || "" })}
    ${lead.hot_at ? Kit.tag({ text: L(lang, "مهتم جداً", "Very interested"), tone: "warn" }) : ""}
    <ul class="tags lead-phones">${(lead.phones || []).map(p => html`<li><a href="${Phone.telUrl(p)}" dir="ltr">${icon("phone",16)} ${Phone.displayPhone(p)}</a></li>`)}</ul>
  </div>
  ${require("./ui").recordFacts([
    [L(lang, "النوع", "Type"), Stages.kindLabel(lead.kind, lang)],
    [L(lang, "المصدر", "Source"), Stages.sourceLabel(lead.source, lang) || L(lang, "من غير مصدر", "No source")],
    [L(lang, "البروكر", "Broker"), assignee(lead, lang)],
    [L(lang, "الخطوة الجاية", "Next step"), next]
  ])}
  <p class="muted ui-small">${icon("check", 14)} ${Stages.basisLabel(lead.lawful_basis, lang)}</p>
  ${lead.stage === "lost" && lead.lost_reason ? html`<p>${lead.lost_reason}</p>` : ""}
  ${open && lead.follow_up_note ? html`<p class="pre">${icon("calendar", 14)} ${lead.follow_up_note}</p>` : ""}
  ${lead.notes ? html`<p class="pre">${icon("clipboard", 14)} ${lead.notes}</p>` : ""}
</article>`;
}

/** Deterministic next-action card (domain/leadNextAction.js). */
function nextActionCard(nextAction, lead, lang) {
  if (!nextAction) return "";
  const link = (href, label, variant = "quiet", icon) => Kit.button({ href, label, variant, size: "sm", icon });
  const cta = nextAction.action === "call" && lead.phone_e164
    ? html`${link(Phone.telUrl(lead.phone_e164), L(lang, "اتصال", "Call"), "main", "phone")} ${link("#follow-up", L(lang, "تحديد ميعاد", "Schedule"))}`
    : nextAction.action === "schedule_viewing"
      ? link("#viewing", L(lang, "تفاصيل المعاينة", "Viewing details"))
      : nextAction.action === "record_outcome"
        ? link("#viewing", L(lang, "تسجيل النتيجة", "Record outcome"))
        : nextAction.action === "schedule_follow_up"
          ? link("#follow-up", L(lang, "حدّد متابعة", "Schedule follow-up"))
          : "";
  const tone = { bad: "bad", warn: "warn", ok: "ok" }[nextAction.tone] || "info";
  return Kit.card({ id: "next-action", data: { "next-action": nextAction.code }, body: html`
  <div class="lc-top">${Kit.tag({ text: nextAction.code === "closed" ? L(lang, "ملخص الإغلاق", "Closure") : L(lang, "الخطوة الجاية", "Next action"), tone })}${nextAction.at ? html`<span class="ui-muted">${when(nextAction.at, lang)}</span>` : ""}</div>
  <p><strong>${nextAction.title}</strong></p>
  ${nextAction.reason ? html`<p class="ui-muted">${nextAction.reason}</p>` : ""}
  ${cta ? html`<div class="row">${cta}</div>` : ""}` });
}

/** Fixed bottom bar: Call, WhatsApp and Log call, which opens the outcomes of the call. */
function bottomBar(lead, lang, brokerName = "", hidden = "", { log = true } = {}) {
  const wa = Phone.waMeUrl(lead.phone_e164, L(lead.lang || lang, `أهلاً${lead.name ? ` ${lead.name}` : ""}، معاك ${brokerName}`, `Hello${lead.name ? ` ${lead.name}` : ""}, this is ${brokerName}`));
  const outcome = (value) => Kit.button({ label: Stages.callOutcomeLabel(value, lang), name: "outcome", value, variant: "quiet" });
  const { menu } = require("./ui");
  return html`<nav class="bottom-bar" aria-label="${L(lang, "إجراءات", "Actions")}">
  ${Kit.button({ href: `${Phone.telUrl(lead.phone_e164)}`, label: L(lang, "اتصال", "Call"), icon: "phone" })}
  ${wa ? Kit.button({ href: wa, label: L(lang, "واتساب", "WhatsApp"), icon: "send", variant: "quiet", attrs: { rel: "noopener" } }) : ""}
  ${!log || Stages.isClosed(lead.stage) ? "" : menu({ label: L(lang, "سجّل مكالمة", "Log call"), ico: "check", items: html`<form method="post" action="${leadPath(lead, "/contacted")}">${hidden}${Kit.button({ label: L(lang, "كلمته", "I called"), variant: "quiet", icon: "check" })}${Kit.button({ label: L(lang, "ما ردش", "No answer"), name: "outcome", value: "no_answer", variant: "quiet", data: { "no-answer": true } })}${["busy", "call_later", "interested", "not_interested", "wrong_number"].map((v) => outcome(v))}</form>` })}
</nav>`;
}

function timelineEvents(rows, lang, lead) {
  const dateTime = new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "ar-EG-u-nu-latn", { timeZone: "Africa/Cairo", dateStyle: "medium", timeStyle: "short" });
  return rows.map(event => {
    const created = event.kind === "created";
    const actor = created ? lead.creator_name || event.broker_name : event.broker_name;
    const text = created && actor && !event.undone_at ? L(lang, "ليد جديد", "New lead") : Card.timelineLine({ ...event, created_at: null, broker_name: null }, lang).trim();
    return html`<li data-event="${event.kind}"><div class="event-body">${text}</div>
      <div class="event-meta">${actor ? html`<span>${created ? L(lang, "أضافه ", "Added by ") : ""}<bdi>${actor}</bdi></span>` : ""}
      <time datetime="${new Date(event.created_at).toISOString()}">${dateTime.format(new Date(event.created_at))}</time></div></li>`;
  });
}

function timelineList(rows, lang, { more = false, lead }) {
  return html`<section class="ui-card" id="timeline"><h2>${icon("calendar", 18)} ${L(lang, "السجل", "Timeline")}</h2>
  ${lead.creator_name && !rows.some(e => e.kind === "created") ? html`<p class="event-meta">${L(lang, "أضافه", "Added by")} <bdi>${lead.creator_name}</bdi></p>` : ""}
  <ul class="timeline">${timelineEvents(rows, lang, lead)}</ul>
  ${more ? html`<a href="${leadPath(lead, `?before=${rows[rows.length - 1].id}#timeline`)}">${L(lang, "الأقدم ←", "Older →")}</a>` : ""}
  <a href="${leadPath(lead, "/history")}" data-history-link>${icon("search", 15)} ${L(lang, "السجل كله بالفلتر", "Full history with filters")}</a>
</section>`;
}

module.exports = { brokerLabel, callButtons, requestFields, leadRow, leadTableRow, leadForm, leadHeader, nextActionCard, bottomBar, timelineEvents, timelineList, leadPath, when };
