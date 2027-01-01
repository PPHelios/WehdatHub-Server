// web/routes/payment.js — The signed-in payment pages: the calculator (a unit or a project), payment offers (make, check,
// approve, send, withdraw) and the search by a client's budget. The numbers all come from services/paymentOffers.js; the
// calculator is one GET form, and /payment/quote returns its result part for web/static/calculator.js.
"use strict";

const Kit = require("../views/kit");
const V = require("../views/payment");
const Offers = require("../../services/paymentOffers");
const { focusHref } = require("./openedLinks");
const { CURRENCIES } = require("../../domain/offerCommission");
const Leads = require("../../services/leads");
const Card = require("../../domain/leadCard");
const Describe = require("../../domain/describe");
const Vis = require("../../lib/visibility");
const RateLimit = require("../../lib/rateLimit");
const { rowLabel } = require("../../domain/paymentRows");
const { disclaimer } = require("../../domain/paymentOfferText");
const { L } = require("../../lib/copy");
const { html } = require("../html");
const { icon } = require("../icons");

const MAX_OPTIONS = 3;
const PAGE = 20;
const PDF_BROKER = { limit: 25, windowSec: 3600 };
const PDF_IP = { limit: 30, windowSec: 3600 };
// The calculator's fields of one option: the address carries them with the option's number (dp0, dp1, …), plus fee0, fee1.
const FIELDS = ["k", "dp", "da", "y", "f", "dl", "ds", "mp", "md", "ms", "msp"];
// What makes a chosen plan "edited".
const TERMS = ["dp", "da", "y", "f", "dl", "ds", "mp", "md"];

const ERRORS = {
  not_found: ["مش لاقيين المطلوب.", "Not found."],
  rent: ["حاسبة السداد للبيع بس.", "The payment calculator is for sale units only."],
  not_active: ["الوحدة دي مش متاحة دلوقتي.", "This unit is not available now."],
  held_back: ["الوحدة دي لسه مش جاهزة للمشاركة مع العميل.", "This unit can't be shared with a client right now."],
  lead_not_found: ["الليد ده مش موجود عندك.", "You have no such lead."],
  forbidden: ["مش مسموح لك بالخطوة دي.", "You are not allowed to do this."],
  plan_readonly: ["الاشتراك انتهى، فمينفعش تعمل أو تبعت عروض.", "The plan has ended, so offers cannot be made or sent."],
  needs_approval: ["العرض لسه مستني موافقة المدير.", "The offer is still waiting for approval."],
  declined: ["العرض ده اترفض.", "This offer was declined."],
  revoked: ["العرض ده اتسحب.", "This offer was withdrawn."],
  not_waiting: ["العرض مش مستني موافقة.", "The offer is not waiting for approval."],
  link_expired: ["اللينك بقى قديم ومبيفتحش. اعمل عرض جديد.", "This link is too old to open. Make a new offer."],
  to: ["اكتب رقم موبايل صحيح.", "Enter a valid mobile number."],
  to_owner: ["أرقام السداد ناقصة في الوحدة. كمّل المدفوع والمتبقي من تعديل الوحدة عشان تقدر تبعت.", "The unit's payment numbers are incomplete. Add what is paid and what remains in the unit to send this."],
  commission: ["العمولة: نسبة زي 2.5% (لحد 20%)، أو مبلغ من 100.", "Commission: a percentage like 2.5% (up to 20%), or an amount from 100."]
};

const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const paramsOf = (req) => new URLSearchParams(String(req.originalUrl || "").split("?")[1] || "");
const errorLine = (out, lang) => {
  const words = ERRORS[out.error === "invalid" ? out.field : out.error];
  return words ? words[lang === "en" ? 1 : 0] : V.errorText(out.field || out.error, lang);
};
const clean = (v) => String(v ?? "").replace(/[%٪]/g, "").trim();
const text = (v) => (v === null || v === undefined || v === 0 ? "" : String(v));
const targetOf = (params) => (params.get("unit") ? { unit: params.get("unit") } : { project: params.get("project") || "" });

/** One option's fields as an approved plan fills them (or the developer's rules, for a custom one). */
function formFromPlan(source, plan) {
  const p = plan?.plan || {};
  const rules = source.rules || {};
  return {
    k: plan?.key || "",
    dp: plan ? text(p.down_payment_pct) : String(rules.min_down_payment_pct ?? 10),
    da: text(p.down_payment_amount),
    y: plan ? String(p.years ?? 0) : String(rules.max_years ?? 5),
    f: p.frequency || rules.frequencies?.[0] || "quarterly",
    dl: text(p.delivery_pct),
    ds: text(p.discount_pct),
    mp: String((plan ? p.maintenance_pct : rules.maintenance_pct) ?? ""),
    md: p.maintenance_due || rules.maintenance_due || "",
    ms: p.milestones?.length ? JSON.stringify(p.milestones) : "",
    msp: text(p.maintenance_splits),
    fee: [...(plan?.fees || [])]
  };
}

/** Another plan is chosen: its terms and fees, keeping ticked fees that belong to no plan. */
function switchPlan(source, form, key) {
  const next = formFromPlan(source, source.plans.find((p) => p.key === key) || null);
  const planFees = new Set(source.plans.flatMap((p) => p.fees || []));
  next.fee = [...new Set([...next.fee, ...form.fee.filter((k) => !planFees.has(k))])];
  return next;
}

const priceable = (source) => (source.units || []).filter((u) => u.price && u.currency === source.currency);

/** The calculator's state from the address; a first visit starts from the first approved plan. */
function readState(source, params) {
  const fresh = !params.has("n");
  let options = [];
  if (fresh) {
    const first = formFromPlan(source, source.plans[0] || null);
    // The old calculator's address (down, years, frequency) still fills them.
    for (const [from, to] of [["dp1", "dp"], ["y1", "y"], ["f1", "f"]]) if (params.get(from)) first[to] = params.get(from);
    options = [first];
  } else {
    const n = Math.min(MAX_OPTIONS, Math.max(1, parseInt(params.get("n"), 10) || 1));
    for (let i = 0; i < n; i += 1) options.push({ ...Object.fromEntries(FIELDS.map((f) => [f, params.get(`${f}${i}`) || ""])), fee: params.getAll(`fee${i}`) });
  }
  const [at, key] = String(params.get("pick") || "").split(":");
  if (params.has("pick") && options[at]) options[at] = switchPlan(source, options[at], key);
  if (source.unit?.resale) options = options.slice(0, 1);
  else if (params.has("add") && options.length < MAX_OPTIONS) {
    const next = source.plans[options.length];
    options.push(next ? formFromPlan(source, next) : { ...options[options.length - 1] });
  }
  if (params.has("drop") && options.length > 1) options.splice(Number(params.get("drop")) || 0, 1);

  let price = params.get("price") ?? String(source.unit?.price ?? "");
  let picked = params.get("pu") || "";
  if (source.kind === "project") {
    if (fresh && !params.has("price")) {
      const unit = priceable(source)[0];
      if (unit) [picked, price] = [unit.code, String(unit.price)];
    } else if (params.has("pu") && picked !== (params.get("pu_was") || "")) {
      price = String(priceable(source).find((u) => u.code === picked)?.price ?? "");
    }
  }
  return { options, price, picked };
}

function queryOf(target, leadRef, state) {
  const q = new URLSearchParams(target);
  if (leadRef) q.set("lead", leadRef);
  q.set("price", state.price);
  if (state.picked) {
    q.set("pu", state.picked);
    q.set("pu_was", state.picked);
  }
  q.set("n", String(state.options.length));
  state.options.forEach((o, i) => {
    for (const f of FIELDS) if (o[f]) q.set(`${f}${i}`, o[f]);
    for (const key of o.fee) q.append(`fee${i}`, key);
  });
  return q.toString();
}

const parsed = (json) => {
  try {
    const v = JSON.parse(json || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

/** The body the service takes (services/paymentOffersSource.quoteFrom). */
function bodyOf(source, target, state, lang) {
  const resale = source.unit?.resale || null;
  const options = state.options.map((o) => {
    const chosen = source.plans.find((p) => p.key === o.k) || null;
    const before = chosen ? formFromPlan(source, chosen) : null;
    const edited = before && TERMS.some((f) => clean(o[f]) !== before[f]);
    const fees = o.fee.filter((k) => source.fees.some((f) => f.key === k));
    const base = { ...(chosen ? { key: chosen.key, ...(edited ? { title: `${chosen.name} (${V.t(lang).edited})` } : {}) } : {}), fees };
    if (resale) {
      // A resale's plan is fixed; the service takes the unit's own numbers.
      return {};
    }
    return {
      ...base,
      plan: {
        down_payment_pct: clean(o.dp) || 0, ...(clean(o.da) ? { down_payment_amount: clean(o.da) } : {}),
        years: clean(o.y), frequency: o.f || "quarterly", delivery_pct: clean(o.dl), discount_pct: clean(o.ds),
        maintenance_pct: clean(o.mp) || null, ...(o.md ? { maintenance_due: o.md } : {}), ...(o.msp ? { maintenance_splits: o.msp } : {}),
        milestones: parsed(o.ms)
      }
    };
  });
  // A resale unit with no price of its own is priced at what the buyer pays: the owner and what is left to the developer.
  const price = resale ? String(source.unit.price || (resale.to_owner || 0) + (resale.remaining || 0) || "") : clean(state.price);
  return { ...target, ...(price ? { price } : {}), options };
}

// ---------- the calculator's pieces ----------

const titleOf = (view, i) => view.body.options[i].title || view.source.plans.find((p) => p.key === view.state.options[i].k)?.name || V.fill(V.t(view.lang).option, { n: i + 1 });

/** The figures that stay on screen: one option's summary, or up to three side by side. */
function barParts(view) {
  const { quote, lang } = view;
  const s = V.t(lang);
  if (quote.error) return { error: Kit.notice({ tone: "warn", text: errorLine(quote, lang), data: { "pay-error": quote.field || quote.error } }) };
  const reasons = [...new Set(quote.exceptions.flat())];
  const currency = view.source.currency;
  // Side by side the currency is said once above the table, so the figures fit a phone.
  const several = quote.results.length > 1;
  const money = (n, r) => (several ? V.number(n) : V.money(n, lang, r.currency || currency));
  const rows = [
    ["down", s.down, (r) => money(r.down, r)],
    ["installment", s.installment, (r) => (!r.installments ? "—" : several ? html`<bdi dir="ltr">${r.installments} × ${V.number(r.installment)}</bdi>` : V.installments(r, lang, r.currency || currency))],
    ["first12", s.first12, (r) => (!several ? V.first12(r, lang) : r.first12.missing.length ? V.fill(s.atLeast, { v: V.number(r.first12.total) }) : V.number(r.first12.total))],
    ["total", s.total, (r) => money(r.grand_total, r)]
  ];
  const failed = quote.results.map((r, i) => (r.ok ? "" : Kit.notice({ tone: "bad", text: `${quote.results.length > 1 ? `${titleOf(view, i)}: ` : ""}${V.errorText(r.error, lang)}`, data: { "pay-error": r.error } })));
  const good = quote.results.filter((r) => r.ok);
  // A phone's pinned card keeps the down payment and the installment only; "pay-wide" is the desktop's rest.
  const wide = (key) => (key === "first12" || key === "total" ? "pay-wide" : "");
  const compare = (only) => html`<table class="pay-compare"><thead><tr><th><span class="muted">${V.currencyName(currency, lang)}</span></th>${quote.results.map((_, i) => html`<th scope="col">${V.fill(s.option, { n: i + 1 })}</th>`)}</tr></thead>
      <tbody>${rows.map(([key, label, of]) => html`<tr data-fig="${key}"${only && wide(key) ? html` class="${wide(key)}"` : ""}><th scope="row">${label}</th>${quote.results.map((r) => html`<td>${r.ok ? of(r) : "—"}</td>`)}</tr>`)}</tbody></table>`;
  const figures = several
    ? compare(true)
    : good.length ? html`<dl class="pay-figs">${rows.map(([key, label, of]) => html`<div data-fig="${key}"${wide(key) ? html` class="${wide(key)}"` : ""}><dt>${label}</dt><dd>${of(good[0])}</dd></div>`)}</dl>` : "";
  const outside = reasons.length ? V.fill(s.outside, { s: V.reasonsText(reasons, lang) }) : "";
  return {
    warning: outside ? Kit.notice({ tone: "warn", text: outside, cls: "pay-wide", data: { "pay-outside": reasons.join(" ") } }) : "",
    tag: outside ? html`<span class="pay-narrow">${Kit.tag({ text: L(lang, "بره الحدود", "Outside limits"), tone: "warn" })}</span>` : "",
    failed,
    figures,
    // The same warning and, side by side, the whole table, at the top of the details on a phone.
    narrow: outside || several ? html`<div class="pay-narrow stack">${outside ? Kit.notice({ tone: "warn", text: outside }) : ""}${several ? html`<div class="ui-card">${compare(false)}</div>` : ""}</div>` : ""
  };
}

function resultPart(view) {
  const { quote, lang, query } = view;
  const s = V.t(lang);
  const ready = !quote.error && quote.results.every((r) => r.ok);
  const approval = !quote.error && quote.exceptions.some((x) => x.length) && !view.source.can_approve;
  const parts = barParts(view);
  const sendLabel = approval ? s.sendApproval : view.source.unit?.resale ? s.sendPlan : s.send;
  return html`<section class="ui-card pay-bar" data-pay-bar data-ready="${ready ? "1" : "0"}" data-approval="${approval ? "1" : "0"}" data-state="${query}" aria-live="polite">
  ${parts.error || html`${parts.warning}${parts.failed}${parts.figures}`}
  <div class="pay-actions">${parts.tag || ""}${ready ? Kit.button({ href: "#pay-send", label: sendLabel, icon: "send", size: "sm", cls: "pay-go" }) : ""}</div>
</section>
<div class="stack pay-more">
  ${parts.narrow || ""}
  ${quote.error ? "" : quote.results.map((r, i) => (r.ok ? Kit.card({ title: quote.results.length > 1 ? html`${V.fill(s.option, { n: i + 1 })} · <bdi>${titleOf(view, i)}</bdi>` : "", data: { "pay-detail": i }, body: V.resultDetails(r, lang, { name: `pay${i}` }) }) : ""))}
  ${ready ? html`<p>${Kit.button({ href: `/app/payment/schedule.xlsx?${query}`, label: s.excel, variant: "quiet", size: "sm", icon: "spreadsheet", data: { "excel-link": true } })}</p>` : ""}
  ${V.disclaimerText(lang)}
</div>`;
}

const input = (name, label, value, attrs = {}) => Kit.textInput({ name, label, value, width: "full", dir: "ltr", autocomplete: "off", attrs: { inputmode: "decimal", ...attrs } });
const hidden = (name, value) => html`<input type="hidden" name="${name}" value="${value ?? ""}">`;

function optionFields(view, o, i) {
  const { source, lang, state } = view;
  const s = V.t(lang);
  const frequencies = V.FREQUENCIES.map((f) => [f, s[f]]);
  const chip = (key, label) => Kit.chip({ text: html`<bdi>${label}</bdi>`, type: "submit", name: "pick", value: `${i}:${key}`, pressed: o.k === key });
  const milestones = parsed(o.ms);
  const fees = source.fees.length
    ? html`<fieldset class="pay-fees"><legend>${s.fees}</legend>${source.fees.map((f) => Kit.checkbox({ name: `fee${i}`, value: f.key, checked: o.fee.includes(f.key), label: `${f.label}: ${V.money(f.amount, lang, f.currency)}` }))}</fieldset>`
    : "";
  return html`<fieldset class="pay-option stack" data-option="${i}"><legend${state.options.length > 1 ? "" : html` class="sr-only"`}>${V.fill(s.option, { n: i + 1 })}</legend>
  ${source.plans.length ? html`<div class="row wrap" data-plans role="group" aria-label="${s.plans}">${source.plans.map((p) => chip(p.key, p.phase ? `${p.name} · ${p.phase}` : p.name))}${chip("", s.customPlan)}</div>` : ""}
      ${hidden(`k${i}`, o.k)}${hidden(`ms${i}`, o.ms)}${hidden(`msp${i}`, o.msp)}
      <div class="grid">${input(`dp${i}`, s.downPct, o.dp, { "data-clears": `da${i}` })}${input(`da${i}`, s.downAmount, o.da, { "data-clears": `dp${i}` })}${input(`y${i}`, s.years, o.y)}${Kit.select({ name: `f${i}`, label: s.frequency, value: o.f, width: "full", options: frequencies })}</div>
      ${milestones.length ? html`<p class="muted ui-small">${s.milestones}: ${V.list(lang, milestones.map((m) => `${m.pct}% ${L(lang, `بعد ${m.due_after_months} شهر`, `after ${m.due_after_months} months`)}`))}</p>` : ""}
      <details class="pay-advanced"><summary>${s.advanced}</summary><div class="grid">${input(`dl${i}`, s.deliveryPct, o.dl)}${input(`ds${i}`, s.discount, o.ds)}${input(`mp${i}`, s.maintenance, o.mp)}${Kit.select({ name: `md${i}`, label: s.maintenanceDue, value: o.md, width: "full", options: [["", "—"], ["delivery", s.dueDelivery], ["installments", s.dueInstallments], ["contract", s.dueContract]] })}</div></details>
  ${fees}
  ${state.options.length > 1 ? html`<p>${Kit.button({ label: s.removeOption, name: "drop", value: String(i), variant: "quiet", size: "sm" })}</p>` : ""}
</fieldset>`;
}

/** A resale unit: the plan as it stands, read only. */
function currentPlan(view) {
  const { source, lang } = view;
  const s = V.t(lang);
  const r = source.unit.resale;
  const line = (label, value) => (value ? [label, V.money(value, lang, source.currency)] : null);
  return html`<section class="ui-card stack" data-current-plan><h2>${s.currentPlan}</h2>
  ${V.pairs([
    line(s.price, source.unit.price), line(s.paid, r.paid), line(s.toOwner, r.to_owner), line(s.remaining, r.remaining),
    r.installment ? [s.installmentValue, `${V.money(r.installment, lang, source.currency)}${r.frequency ? ` · ${s[r.frequency]}` : ""}`] : null,
    r.end ? [s.lastDate, V.date(r.end)] : null, line(s.transferFee, r.transfer_fee), line(s.clubFee, r.club_fee)
  ])}
  <p>${Kit.button({ href: `/app/units/${encodeURIComponent(source.unit.code)}/edit`, label: s.editUnit, variant: "quiet", size: "sm" })}</p>
</section>`;
}

/** The numbers found in an older unit's description, saved in one tap. */
function foundPart(req, view) {
  const { source, lang } = view;
  const found = source.unit?.found;
  if (!found) return "";
  const s = V.t(lang);
  const line = (label, value) => (value ? [label, V.money(value, lang, source.currency)] : null);
  return html`<form method="post" action="/app/payment/resale-fill" class="ui-card stack" data-found>
  <input type="hidden" name="_csrf" value="${req.session.csrf}"><input type="hidden" name="unit" value="${source.unit.code}">
  <h2>${s.foundTitle}</h2>
  ${V.pairs([line(s.paid, found.paid), line(s.remaining, found.remaining), line(s.installmentValue, found.installment), found.frequency ? [s.frequency, s[found.frequency]] : null])}
  ${Kit.button({ label: s.foundSave, icon: "check" })}
</form>`;
}

function calcForm(view) {
  const { source, state, lang, target } = view;
  const s = V.t(lang);
  if (source.unit?.resale) {
    return html`<form method="get" action="/app/payment" class="stack" data-calc data-prices="{}">
  ${hidden("unit", target.unit)}${source.lead ? hidden("lead", source.lead.ref) : ""}${hidden("n", 1)}
  ${currentPlan(view)}
</form>`;
  }
  const prices = Object.fromEntries(priceable(source).map((u) => [u.code, u.price]));
  return html`<form method="get" action="/app/payment" class="ui-card stack pay-form" data-calc data-prices="${JSON.stringify(prices)}">
  ${Kit.button({ label: s.calculate, cls: "sr-only", attrs: { tabindex: "-1" } })}
  ${target.unit ? hidden("unit", target.unit) : hidden("project", target.project)}${source.lead ? hidden("lead", source.lead.ref) : ""}${hidden("n", state.options.length)}
  ${source.kind === "project" && priceable(source).length
    ? html`${Kit.select({ name: "pu", label: s.pickUnit, value: state.picked, width: "full", options: [["", s.anyUnit], ...priceable(source).map((u) => [u.code, `\u2068${u.code}\u2069 · \u2068${V.money(u.price, lang, u.currency)}\u2069`])] })}${hidden("pu_was", state.picked)}`
    : ""}
  ${input("price", `${s.price} (${V.currencyName(source.currency, lang)})`, state.price)}
  ${state.options.map((o, i) => optionFields(view, o, i))}
  ${state.options.length < MAX_OPTIONS ? html`<p>${Kit.button({ label: s.addOption, name: "add", value: "1", variant: "quiet", size: "sm", icon: "plus" })}</p>` : ""}
  <noscript>${Kit.button({ label: s.calculate })}</noscript>
</form>`;
}

function sendForm(req, view, values = {}) {
  const { quote, lang, source } = view;
  const s = V.t(lang);
  const ready = !quote.error && quote.results.every((r) => r.ok);
  const approval = !quote.error && quote.exceptions.some((x) => x.length) && !source.can_approve;
  const lead = source.lead;
  return html`<form method="post" action="/app/payment/offers" class="ui-card stack pay-send" id="pay-send">
  <h2>${icon("send", 18)} ${source.unit?.resale ? s.currentPlan : s.offer}</h2>
  <input type="hidden" name="_csrf" value="${req.session.csrf}">
  <input type="hidden" name="state" value="${view.query}" data-pay-state>
  ${lead
    ? html`${hidden("lead", lead.ref)}<p>${s.forWhom} <a href="/app/leads/${lead.ref}">${lead.name || lead.ref}</a></p>`
    : html`<p class="muted">${s.forWhom}</p>${Kit.textInput({ name: "lead", label: s.leadRef, value: values.lead || "", width: "full", dir: "ltr" })}
      ${Kit.textInput({ name: "client_name", label: s.clientName, value: values.client_name || "", width: "full", maxlength: 80 })}
      ${Kit.phoneField(lang, { name: "to", label: s.clientPhone, value: values.to })}`}
  ${Kit.select({ name: "lang", label: s.messageLang, value: values.lang || view.clientLang, options: [["ar", "العربية"], ["en", "English"]] })}
  ${Kit.button({ label: approval ? s.sendApproval : source.unit?.resale ? s.sendPlan : s.create, icon: "send", disabled: !ready, data: { "pay-create": true }, attrs: { "data-send": s.create, "data-approval": s.sendApproval } })}
</form>`;
}

// ---------- routes ----------

function register(web, { pool, page, assets }) {
  const me = (req) => req.session.broker;

  const fail = (req, res, out) => {
    const lang = langOf(req);
    const status = out.error === "forbidden" ? 403 : out.error === "rent" || out.error === "not_active" ? 422 : 404;
    const title = errorLine(out, lang);
    return page(req, res, { title, body: Kit.errorPage({ code: status, glyph: "calculator", title, action: Kit.button({ href: "/app/catalogue", label: L(lang, "مشاريع المطورين", "Catalogue") }) }) }, status);
  };

  /** Everything the calculator shows, from the address; { error } when the unit, project or lead cannot be used. */
  async function load(req, params) {
    const lang = langOf(req);
    const target = targetOf(params);
    const lead = params.get("lead") || "";
    const source = await Offers.source(pool, me(req), { ...target, ...(lead ? { lead } : {}), lang });
    if (source.error) return source;
    const state = readState(source, params);
    const body = bodyOf(source, target, state, lang);
    const quote = await Offers.quote(pool, me(req), body);
    return { lang, target, source, state, body, quote, query: queryOf(target, source.lead?.ref, state) };
  }

  const chooser = async (req, res) => {
    const lang = langOf(req);
    const s = V.t(lang);
    const lead = String(req.query.lead || "").slice(0, 20);
    const { rows: unitRows } = await pool.query(
      `SELECT code, title, compound, location, price_display FROM listings
        WHERE ${Vis.units("listings")} AND agency_id = $1 AND status = 'active' AND listing_type = 'sale'
        ORDER BY updated_at DESC LIMIT 200`,
      [me(req).agency_id]
    );
    const body = html`${Kit.pageHeading({ title: s.calculator, glyph: "calculator" })}
    <form method="get" action="/app/payment" class="ui-card stack">
      ${lead ? hidden("lead", lead) : ""}
      <label>${L(lang, "اختر وحدة أو اكتب كودها", "Pick a unit or type its code")}
        <input name="unit" list="pay-units" dir="ltr" required autocomplete="off" placeholder="${L(lang, "كود الوحدة أو الكمبوند", "Unit code or compound")}">
      </label>
      <datalist id="pay-units">${unitRows.map((u) => html`<option value="${u.code}">${[u.title || u.compound || u.location, u.price_display].filter(Boolean).join(" · ")}</option>`)}</datalist>
      ${Kit.button({ label: s.calculate })}
    </form>
    <p class="row wrap">${Kit.button({ href: "/app/catalogue", label: L(lang, "مشاريع المطورين", "Catalogue"), variant: "quiet", icon: "building" })} ${Kit.button({ href: `/app/payment/fit${lead ? `?lead=${encodeURIComponent(lead)}` : ""}`, label: s.budgetFit, variant: "quiet" })} ${Kit.button({ href: "/app/payment/offers", label: s.offers, variant: "quiet" })}</p>`;
    return page(req, res, { title: s.calculator, nav: "catalogue", body });
  };

  async function calculator(req, res, params, { error = null, values = {}, status = 200 } = {}) {
    const view = await load(req, params);
    if (view.error) return fail(req, res, view);
    const { lang, source, target } = view;
    const s = V.t(lang);
    const lead = source.lead ? await Leads.getLead(pool, me(req), source.lead.ref) : null;
    view.clientLang = lead?.lang === "en" ? "en" : "ar";
    const name = source.unit ? source.unit.title : source.project.name;
    const heading = source.unit?.resale ? s.currentPlan : s.calculator;
    const price = source.unit?.price ? V.money(source.unit.price, lang, source.currency) : "";
    const back = target.unit ? { href: `/app/units/${encodeURIComponent(source.unit.code)}`, label: source.unit.code } : { href: `/app/catalogue/projects/${source.project.id}`, label: source.project.name };
    const body = html`${Kit.pageHeading({ title: heading, glyph: "calculator", description: html`<bdi>${name}</bdi>${price ? html` · <bdi>${price}</bdi>` : ""}`, back })}
    ${error ? Kit.notice({ tone: "bad", text: error, data: { "pay-failed": true } }) : ""}
    ${foundPart(req, view)}
    <div class="pay-layout" data-pay>
      ${calcForm(view)}
      <div class="pay-result" data-pay-result>${resultPart(view)}</div>
      ${sendForm(req, view, values)}
    </div>
    <script src="${assets.url("calculator.js")}" defer></script>`;
    return page(req, res, { title: `${heading} · ${name}`, nav: "catalogue", body }, status);
  }

  web.get("/payment", (req, res) => {
    const params = paramsOf(req);
    if (params.get("unit") || params.get("project")) return calculator(req, res, params);
    return chooser(req, res);
  });

  web.get("/payment/quote", async (req, res) => {
    const view = await load(req, paramsOf(req));
    if (view.error) return res.status(422).type("text/plain").send(errorLine(view, langOf(req)));
    return res.type("html").send(String(resultPart(view)));
  });

  web.get("/payment/schedule.xlsx", async (req, res) => {
    const view = await load(req, paramsOf(req));
    if (view.error) return fail(req, res, view);
    const { lang, source, quote } = view;
    const s = V.t(lang);
    if (quote.error || !quote.results.some((r) => r.ok)) return res.status(422).type("text/plain").send(quote.error ? errorLine(quote, lang) : V.errorText(quote.results[0].error, lang));
    const ExcelJS = require("exceljs");
    const wb = new ExcelJS.Workbook();
    const name = source.unit ? `${source.unit.code} · ${source.unit.title}` : source.project.name;
    quote.results.forEach((r, i) => {
      if (!r.ok) return;
      const ws = wb.addWorksheet(quote.results.length > 1 ? V.fill(s.option, { n: i + 1 }) : L(lang, "الجدول", "Schedule"), { views: [{ rightToLeft: lang !== "en" }] });
      ws.columns = [{ width: 26 }, { width: 28 }, { width: 18 }];
      // Long lines run across the sheet, in the sheet's own direction: a title that starts with a code stays Arabic.
      const line = (words, more = {}) => {
        const row = ws.addRow([words]);
        ws.mergeCells(row.number, 1, row.number, 3);
        row.getCell(1).alignment = { wrapText: true, vertical: "top", horizontal: lang === "en" ? "left" : "right", readingOrder: lang === "en" ? "ltr" : "rtl" };
        return Object.assign(row, more);
      };
      line(name, { font: { bold: true, size: 13 }, height: name.length > 55 ? 36 : 20 });
      line(titleOf(view, i));
      const money = (row) => (row.getCell(2).numFmt = "#,##0");
      money(ws.addRow([`${s.price} (${V.currencyName(r.currency, lang)})`, Number(view.body.price || source.unit?.price) || 0]));
      if (r.discount) money(ws.addRow([s.netPrice, r.net]));
      money(ws.addRow([s.down, r.down]));
      if (r.maintenance) money(ws.addRow([s.maintenanceRow, r.maintenance]));
      if (r.fees_total) money(ws.addRow([s.feesTotal, r.fees_total]));
      ws.addRow([]);
      ws.addRow([s.date, s.item, s.amount]).font = { bold: true };
      for (const row of r.rows) {
        const added = ws.addRow([row.date ? new Date(`${row.date}T00:00:00Z`) : s.noDate, rowLabel(row, lang), row.amount]);
        if (row.date) added.getCell(1).numFmt = "dd/mm/yyyy";
        added.getCell(3).numFmt = "#,##0";
      }
      const total = ws.addRow([s.total, "", r.grand_total]);
      total.font = { bold: true };
      total.getCell(3).numFmt = "#,##0";
      ws.addRow([]);
      line(disclaimer(lang), { height: 70 });
    });
    const buf = await wb.xlsx.writeBuffer();
    const file = String(source.unit?.code || "project").replace(/[^A-Za-z0-9_-]/g, "");
    return res.set({ "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="schedule-${file}.xlsx"` }).send(Buffer.from(buf));
  });

  web.post("/payment/resale-fill", async (req, res) => {
    const out = await Offers.fillResale(pool, me(req), req.body.unit);
    if (out.error) return fail(req, res, out);
    return res.redirect(303, `/app/payment?unit=${encodeURIComponent(String(req.body.unit))}`);
  });

  web.post("/payment/offers", async (req, res) => {
    const params = new URLSearchParams(String(req.body.state || ""));
    const view = await load(req, params);
    if (view.error) return fail(req, res, view);
    const values = Object.fromEntries(["lead", "client_name", "to", "lang"].map((k) => [k, String(req.body[k] || "").trim().slice(0, 80)]));
    const out = await Offers.create(pool, me(req), { ...view.body, ...values });
    if (out.error) return calculator(req, res, params, { error: errorLine(out, view.lang), values, status: 422 });
    return res.redirect(303, `/app/payment/offers/${out.offer.id}?done=${out.offer.status === "needs_approval" ? "waiting" : "created"}`);
  });

  web.get("/payment/offers", async (req, res) => {
    const lang = langOf(req);
    const s = V.t(lang);
    const q = Object.fromEntries(["status", "lead", "unit", "project"].map((k) => [k, String(req.query[k] || "").slice(0, 60)]).filter(([, v]) => v));
    const out = await Offers.list(pool, me(req), { ...q, page: req.query.page });
    if (out.error) return fail(req, res, out);
    const href = (more) => {
      const p = new URLSearchParams({ ...q, ...more });
      if (!p.get("status")) p.delete("status");
      return `/app/payment/offers${p.size ? `?${p}` : ""}`;
    };
    const body = html`${Kit.pageHeading({ title: s.offers, glyph: "card", actions: Kit.button({ href: `/app/payment/fit${q.lead ? `?lead=${encodeURIComponent(q.lead)}` : ""}`, label: s.budgetFit, variant: "quiet", size: "sm" }) })}
    <p class="row wrap">${Kit.chip({ text: s.all, href: href({ status: "", page: 1 }), current: !q.status })} ${Kit.chip({ text: s.waiting, href: href({ status: "needs_approval", page: 1 }), current: q.status === "needs_approval", count: out.waiting })}</p>
    <div class="stack" data-offers>${out.items.length ? out.items.map((o) => V.offerRow(o, lang)) : Kit.emptyState({ lang, text: s.noOffers, retry: false })}</div>
    ${Kit.pager({ page: out.page, pages: Math.ceil(out.total / PAGE), link: (n) => href({ page: n }), lang })}`;
    return page(req, res, { title: s.offers, nav: "payoffers", body });
  });

  const DONE = { created: "created", waiting: "waitingApproval", approved: "approved", declined: "declinedDone", withdrawn: "withdrawn" };

  async function offerPage(req, res, id, { sent = null, error = null, status = 200 } = {}) {
    const lang = langOf(req);
    const s = V.t(lang);
    const out = await Offers.get(pool, me(req), id);
    if (out.error) return fail(req, res, out);
    const o = out.offer;
    const action = (name) => `/app/payment/offers/${o.id}/${name}`;
    const csrf = html`<input type="hidden" name="_csrf" value="${req.session.csrf}">`;
    const post = (name, button) => html`<form method="post" action="${action(name)}" class="inline">${csrf}${button}</form>`;
    const who = o.lead ? html`<a href="/app/leads/${o.lead.ref}">${o.lead.name || o.lead.ref}</a>` : o.client_name;
    const mayWithdraw = o.status !== "revoked" && (o.mine || require("../../lib/authz").isManager(me(req)));
    const done = req.query.done === "saved" ? null : DONE[req.query.done];
    const reasons = o.reasons.length ? V.fill(s.outside, { s: V.reasonsText(o.reasons, lang) }) : "";
    const body = html`${Kit.pageHeading({ title: s.offer, glyph: "card", back: { href: "/app/payment/offers", label: s.offers } })}
    ${req.query.done === "saved" && !sent && !error ? Kit.notice({ tone: "ok", text: L(lang, "التعديل اتحفظ.", "Changes saved."), data: { "offer-done": "saved" } }) : ""}
    ${done && !sent && !error ? Kit.notice({ tone: req.query.done === "waiting" ? "warn" : "ok", text: s[done], data: { "offer-done": req.query.done } }) : ""}
    ${error ? Kit.notice({ tone: "bad", text: error, data: { "offer-error": true } }) : ""}
    <section class="ui-card stack" data-offer="${o.id}">
      <h2 dir="auto">${o.title}</h2>
      <p>${o.code ? html`<bdi dir="ltr">${o.code}</bdi> · ` : ""}<bdi>${V.money(o.price, lang, o.currency)}</bdi>${who ? html` · <bdi>${who}</bdi>` : ""}</p>
      <p class="muted ui-small">${V.fill(s.priceAt, { d: V.day(o.price_date) })}${o.by && !o.mine ? ` · ${V.fill(s.by, { n: o.by })}` : ""}</p>
      ${V.statusPills(o, lang)}
    </section>
    ${o.price_changed ? Kit.notice({ tone: "warn", text: V.fill(s.priceChanged, { v: V.money(o.price_changed.now, lang, o.currency) }), data: { "price-changed": true } }) : ""}
    ${reasons ? Kit.notice({ tone: "warn", text: reasons, data: { "pay-outside": o.reasons.join(" ") } }) : ""}
    ${o.status === "needs_approval" && !o.can_decide ? Kit.notice({ tone: "info", text: s.waitingApproval }) : ""}
    ${o.decline_note ? Kit.notice({ tone: "bad", text: V.fill(s.declinedBecause, { s: o.decline_note }) }) : ""}
    ${o.can_decide
      ? Kit.card({ data: { decide: true }, body: html`${post("approve", Kit.button({ label: s.approve, icon: "check" }))}
          <details><summary>${s.decline}</summary><form method="post" action="${action("decline")}" class="stack">${csrf}${Kit.textarea({ name: "note", label: s.declineNote, width: "full", maxlength: 300, rows: 2 })}${Kit.button({ label: s.decline, danger: true })}</form></details>` })
      : ""}
    ${sent
      ? html`<section class="ui-card stack" data-msg-box data-sent>
          <textarea data-share-copy data-copy-src rows="6" dir="auto" aria-label="${s.offer}">${sent.message}</textarea>
          <p class="share-url" data-share-url dir="ltr">${sent.url}</p>
          <p class="row wrap">${Kit.button({ href: sent.wa_url, label: s.whatsapp, icon: "send", attrs: { target: "_blank", rel: "noopener noreferrer" }, data: { "send-whatsapp": true, "wa-base": sent.wa_url.split("?")[0] } })} ${Kit.button({ label: L(lang, "انسخ اللينك", "Copy link"), type: "button", variant: "quiet", data: { copy: "[data-share-url]", "copy-fail": L(lang, "مقدرتش أنسخ اللينك. حدده وانسخه بإيدك.", "Couldn't copy the link. Select it and copy it yourself.") } })}</p>
        </section>`
      : ""}
    ${o.commission_lines.map((line) => html`<p data-commission><strong dir="auto">${line}</strong></p>`)}
    ${o.can_send
      ? html`<form method="post" action="${action("send")}" class="ui-card stack" data-offer-send>${csrf}
          ${Kit.textInput({ name: "commission", label: s.commission, value: o.commission ? (o.commission.pct ? `${o.commission.pct}%` : String(o.commission.amount)) : "", width: "full", dir: "ltr", maxlength: 20, autocomplete: "off" })}
          ${Kit.select({ name: "commission_currency", label: s.commissionCurrency, value: o.commission?.currency || o.currency, width: "full", options: CURRENCIES.map((c) => [c, V.currencyName(c, lang)]) })}
          <p class="muted ui-small">${s.commissionHint}</p>
          ${Kit.button({ label: sent ? s.updateOffer : s.send, icon: "send", variant: sent ? "quiet" : undefined })}
        </form>`
      : ""}
    <p class="row wrap" data-offer-actions>
      ${o.sent_at ? Kit.button({ href: focusHref({ kind: "offer", id: o.id }), label: L(lang, "عرض نشاط اللينك", "View link activity"), variant: "quiet", icon: "link" }) : ""}
      ${o.status === "ready" ? Kit.button({ href: `/app/payment/offers/${o.id}/pdf`, label: s.pdf, variant: "quiet", icon: "book" }) : ""}
      ${o.code ? Kit.button({ href: `/app/payment?unit=${encodeURIComponent(o.code)}${o.lead ? `&lead=${encodeURIComponent(o.lead.ref)}` : ""}`, label: L(lang, "إعادة الحساب في الحاسبة", "Recalculate in calculator"), variant: "quiet", icon: "calculator" }) : o.project_id ? Kit.button({ href: `/app/payment?project=${encodeURIComponent(o.project_id)}${o.lead ? `&lead=${encodeURIComponent(o.lead.ref)}` : ""}`, label: L(lang, "إعادة الحساب في الحاسبة", "Recalculate in calculator"), variant: "quiet", icon: "calculator" }) : ""}
    </p>
    ${o.status !== "revoked" && (o.mine || require("../../lib/authz").isManager(me(req)))
      ? html`<details class="ui-card offer-edit" data-offer-edit><summary><strong>${L(lang, "تعديل بيانات العرض", "Edit offer details")}</strong></summary>
        <form method="post" action="${action("edit")}" class="stack">${csrf}
          ${Kit.textInput({ name: "title", label: L(lang, "عنوان العرض", "Offer title"), value: o.title || "", width: "full", maxlength: 120, required: true })}
          ${Kit.textInput({ name: "client_name", label: s.clientName, value: o.client_name || "", width: "full", maxlength: 80 })}
          ${Kit.button({ type: "submit", size: "sm", label: L(lang, "حفظ التعديل", "Save changes") })}
        </form>
      </details>`
      : ""}
    ${o.sent_at
      ? Kit.card({ data: { "offer-opens": o.opens }, body: V.pairs([[s.opens, o.opens], [s.pdfs, o.pdfs], [s.showings, o.showings], [s.lastOpened, o.last_opened_at ? V.date(o.last_opened_at) : s.notOpened]]) })
      : ""}
    ${o.options.map((opt, i) => Kit.card({ title: html`<bdi>${opt.title || (o.options.length > 1 ? V.fill(s.option, { n: i + 1 }) : "")}</bdi>`, body: V.resultDetails(opt.result, lang, { name: `offer${i}` }) }))}
    ${V.disclaimerText(lang)}
    ${mayWithdraw ? html`<form method="post" action="${action("revoke")}" data-confirm="${s.withdrawAsk}">${csrf}${Kit.button({ label: s.withdraw, variant: "quiet", danger: true, size: "sm", icon: "stop", data: { "offer-withdraw": true } })}</form>` : ""}`;
    return page(req, res, { title: `${s.offer} · ${o.code || o.title}`, nav: "payoffers", body }, status);
  }

  web.get("/payment/offers/:id", (req, res) => offerPage(req, res, req.params.id));

  const change = (name, done, run) =>
    web.post(`/payment/offers/:id/${name}`, async (req, res) => {
      const out = await run(req);
      if (out.error) return offerPage(req, res, req.params.id, { error: errorLine(out, langOf(req)), status: out.error === "forbidden" ? 403 : 422 });
      return res.redirect(303, `/app/payment/offers/${out.offer.id}?done=${done}`);
    });
  change("approve", "approved", (req) => Offers.approve(pool, me(req), req.params.id));
  change("decline", "declined", (req) => Offers.decline(pool, me(req), req.params.id, { note: req.body.note || "" }));
  change("edit", "saved", (req) => Offers.update(pool, me(req), req.params.id, { title: req.body.title, clientName: req.body.client_name }));
  change("revoke", "withdrawn", (req) => Offers.revoke(pool, me(req), req.params.id));

  web.post("/payment/offers/:id/send", async (req, res) => {
    const out = await Offers.send(pool, me(req), req.params.id, { commission: req.body.commission, commission_currency: req.body.commission_currency });
    if (out.error) return offerPage(req, res, req.params.id, { error: errorLine(out, langOf(req)), status: 422 });
    return offerPage(req, res, req.params.id, { sent: out });
  });

  web.get("/payment/offers/:id/pdf", async (req, res) => {
    const lang = langOf(req);
    const byBroker = await RateLimit.hit(pool, `pdf:broker:${me(req).id}`, PDF_BROKER);
    if (!byBroker.allowed) return res.status(429).set("Retry-After", String(byBroker.retryAfterSec)).send(L(lang, "طلبات كتير؛ جرب بعد شوية.", "Too many requests; try again later."));
    const byIp = await RateLimit.hit(pool, `pdf:ip:${req.ip}`, PDF_IP);
    if (!byIp.allowed) return res.status(429).set("Retry-After", String(byIp.retryAfterSec)).send(L(lang, "طلبات كتير؛ جرب بعد شوية.", "Too many requests; try again later."));
    let out;
    try {
      out = await Offers.pdf(pool, me(req), req.params.id);
    } catch (err) {
      if (err?.code === "QUEUE_FULL") {
        return res.status(503).set("Retry-After", "5").send(L(lang, "السيرفر مشغول دلوقتي؛ جرب كمان ثواني.", "Server is busy right now; please try again in a few seconds."));
      }
      if (err?.code === "PDF_TOO_LARGE") {
        return res.status(422).send(L(lang, "العرض كبير أوي على ملف PDF واحد.", "This offer is too large for a single PDF."));
      }
      throw err;
    }
    if (out.error) return fail(req, res, out);
    return res.set({ "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${out.filename}"` }).send(out.pdf);
  });

  web.get("/payment/fit", async (req, res) => {
    const lang = langOf(req);
    const s = V.t(lang);
    const q = Object.fromEntries(["down", "installment", "frequency", "years", "type", "project", "lead"].map((k) => [k, clean(req.query[k]).slice(0, 40)]));
    q.frequency = q.frequency || "monthly";
    const asked = q.down !== "" && q.installment !== "";
    const out = asked ? await Offers.fit(pool, me(req), { ...q, page: req.query.page }) : null;
    if (out?.error && out.error !== "invalid") return fail(req, res, out);
    const lead = q.lead ? await Leads.getLead(pool, me(req), q.lead) : null;
    const types = Object.keys(Describe.TYPE_LABELS).map((k) => [k, Describe.typeLabel({ property_type: k }, lang)]);
    const unitCard = (c) => {
      const calc = new URLSearchParams({ unit: c.code, ...(lead ? { lead: Card.refLabel(lead.ref) } : {}) });
      const over = [c.over.down ? V.fill(s.overDown, { v: V.money(c.over.down, lang) }) : "", c.over.monthly ? V.fill(s.overMonthly, { v: V.money(c.over.monthly, lang) }) : ""].filter(Boolean);
      return Kit.card({
        data: { fit: c.code },
        title: html`<span dir="ltr">${c.code}</span> · ${c.title}`,
        body: html`${V.pairs([
          [s.price, V.money(c.price, lang)],
          [s.down, V.money(c.result.down, lang)],
          c.result.installments ? [s.installment, V.installments(c.result, lang)] : null,
          c.result.installments ? [s.monthlyEq, V.money(c.result.monthly, lang)] : null,
          [s.first12, V.first12(c.result, lang)]
        ])}
        ${c.option.title ? html`<p class="muted ui-small">${c.option.title}</p>` : ""}
        ${over.length ? html`<p class="row wrap">${over.map((o) => Kit.tag({ text: o, tone: "warn" }))}</p>` : ""}
        <p class="row wrap">${Kit.button({ href: `/app/payment?${calc}`, label: s.calculator, variant: "quiet", size: "sm", icon: "calculator" })} ${Kit.choice({ type: "checkbox", name: "code", value: c.code, text: s.pick })}</p>`
      });
    };
    const group = (title, cards, key) => (cards.length ? html`<div class="stack" data-fit-group="${key}"><h2>${title}</h2>${cards.map(unitCard)}</div>` : "");
    const results = !asked
      ? html`<p class="muted">${s.fitAsk}</p>`
      : out.error
        ? Kit.notice({ tone: "bad", text: V.errorText(out.field, lang) })
        : !out.total
          ? Kit.emptyState({ lang, text: s.noFit, retry: false })
          : html`<form method="post" action="/app/compare" class="stack">
            <input type="hidden" name="_csrf" value="${req.session.csrf}">${lead ? hidden("lead", Card.refLabel(lead.ref)) : ""}${hidden("lang", lead?.lang === "en" ? "en" : "ar")}
            ${group(s.fits, out.fits, "fits")}${group(s.near, out.near, "near")}
            <p class="muted ui-small">${s.max5}</p>${Kit.button({ label: s.compare, variant: "quiet", icon: "compare" })}
          </form>
          ${Kit.pager({ page: out.page, pages: Math.ceil(out.total / PAGE), link: (n) => `/app/payment/fit?${new URLSearchParams({ ...q, page: n })}`, lang })}`;
    const body = html`${Kit.pageHeading({ title: s.budgetFit, glyph: "money", description: lead ? lead.name || Card.refLabel(lead.ref) : "", back: lead ? { href: `/app/leads/${Card.refLabel(lead.ref)}`, label: Card.refLabel(lead.ref) } : null })}
    <form method="get" action="/app/payment/fit" class="ui-card stack">
      ${q.lead ? hidden("lead", q.lead) : ""}${q.project ? hidden("project", q.project) : ""}
      <div class="grid">
        ${input("down", s.fitDown, q.down, { required: true })}
        ${input("installment", s.fitInstallment, q.installment, { required: true })}
        ${Kit.select({ name: "frequency", label: s.frequency, value: q.frequency, width: "full", options: V.FREQUENCIES.map((f) => [f, s[f]]) })}
        ${input("years", s.fitYears, q.years)}
        ${Kit.select({ name: "type", label: s.fitType, value: q.type, width: "full", options: [["", s.anyType], ...types] })}
      </div>
      ${Kit.button({ label: s.fitShow, icon: "search" })}
    </form>
    ${results}`;
    return page(req, res, { title: s.budgetFit, nav: "budgetfit", body });
  });
}

/** The lead page's payment section: the latest offers and the budget search. */
async function leadSection(pool, broker, lead, { canWork, lang, rentOnly = false, unit = null }) {
  const s = V.t(lang);
  const ref = Card.refLabel(lead.ref);
  const out = await Offers.list(pool, broker, { lead: ref, brief: true });
  const items = out.items || [];
  if (!items.length && (!canWork || rentOnly)) return "";
  const calc = canWork && unit && unit.listing_type !== "rent"
    ? Kit.button({ href: `/app/payment?unit=${encodeURIComponent(unit.code)}&lead=${ref}`, label: s.calculator, variant: "quiet", size: "sm", icon: "calculator" })
    : "";
  return html`<section class="ui-card stack" id="payment-offers"><h2>${icon("card", 18)} ${s.offers}</h2>
    ${items.length ? html`<div class="stack">${items.map((o) => V.offerRow(o, lang))}</div>` : html`<p class="muted">${s.noOffers}</p>`}
    <p class="row wrap">${calc} ${canWork ? Kit.button({ href: `/app/payment/fit?lead=${ref}`, label: s.budgetFit, variant: "quiet", size: "sm", icon: "money" }) : ""} ${out.total > 3 ? Kit.button({ href: `/app/payment/offers?lead=${ref}`, label: s.allOffers, variant: "quiet", size: "sm" }) : ""}</p></section>`;
}

module.exports = { register, leadSection };
