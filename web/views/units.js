// web/views/units.js — Unit fragments for the web, built from domain/describe.js (the one template)
"use strict";

const Describe = require("../../domain/describe");
const Kit = require("./kit");
const { html, phoneLtr, phoneOrText } = require("../html");
const { icon } = require("../icons");
const { L } = require("../../lib/copy");
const Delivery = require("../../domain/delivery");

/** The unit status buttons: [value, Arabic, English]. Same labels as the app. */
const UNIT_STATUS_BUTTONS = [["active", "متاحة", "Available"], ["sold", "اتباعت", "Sold"], ["archived", "أرشيف", "Archived"]];
/** The three status buttons as a form that posts one status (back = the page to return to). */
function statusForm(code, en, csrf, back = "") {
  const href = `/app/units/${encodeURIComponent(code)}`;
  return html`<form method="post" action="${href}/status" class="uc-actions" data-unit-status-row><input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="back" value="${back}">${UNIT_STATUS_BUTTONS.map(([v, ar, enLabel]) => Kit.button({ label: en ? enLabel : ar, name: "status", value: v, variant: "quiet", size: "sm", data: { "set-status": v } }))}</form>`;
}
const stripMarkdown = (s) => String(s || "").replace(/[*`_]/g, "");

/** The web listing card with web controls for bulk selection, access and status. */

/** The card price: the amount large, the scale and currency ("M EGP", "مليون ج.م", "/ month") smaller beside it. */
function priceLine(price) {
  const m = /^([\d.,]+[MK]?)\s*(.*)$/.exec(String(price));
  if (!m) return html`<b class="uc-price">${price}</b>`;
  return html`<b class="uc-price"><bdi class="uc-amt" dir="ltr">${m[1]}</bdi>${m[2] ? html` <span class="uc-unit">${m[2]}</span>` : ""}</b>`;
}

/** The bar under a list of tickable units (checkboxes with form="shortlist"): one link for a client. */
function shortlistBar(lang, { lead = "" } = {}) {
  return html`<form id="shortlist" method="post" action="/app/compare" class="bulkbar">
  ${lead ? html`<input type="hidden" name="lead" value="${lead}">` : ""}
  <input type="hidden" name="lang" value="${lang === "en" ? "en" : "ar"}">
  ${Kit.button({ label: L(lang, "رشّحهم لليد", "Send as shortlist"), icon: "send", data: { "no-tg-main": true } })}
</form>`;
}

function resultItem(l, lang = "ar", { selectable = false, pickForm = "bulk", ask = null, back = "", badge = "", restore = false, thumb = null, mine = false, actions = null } = {}) {
  const en = lang === "en";
  // The place and its phase on the card: "Madinaty · B10".
  const place = en ? l.compound_en || l.details?.compound_en || l.compound : l.compound || l.compound_en;
  const phase = en ? l.phase_en : l.phase_ar;
  const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
  // Keep the code in its own chip when the unit has a place or phase to use as the title.
  const title = [place, phase].filter((x, i, all) => x && !same(x, l.code) && !all.slice(0, i).some((y) => y && same(y, x))).join(" · ");
  const location = [l.district, l.city].filter((x, i, all) => x && !same(x, place || "") && !all.slice(0, i).some((y) => y && same(y, x))).join(" · ");
  const floorShort = Describe.floorShortLabel(l, lang);
  const size = [
    Describe.bedsLabel(l, lang) && { ico: "bed", text: Describe.bedsLabel(l, lang) },
    Describe.bathsLabel(l, lang) && { ico: "bath", text: Describe.bathsLabel(l, lang) },
    Describe.areaLabel(l, lang) && { ico: "area", text: Describe.areaLabel(l, lang) },
    floorShort && { ico: "stairs", text: floorShort, label: Describe.floorLabel(l, lang) }
  ].filter(Boolean);
  const price = stripMarkdown(Describe.priceLabel(l, lang));
  const delivery = Delivery.formatDelivery(l, lang);
  const pay = Describe.paymentHint(l, lang);
  const tags = Describe.cardChips(l, lang);
  const finishing = Describe.finishingLabel(l, lang);
  const deal = l.listing_type === "sale" ? (en ? "For sale" : "للبيع") : l.listing_type === "rent" ? (en ? "For rent" : "للإيجار") : "";
  const property = l.property_type && Describe.TYPE_LABELS[String(l.property_type).toLowerCase()] ? Describe.typeLabel(l, lang) : "";
  const href = `/app/units/${encodeURIComponent(l.code)}`;
  // Review rows (the 21-day list) pass `actions` = { csrf, can(row), back }: the status buttons fold under a details block.
  const acts = actions && l.status !== "deleted" && actions.can(l) ? statusForm(l.code, en, actions.csrf, actions.back) : "";
  const body = html`${pay || delivery ? html`<ul class="tags">${pay ? html`<li>${stripMarkdown(pay)}</li>` : ""}${delivery ? html`<li>${Kit.tag({ tone: "ok", text: stripMarkdown(delivery) })}</li>` : ""}</ul>` : ""}
    ${tags.length ? html`<ul class="uc-feat">${tags.map((t) => html`<li>${t}</li>`)}</ul>` : ""}`;
  return html`<li class="ui-card result unitcard${selectable ? " inventory-unitcard" : ""}" data-code="${l.code}">
  ${selectable ? html`<input class="pick" type="checkbox" name="code" value="${l.code}" form="${pickForm}" aria-label="${l.code}">` : ""}
  <a class="uc-main" href="${href}">
    <span class="uc-photo${thumb ? "" : " uc-no-photo"}">
      ${thumb ? html`<img class="uc-thumb" src="${thumb.thumb}" alt="" width="240" height="240" loading="lazy" decoding="async" data-full="${thumb.url}">` : icon("units", 28)}
      ${badge ? html`<span class="uc-over-top"><span class="uc-pill solid-primary" data-status-badge>${badge}</span></span>` : ""}
      <span class="uc-over-bottom"><span class="uc-pill solid-code"><bdi dir="ltr">${l.code}</bdi></span></span>
    </span>
    <span class="uc-info">
      ${property || deal || finishing || mine ? html`<span class="uc-pills">
        ${deal ? html`<span class="uc-pill tone-primary" data-deal-type="${l.listing_type}">${deal}</span>` : ""}
        ${property ? html`<span class="uc-pill tone-neutral" data-property-type="${l.property_type}">${property}</span>` : ""}
        ${finishing ? html`<span class="uc-pill tone-neutral">${finishing}</span>` : ""}
        ${mine ? html`<span class="uc-pill tone-accent">${en ? "Mine" : "بتاعتي"}</span>` : ""}
      </span>` : ""}
      <strong class="uc-title">${title || html`<bdi dir="ltr">${l.code}</bdi>`}</strong>
      ${price ? priceLine(price) : ""}
      ${location ? html`<span class="uc-sub">${icon("pin", 14)} ${location}</span>` : ""}
      ${size.length ? html`<span class="uc-size">${size.map((fact) => (fact.label ? html`<span aria-label="${fact.label}">${icon(fact.ico, 15)} ${stripMarkdown(fact.text)}</span>` : html`<span>${icon(fact.ico, 15)} ${stripMarkdown(fact.text)}</span>`))}</span>` : ""}
    </span>
    <span class="uc-chev" aria-hidden="true">${icon("back", 16)}</span>
  </a>
  ${actions ? html`<details class="uc-more" data-unit-more><summary>${en ? "Details" : "التفاصيل"}</summary>${body}${acts}</details>` : body}
  ${restore ? html`<form method="post" action="/app/units/bulk" class="row"><input type="hidden" name="code" value="${l.code}"><input type="hidden" name="action" value="available">${Kit.button({ label: en ? "Mark available again" : "رجّعها متاحة", variant: "quiet", size: "sm", icon: "check", data: { "mark-available": true } })}</form>` : ""}
  ${ask === "ask"
    ? html`<form method="post" action="${href}/access" class="row"><input type="hidden" name="back" value="${back}">${Kit.button({ label: en ? "Ask for private details" : "اطلب البيانات الخاصة", variant: "quiet", size: "sm", icon: "lock", data: { "ask-details": true } })}</form>`
    : ask === "pending"
      ? html`<p class="muted ui-small" data-ask-pending>${icon("lock", 14)} ${en ? "Requested. A manager will answer." : "اتطلبت. المدير هيرد."}</p>`
      : ""}
</li>`;
}

/** Every fact (and, for brokers, the internal lines) as a list. */
function factList(l, lang = "ar", { internal = true, overview = false, ownerProfile = null, ownerMove = "", tags = "" } = {}) {
  // A linked owner already has a permission-checked profile. Keep the text fallback for unlinked units.
  const source = ownerProfile ? { ...l, details: { ...l.details, owner_name: null } } : l;
  const lines = [...Describe.factLines(l, lang, { markMissing: internal && !overview }), ...(internal ? Describe.internalLines(source, lang) : [])].map(stripMarkdown);
  const detail = (line) => {
    const contact = line.match(/^(📞 (?:Owner phone|تليفون المالك): |👤 (?:Owner|المالك): |🤝 (?:Co-broker|بروكر مشارك): )(.*)$/s);
    if (!contact) return line;
    const [, label, value] = contact;
    return html`${overview ? label.slice(label.indexOf(" ") + 1) : label}${label.startsWith("📞") ? phoneLtr(value) : phoneOrText(value)}`;
  };
  if (!overview) return html`<ul class="facts">${lines.map((line) => html`<li>${detail(line)}</li>`)}</ul>`;

  // Use the same permission-filtered copy as the form, but don't infer the price from line order.
  const headline = lines.shift().replace(/^🏠 /, "");
  const price = Describe.priceLabel(l, lang);
  const floorShort = Describe.floorShortLabel(l, lang);
  const specs = [
    ["area", Describe.areaLabel(l, lang)], ["bed", Describe.bedsLabel(l, lang)], ["bath", Describe.bathsLabel(l, lang)],
    ["stairs", floorShort, Describe.floorLabel(l, lang)],
    [l.is_ready ? "key" : "calendar", Delivery.formatDelivery(l, lang, { icon: false })]
  ].filter(([, value]) => value);
  const rest = lines.filter((line) => !/^(💰|📐|🔑|🗓) /u.test(line));
  const icons = { "👤": "leads", "📞": "phone", "🤝": "team", "🔗": "link", "🏠": "pin", "📍": "pin", "🔢": "tag", "📝": "clipboard", "🏗️": "building", "🏢": "units", "✨": "spark", "🌳": "area", "💼": "deal", "💵": "money", "🏦": "card", "📆": "calendar" };
  const row = (line) => {
    const name = icons[line.split(" ", 1)[0]];
    const content = detail(name === "units" ? line.replaceAll(" ❔ ", ": ") : line);
    return html`<li>${name ? icon(name, 16) : ""}<span>${name && typeof content === "string" ? content.slice(content.indexOf(" ") + 1) : content}</span></li>`;
  };
  const people = rest.filter((line) => ["leads", "phone", "team"].includes(icons[line.split(" ", 1)[0]]));
  const more = rest.filter((line) => !people.includes(line));
  return html`${price ? html`<strong class="unit-price">${stripMarkdown(price)}</strong>` : ""}
    <h2>${headline}</h2>
    ${specs.length ? html`<ul class="unit-specs">${specs.map(([name, value, label]) => (label ? html`<li aria-label="${label}">${icon(name, 17)} ${value}</li>` : html`<li>${icon(name, 17)} ${value}</li>`))}</ul>` : ""}
    ${tags}
    ${people.length || ownerProfile || ownerMove ? html`<ul class="unit-extra unit-owner-card">
      ${ownerProfile ? html`<li>${icon("leads", 16)} <span>${lang === "en" ? "Owner" : "المالك"}: ${ownerProfile}</span></li>` : ""}
      ${people.map(row)}
      ${ownerMove ? html`<li class="unit-owner">${ownerMove}</li>` : ""}</ul>` : ""}
    ${more.length ? html`<details class="unit-more"><summary>${icon("clipboard", 17)} ${lang === "en" ? "All details" : "كل التفاصيل"}</summary><ul class="unit-extra">${more.map(row)}</ul></details>` : ""}`;
}

module.exports = { stripMarkdown, resultItem, shortlistBar, factList, statusForm };
