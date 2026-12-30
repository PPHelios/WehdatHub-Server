// web/routes/publicUnit.js — Public unit pages for clients: /<agency-slug>/<unit-code>?s=<share-token>.
// Rendered only from domain/publicUnit.js (the allowlist serializer); noindex; OG tags for link previews;
// a real client's open alerts the broker who shared the link. Phase 2 step 2: an "I'm interested" form (name, phone,
// a contact notice under Send (F19); honeypot and rate limits) makes a lead for the broker who shared the link (source "Unit link") and alerts them.
"use strict";

const Kit = require("../views/kit");

const express = require("express");
const Swallow = require("../../lib/swallow");
const Leads = require("../../services/leads");
const Gallery = require("../../services/projectGallery");
const Notifications = require("../../lib/notifications");
const Card = require("../../domain/leadCard");
const Share = require("../../lib/shareLinks");
const RateLimit = require("../../lib/rateLimit");
const Links = require("../../lib/links");
const PublicUnit = require("../../domain/publicUnit");
const ClientPlans = require("../../domain/clientPlans");
const Catalogue = require("../../services/catalogue");
const Stages = require("../../domain/leadStages");
const SchedulePdf = require("../../lib/schedulePdf");
const OgCard = require("../../lib/ogCard");
const Compare = require("../../lib/compareLinks");
const OwnerConfirm = require("../../services/ownerConfirm");
const FirstYear = require("../../domain/firstYear");
const { pictureData, coverFacts } = require("../../services/paymentOffersClient");
const { hidesAvatar } = require("../../domain/avatars");
const { photoUrl } = require("../../lib/supabase");
const { carousel } = require("../views/carousel");
const { RESERVED_SLUGS } = require("../../domain/slug");
const Session = require("../session");
const { securityHeaders, sameOrigin } = require("../security");
const { html, layout } = require("../html");
const { icon } = require("../icons");

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;
const CODE = /^[A-Za-z0-9][A-Za-z0-9_\-.]{1,29}$/;
const { L } = require("../../lib/copy");
const { phoneField } = require("../views/phoneHelp");
const { disclaimerText } = require("../views/payment");
const INTEREST_IP = { limit: 5, windowSec: 3600 };
const INTEREST_LINK = { limit: 20, windowSec: 24 * 3600 };
const PDF_IP = { limit: 20, windowSec: 3600 };
const num = (n) => Math.round(Number(n) || 0).toLocaleString("en-US");
const money = (n, lang, currency = "EGP") => `${num(n)} ${currency === "EGP" ? L(lang, "ج.م", "EGP") : currency}`;

const INTEREST_ERRORS = {
  name: ["اكتب اسمك.", "Enter your name."],
  phone: ["اكتب رقم موبايل صحيح.", "Enter a valid mobile number."],
  rate: ["طلبات كتير؛ جرب بعد شوية.", "Too many requests; try again later."],
  no_contact: ["مفيش حد متاح يرد على الطلب دلوقتي. جرب تكلم الشركة على طول.", "No one is available to receive requests right now. Please contact the agency directly."]
};

const FACT_ICONS = [
  { test: /مساحة|area/i, icon: "area", ar: "المساحة", en: "Area" },
  { test: /غرف|نوم|حمام|bed|bath/i, icon: "bed", ar: "الغرف والحمامات", en: "Rooms & Baths" },
  { test: /دور|floor/i, icon: "stairs", ar: "الدور", en: "Floor" },
  { test: /تشطيب|finishing/i, icon: "spark", ar: "التشطيب", en: "Finishing" },
  { test: /تسليم|delivery/i, icon: "key", ar: "التسليم", en: "Delivery" },
  { test: /فرش|furnishing/i, icon: "home", ar: "الفرش", en: "Furnishing" },
  { test: /جاردن|حوش|garden/i, icon: "sun", ar: "الحديقة", en: "Garden" },
  { test: /روف|سطح|roof/i, icon: "pin", ar: "الروف", en: "Roof" },
  { test: /جراج|parking|garage/i, icon: "tag", ar: "الجراج", en: "Parking" }
];

function formatFactItem(f, lang) {
  const en = lang === "en";
  let iconName = "";
  let label = "";
  let value = f;
  const emojiMatch = f.match(/^([\p{Extended_Pictographic}\u200d\ufe0f]+)\s*(.*)$/u);
  if (emojiMatch) value = emojiMatch[2];
  const colon = value.indexOf(":");
  if (colon !== -1) {
    label = value.slice(0, colon).trim();
    value = value.slice(colon + 1).trim();
  }
  const textForLookup = (label || value || f).toLowerCase();
  for (const item of FACT_ICONS) {
    if (item.test.test(textForLookup)) {
      iconName = item.icon;
      if (!label) label = en ? item.en : item.ar;
      break;
    }
  }
  if (!label) label = en ? "Specification" : "المواصفات";
  return html`<li><div class="fact-head">${iconName ? html`<span class="fact-ico">${icon(iconName, 14)}</span>` : ""}<span class="fact-lbl">${label}</span></div><strong class="fact-val"><bdi>${value}</bdi></strong></li>`;
}

function interestForm(u, { action, error, values = {}, sent, words = {} }) {
  const lang = u.lang;
  if (sent) {
    return Kit.notice({
      tone: "ok",
      title: L(lang, "وصلنا طلبك", "We got your request"),
      text: words.sent || L(lang, "هنكلمك قريب بخصوص الوحدة دي.", "We'll call you soon about this unit."),
      attrs: { id: "interest" }
    });
  }
  return html`<form method="post" action="${action}" class="ui-card stack" id="interest">
  <h2>${icon("leads", 18)} ${words.title || L(lang, "مهتم بالوحدة دي؟", "Interested in this unit?")}</h2>
  ${error ? Kit.notice({ tone: "bad", text: INTEREST_ERRORS[error][lang === "en" ? 1 : 0] }) : ""}
  <label>${L(lang, "الاسم", "Name")} <input name="name" required maxlength="60" autocomplete="name" value="${values.name || ""}"></label>
  ${phoneField(lang, { name: "phone", label: L(lang, "الموبايل", "Mobile"), value: values.phone, required: true })}
  <label>${L(lang, "رسالة (اختياري)", "Message (optional)")} <textarea name="message" maxlength="500" rows="2">${values.message || ""}</textarea></label>
  <label class="hp" aria-hidden="true">Website <input name="website" tabindex="-1" autocomplete="off"></label>
  ${Kit.button({ label: words.button || L(lang, "ابعت", "Send") })}
  <p class="muted ui-small">${words.consent || L(lang, "لما تبعت، بتوافق إن الشركة تتواصل معاك بخصوص الوحدة دي وتحفظ اسمك ورقمك عشان المتابعة.", "By sending, you agree the agency may contact you about this unit and keep your name and number for that.")}</p>
</form>`;
}

/** Shared Open Graph + Twitter Card tags for public client links (units, offers, comparisons). */
function ogTags({ title, description = "", imageUrl = null, url, lang = "ar", siteName = "" }) {
  return html`<meta property="og:type" content="website">
<meta property="og:title" content="${title}">
${description ? html`<meta property="og:description" content="${description}">` : ""}
${imageUrl
    ? html`<meta property="og:image" content="${imageUrl}">
<meta property="og:image:type" content="image/jpeg">
<meta property="og:image:width" content="${OgCard.WIDTH}">
<meta property="og:image:height" content="${OgCard.HEIGHT}">
<meta property="og:image:alt" content="${title}">`
    : ""}
<meta property="og:url" content="${url}">
<meta property="og:locale" content="${lang === "en" ? "en_US" : "ar_EG"}">
${siteName ? html`<meta property="og:site_name" content="${siteName}">` : ""}
<meta name="twitter:card" content="${imageUrl ? "summary_large_image" : "summary"}">
${imageUrl ? html`<meta name="twitter:image" content="${imageUrl}">` : ""}`;
}

/** Shared sender for branded 1200×630 OG preview JPEGs (handles queue saturation, caching headers, and fallback). */
async function sendOgCard(res, spec, { onFail, label = "OG card" } = {}) {
  try {
    const jpg = await OgCard.renderOgCard(spec);
    return res.set({ "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=86400", "X-Robots-Tag": "noindex, nofollow, noarchive" }).send(jpg);
  } catch (err) {
    if (err?.code === "QUEUE_FULL") return res.set("Retry-After", "5").status(503).type("text/plain").send("Busy");
    console.warn(`${label} render failed:`, err.message);
    if (spec.imageUrl) return res.redirect(302, spec.imageUrl);
    if (onFail) return onFail();
    return res.status(404).type("text/plain").send("Not found");
  }
}

/** Branded 1200×630 card spec for a single public unit (solo-safe: falls back to broker name when agency has none). */
function unitOgSpec(unit, ogImage = undefined) {
  return {
    lang: unit.lang,
    title: unit.headline,
    price: unit.price || "",
    specs: unit.og.description || "",
    badge: unit.code || "",
    brandName: unit.agency.name || unit.contact?.name || "",
    logoUrl: unit.agency.logo_url || "",
    imageUrl: ogImage !== undefined ? ogImage : unit.images[0] || ""
  };
}

/** Branded 1200×630 card spec for a comparison shortlist. */
function compareOgSpec(units, { agency, contact, lang }) {
  const active = units.filter((u) => u.status === "active");
  const en = lang === "en";
  const count = active.length;
  const label = en ? `${count} ${count === 1 ? "unit" : "units"} compared` : `مقارنة ${count} وحدات`;
  const firstImg = active.map((u) => u.images[0]).find(Boolean) || "";
  const summary = active
    .map((u) => u.headline)
    .filter(Boolean)
    .slice(0, 3)
    .join(" · ");
  const brand = agency.name || contact?.name || "";
  return {
    lang,
    title: label,
    price: "",
    specs: summary,
    badge: active.map((u) => u.code).slice(0, 3).join(" · "),
    brandName: brand,
    logoUrl: agency.logo_url || "",
    imageUrl: firstImg
  };
}

/** One plan's dated table: date, item, amount (maintenance on its own lines) and the total, narrow enough for a phone. */
function scheduleTable(schedule, plan, lang) {
  const currency = schedule.plan.currency;
  const maintenance = L(lang, "الصيانة", "Maintenance");
  const rows = schedule.rows.flatMap((r) => [
    ...(r.amount > 0 ? [{ date: r.date, label: r.label, amount: r.amount }] : []),
    ...(r.maintenance > 0 ? [{ date: r.date, label: maintenance, amount: r.maintenance }] : [])
  ]);
  if (schedule.plan.summary.maintenance && !schedule.totals.maintenance_scheduled) rows.push({ date: null, label: maintenance, amount: schedule.plan.summary.maintenance });
  const total = rows.reduce((sum, r) => sum + Number(r.amount || 0), 0);
  return html`<table class="pay-rows" data-schedule="${plan}"><thead><tr><th scope="col">${L(lang, "الميعاد", "Due")}</th><th scope="col">${L(lang, "البند", "Item")}</th><th scope="col">${L(lang, "المبلغ", "Amount")}</th></tr></thead>
    <tbody>${rows.map((r) => html`<tr><td>${r.date ? html`<bdi dir="ltr">${r.date}</bdi>` : L(lang, "الميعاد مش محدد", "Date not set")}</td><td>${r.label}</td><td>${money(r.amount, lang, currency)}</td></tr>`)}</tbody>
    <tfoot><tr><th scope="row" colspan="2">${schedule.plan.fees.length ? L(lang, "الإجمالي من غير المصاريف", "Total without fees") : L(lang, "الإجمالي", "Total")}</th><td>${money(total, lang, currency)}</td></tr></tfoot></table>`;
}

/** C7: the plans with their numbers; one plan's dated schedule when chosen (?plan=), and its PDF. */
function plansSection(u, { base, plan = null, schedule = null }) {
  const lang = u.lang;
  if (!u.plans.length) return "";
  return html`<section class="ui-card" id="plans">
  <h2>${icon("card", 18)} ${L(lang, "أنظمة السداد", "Payment plans")}</h2>
  ${u.plans.map((p) => html`<div class="ui-card${plan === p.index ? " is-info" : ""}" data-plan="${p.index}">
    <h3>${p.name}</h3>
    <ul>
      <li>${L(lang, "المقدم", "Down payment")} ${p.down_payment_pct}%: <strong>${money(p.summary.down_payment, lang, p.currency)}</strong></li>
      ${p.summary.installments ? html`<li>${p.summary.installments} ${L(lang, "قسط", "installments")} ${p.frequency_label}: <strong>${money(p.summary.installment, lang, p.currency)}</strong></li>` : ""}
      ${p.summary.milestones.map((m) => html`<li>${L(lang, "دفعة", "Milestone")} ${m.pct}% ${L(lang, `بعد ${m.months} شهر`, `after ${m.months} months`)}: ${money(m.amount, lang, p.currency)}</li>`)}
      ${p.summary.at_delivery ? html`<li>${L(lang, "دفعة الاستلام", "Payment at delivery")}: ${money(p.summary.at_delivery, lang, p.currency)}</li>` : ""}
      ${p.discount_pct ? html`<li>${L(lang, "خصم", "Discount")} ${p.discount_pct}%</li>` : ""}
      ${p.summary.maintenance ? html`<li>${L(lang, "الصيانة", "Maintenance")} ${p.summary.maintenance_pct}%: ${money(p.summary.maintenance, lang, p.currency)}</li>` : ""}
      ${p.fees.map((f) => html`<li>${f.label}: ${money(f.amount, lang, f.currency)} · ${L(lang, "الميعاد غير محدد", "Due date unspecified")}</li>`)}
    </ul>
    <p class="row wrap">${Kit.button({ href: `${base}&plan=${p.index}#plans`, label: L(lang, "جدول الأقساط", "Payment schedule"), variant: "quiet" })} ${Kit.button({ href: `${base.replace("?", "/schedule.pdf?")}&plan=${p.index}`, label: "PDF", icon: "book", variant: "quiet", data: { "schedule-pdf": p.index } })}</p>
  </div>`)}
  ${schedule ? scheduleTable(schedule, plan, lang) : ""}
  ${disclaimerText(lang)}
</section>`;
}

function projectSection(u) {
  const lang = u.lang;
  const p = u.project;
  if (!p || (!p.name && !p.links.length)) return "";
  return html`<section class="ui-card" id="project"><h2>${icon("building", 18)} ${p.name || ""}</h2>
  ${p.highlights?.length ? html`<ul data-public-highlights>${p.highlights.map((l) => html`<li>${icon("spark", 14)} ${l}</li>`)}</ul>` : ""}
  ${p.delivery ? html`<p>${icon("key", 15)} ${L(lang, "التسليم", "Delivery")}: <span dir="ltr">${p.delivery}</span></p>` : ""}
  ${p.links.length ? html`<ul>${p.links.map((m) => html`<li><a href="${m.url}" target="_blank" rel="noopener noreferrer">${m.label}</a></li>`)}</ul>` : ""}
</section>`;
}

const Describe = require("../../domain/describe");
const Delivery = require("../../domain/delivery");

function publicSpecs(listing, lang) {
  const floorShort = Describe.floorShortLabel(listing, lang);
  const delivery = Delivery.formatDelivery(listing, lang, { icon: false });
  return [
    Describe.areaLabel(listing, lang) && { icon: "area", text: Describe.areaLabel(listing, lang) },
    Describe.bedsLabel(listing, lang) && { icon: "bed", text: Describe.bedsLabel(listing, lang) },
    Describe.bathsLabel(listing, lang) && { icon: "bath", text: Describe.bathsLabel(listing, lang) },
    floorShort && { icon: "stairs", text: floorShort, label: Describe.floorLabel(listing, lang) },
    delivery && { icon: listing.is_ready ? "key" : "calendar", text: delivery }
  ].filter(Boolean);
}

function publicTags(listing, features, lang) {
  const raw = [Describe.finishingLabel(listing, lang), Describe.furnishingLabel(listing, lang), ...(features || [])].filter(Boolean);
  const seen = new Set();
  return raw.filter((t) => {
    const k = String(t).trim().toLowerCase();
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function unitBody(u, { otherLangUrl, interest = null, plans = {}, listing = null }) {
  const lang = u.lang;
  if (u.status !== "active") {
    return html`<article class="ui-card" data-public-unit="${u.code}">
  ${Kit.pageHeading({ title: L(lang, "الوحدة دي مبقتش متاحة", "This unit is no longer available"), glyph: "home" })}
  <p>${L(lang, "تواصل مع الشركة لوحدات مشابهة.", "Contact the agency for similar units.")}</p>
  ${u.agency.name ? html`<p><strong>${u.agency.name}</strong>${u.agency.phone ? html` · <a href="tel:${u.agency.phone}" dir="ltr">${u.agency.phone}</a>` : ""}</p>` : ""}
</article>`;
  }
  const wa = u.contact?.phone ? `https://wa.me/${u.contact.phone.replace(/\D/g, "")}?text=${encodeURIComponent(`${L(lang, "استفسار عن الوحدة", "About unit")} ${u.code}`)}` : null;
  const specs = listing ? publicSpecs(listing, lang) : [];
  const tags = listing ? publicTags(listing, u.features, lang) : u.features;
  return html`<article class="ui-card" data-public-unit="${u.code}">
  <header class="row">
    ${u.agency.logo_url ? html`<img class="logo" src="${u.agency.logo_url}" alt="">` : ""}
    <strong>${u.agency.name || ""}</strong>
    <a class="muted" href="${otherLangUrl}" hreflang="${lang === "en" ? "ar" : "en"}">${lang === "en" ? "عربي" : "English"}</a>
  </header>
  ${Kit.pageHeading({ title: u.headline })}
  ${u.price ? html`<p class="line"><strong>${icon("money", 18)} ${u.price}</strong></p>` : ""}
  ${carousel(u.images, lang)}
  ${specs.length
    ? html`<ul class="facts">${specs.map((s) => (s.label ? html`<li aria-label="${s.label}">${icon(s.icon, 16)} <span>${s.text}</span></li>` : html`<li>${icon(s.icon, 16)} <span>${s.text}</span></li>`))}</ul>`
    : html`<ul class="facts">${u.facts.map((f) => formatFactItem(f, lang))}</ul>`}
  ${tags.length ? html`<ul class="tags">${tags.map((f) => html`<li>${f}</li>`)}</ul>` : ""}
  ${u.summary ? html`<p>${u.summary}</p>` : ""}
  <p class="muted">${L(lang, "كود الوحدة", "Unit code")}: <span dir="ltr">${u.code}</span></p>
  ${projectSection(u)}
  ${plansSection(u, plans)}
  ${u.contact
    ? html`<section class="ui-card ui-notice info"><h2>${icon("phone", 18)} ${L(lang, "للمعاينة والاستفسار", "For showings and details")}</h2>
    <p>${u.contact.name || ""}</p>
    <div class="row wrap">
      ${u.contact.phone ? Kit.button({ href: `tel:${u.contact.phone}`, label: html`<span dir="ltr">${u.contact.phone}</span>`, icon: "phone" }) : ""}
      ${wa ? Kit.button({ href: wa, label: "WhatsApp", variant: "quiet", icon: "send", attrs: { rel: "noopener" } }) : ""}
    </div></section>`
    : ""}
  ${u.contact && interest ? interestForm(u, interest) : ""}
</article>`;
}

/** What the owner sees: the unit and agency, then one question. */
function ownerBody({ link, listing }, lang, done) {
  const facts = [listing.property_type && require("../../domain/describe").typeLabel(listing, lang), listing.compound].filter(Boolean).join(" · ");
  const other = lang === "en" ? "ar" : "en";
  const final = link.decided_at !== null;
  return html`<main class="stack">
  <p><a href="?lang=${other}">${other === "en" ? "English" : "العربية"}</a></p>
  ${Kit.pageHeading({ title: `${link.agency_name} · ${listing.code}` })}
  ${facts ? html`<p class="muted" dir="auto">${facts}</p>` : ""}
  ${link.show_price && listing.price_display ? html`<p data-owner-price><strong>${listing.price_display}</strong></p>` : ""}
  ${done || final ? Kit.notice({ tone: "ok", data: { "owner-answered": true }, text: L(lang, "شكرًا، وصلنا ردك.", "Thank you, we have your answer.") }) : ""}
  ${final ? "" : Kit.card({ as: "form", attrs: { method: "post", action: `?lang=${lang}` }, body: html`
    ${Kit.select({ name: "answer", label: L(lang, "الوحدة دلوقتي", "Right now the unit is"), required: true, value: link.answer || "available", options: OwnerConfirm.ANSWERS.map((a) => [a, L(lang, ...OwnerConfirm.ANSWER_WORDS[a])]) })}
    ${Kit.textInput({ name: "price", label: L(lang, "السعر الجديد (لو اتغير)", "New price (if it changed)"), type: "number", value: link.new_price || "" })}
    ${Kit.formActions({ primary: Kit.button({ label: L(lang, "ابعت", "Send") }) })}` })}
</main>`;
}

/** "Cash in the first year" on a shortlist card; says so when a part is unknown. */
function firstYearLine(u, lang) {
  const y = u.first_year;
  if (!y) return "";
  const gaps = y.missing.map((k) => FirstYear.MISSING[k][lang === "en" ? 1 : 0]).join(lang === "en" ? ", " : "، ");
  return html`<p data-first-year="${y.total}">${gaps ? L(lang, "المطلوب أول سنة: على الأقل ", "First year: at least ") : L(lang, "المطلوب أول سنة: ", "First year: ")}<strong>${money(y.total, lang, "EGP")}</strong>${y.monthly ? html` · ${L(lang, "يعادل شهريًا ", "monthly equivalent ")}${money(y.monthly, lang, "EGP")}` : ""}${y.largest ? html` · ${L(lang, "أكبر دفعة ", "largest payment ")}${money(y.largest, lang, "EGP")}` : ""}</p>
  ${gaps ? html`<p class="muted ui-small">${L(lang, `مش محسوب: ${gaps}`, `Not included: ${gaps}`)}</p>` : ""}`;
}

/** The client's buttons under one unit of a shortlist. */
function answerForm(u, mine, { action, lang }) {
  const chosen = mine ? `${Compare.ANSWER_WORDS[mine.answer][lang === "en" ? 1 : 0]}${mine.reason ? ` · ${Compare.REASONS[mine.reason][lang === "en" ? 1 : 0]}` : ""}` : "";
  const word = (w) => w[lang === "en" ? 1 : 0];
  return Kit.card({
    as: "form",
    cls: "stack",
    title: html`<span dir="ltr">${u.code}</span> · ${u.headline}`,
    data: { answer: u.code },
    attrs: { method: "post", action },
    body: html`<input type="hidden" name="code" value="${u.code}">
    <p><strong>${u.price || "—"}</strong></p>
    ${firstYearLine(u, lang)}
    ${chosen ? Kit.tag({ text: L(lang, `ردك: ${chosen}`, `Your answer: ${chosen}`), tone: "ok", icon: "check" }) : ""}
    ${Kit.formActions({ primary: Kit.button({ label: L(lang, "عايز أعاين", "Book a showing"), name: "answer", value: "viewing", icon: "check" }), secondary: [Kit.button({ label: L(lang, "عجبتني", "I like it"), name: "answer", value: "like", variant: "quiet" })] })}
    ${Kit.select({ name: "reason", label: L(lang, "لو مش مناسبة، ليه؟", "If not for you, why?"), options: Object.entries(Compare.REASONS).map(([k, w]) => [k, word(w)]) })}
    ${Kit.button({ label: L(lang, "مش مناسبة", "Not for me"), name: "answer", value: "no", variant: "quiet" })}`
  });
}

/** C7: 2 to 5 units side by side, client-safe only (the serializer's fields plus price per m²). */
function compareBody(units, { agency, contact, lang, otherLangUrl, answers = {}, action = "", ids = [] }) {
  const wa = contact?.phone ? `https://wa.me/${contact.phone.replace(/\D/g, "")}?text=${encodeURIComponent(`${L(lang, "استفسار عن الوحدات", "About units")} ${units.map((u) => u.code).join(", ")}`)}` : null;
  const row = (label, cell) => html`<tr><th scope="row">${label}</th>${units.map((u) => html`<td>${u.status === "active" ? cell(u) : html`<span class="muted">${L(lang, "مبقتش متاحة", "No longer available")}</span>`}</td>`)}</tr>`;
  const plan = (u) => u.plans[0];
  return html`<article class="ui-card" data-compare="${units.map((u) => u.code).join(",")}">
  <header class="row">
    ${agency.logo_url ? html`<img class="logo" src="${agency.logo_url}" alt="">` : ""}
    <strong>${agency.name || ""}</strong>
    <a class="muted" href="${otherLangUrl}" hreflang="${lang === "en" ? "ar" : "en"}">${lang === "en" ? "عربي" : "English"}</a>
  </header>
  ${Kit.pageHeading({ title: L(lang, "مقارنة الوحدات", "Unit comparison"), glyph: "compare" })}
  ${units.map((u, i) => (u.status === "active" ? answerForm(u, answers[ids[i]], { action, lang }) : ""))}
  <div class="scroll"><table class="compare">
    <thead><tr><th></th>${units.map((u) => html`<th scope="col" data-compare-unit="${u.code}">${u.images[0] ? html`<img src="${u.images[0]}" alt="" loading="lazy" class="thumb"><br>` : ""}${u.headline}<br><span class="muted" dir="ltr">${u.code}</span></th>`)}</tr></thead>
    <tbody>
      ${row(L(lang, "السعر", "Price"), (u) => html`<strong>${u.price || "—"}</strong>`)}
      ${row(L(lang, "سعر المتر", "Per m²"), (u) => (u.per_m2 ? money(u.per_m2, lang, u.currency) : "—"))}
      ${row(L(lang, "المواصفات", "Details"), (u) => html`<ul class="facts">${u.facts.map((f) => formatFactItem(f, lang))}</ul>`)}
      ${row(L(lang, "المشروع والتسليم", "Project and delivery"), (u) => (u.project ? `${u.project.name || ""}${u.project.delivery ? ` · ${u.project.delivery}` : ""}` : "—"))}
      ${row(L(lang, "أول خطة دفع", "First payment plan"), (u) => (plan(u) ? html`${plan(u).name}<br>${L(lang, "مقدم", "Down")} ${money(plan(u).summary.down_payment, lang, plan(u).currency)}${plan(u).summary.installments ? html`<br>${plan(u).summary.installments} × ${money(plan(u).summary.installment, lang, plan(u).currency)}` : ""}` : "—"))}
      ${row(L(lang, "مميزات", "Features"), (u) => (u.features.length ? u.features.join("، ") : "—"))}
    </tbody>
  </table></div>
  ${contact
    ? html`<section class="ui-card ui-notice info"><h2>${icon("phone", 18)} ${L(lang, "للمعاينة والاستفسار", "For showings and details")}</h2>
    <p>${contact.name || ""}</p>
    <div class="row wrap">
      ${contact.phone ? Kit.button({ href: `tel:${contact.phone}`, label: html`<span dir="ltr">${contact.phone}</span>`, icon: "phone" }) : ""}
      ${wa ? Kit.button({ href: wa, label: "WhatsApp", variant: "quiet", icon: "send", attrs: { rel: "noopener" } }) : ""}
    </div></section>`
    : ""}
</article>`;
}

/** Cairo's today at midnight (UTC date), the first row of a schedule. */
const cairoToday = () => new Date(`${Stages.toCairoLocal(new Date()).slice(0, 10)}T00:00:00Z`);

/** Mounts the public pages on the app (after /app, /webhook and /health). */
function mountPublic(app, { pool, assets }) {
  const notFound = (res) =>
    res
      .status(404)
      .type("html")
      .send(String(layout({
        assets: assets.url,
        title: "اللينك مش شغال",
        scripts: false,
        manifest: false,
        body: Kit.errorPage({
          glyph: "link",
          title: "اللينك ده مش شغال أو انتهت صلاحيته",
          text: html`ممكن تكون الوحدة اتقفلت أو اللينك اتلغى. اطلب من البروكر لينك جديد.<br><span lang="en" dir="ltr">This shared unit link is invalid or has expired. It may have been revoked — ask your broker for a new link.</span>`
        })
      })));

  /** The link behind /:slug/:code?s=, or null (unknown, revoked or expired). Sends the 404/429 itself when it returns null. */
  async function load(req, res) {
    const { slug, code } = req.params;
    res.set({ "X-Robots-Tag": "noindex, nofollow, noarchive", "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" });
    if (!CODE.test(code)) {
      notFound(res);
      return null;
    }
    const gate = await RateLimit.hit(pool, `public:ip:${req.ip}`, RateLimit.LIMITS.publicPageIp);
    if (!gate.allowed) {
      res.status(429).set("Retry-After", String(gate.retryAfterSec)).send("Too many requests");
      return null;
    }
    const token = String(req.query.s || "");
    const resolved = await Share.resolveShareLink(pool, slug, code, token);
    if (!resolved) {
      notFound(res);
      return null;
    }
    const lang = req.query.lang === "en" || req.query.lang === "ar" ? req.query.lang : resolved.link.lang;
    return { resolved, token, lang };
  }

  /** The unit's catalogue project and its client-visible links (C7). */
  async function projectOf(listing) {
    const project = await Catalogue.projectForUnit(pool, listing).catch(Swallow.logged(pool, "publicUnit.project", null));
    return project ? { project, materials: await Catalogue.clientMaterials(pool, listing) } : { project: null, materials: [] };
  }

  async function render(req, res, { resolved, token, lang }, interest = {}, status = null, { team = false } = {}) {
    const { agency, broker } = resolved;
    // Delivery from the phase or project, for the facts and the plans' dates.
    const listing = await Catalogue.withDelivery(pool, resolved.listing);
    const pageUrl = Links.unitPageUrl(agency.slug, listing.code, token);
    const base = `/${agency.slug}/${encodeURIComponent(listing.code)}?s=${encodeURIComponent(token)}`;
    const otherLangUrl = `${base}&lang=${lang === "en" ? "ar" : "en"}`;
    let unit;
    let ogCoverUrl = "";
    if (listing.status === "active") {
      const { rows: own } = await pool.query("SELECT url, role FROM listing_images WHERE listing_id = $1 AND agency_id = $2 AND (role IS NULL OR role NOT IN ('document', 'unrelated')) ORDER BY position LIMIT 15", [listing.id, listing.agency_id]);
      // F23: the unit's layouts and the project's shared photos follow the unit's own.
      const layouts = (await Gallery.layoutsFor(pool, listing)).filter((i) => i.mime.startsWith("image/"));
      const seen = new Set();
      const shared = await Gallery.sharedFor(pool, listing);
      const images = [...own.map((i) => ({ ...i, url: photoUrl(i.url) })), ...layouts, ...shared].filter((i) => !seen.has(i.url) && seen.add(i.url)).slice(0, 15);
      // Match /:slug/:code/og.jpg: skip floorplan (layout) photos when computing the OG cover hash.
      const firstPhoto = own.find((i) => i.role !== "layout");
      ogCoverUrl = firstPhoto ? photoUrl(firstPhoto.url) : (shared[0]?.url || "");
      unit = PublicUnit.toPublicUnit(listing, { agency, broker: broker?.is_active ? broker : null, images, lang, ...(await projectOf(listing)) });
    } else {
      unit = PublicUnit.unavailable(listing, { agency, lang });
    }
    const ogImageUrl = unit.status === "active"
      ? Links.unitOgImageUrl(agency.slug, listing.code, token, lang, OgCard.ogCardKey(unitOgSpec(unit, ogCoverUrl)))
      : null;
    return res
      .status(status || (unit.status === "active" ? 200 : 410))
      .type("html")
      .send(
        String(
          layout({
            assets: assets.url,
            lang,
            title: unit.status === "active" ? unit.og.title : L(lang, "غير متاحة", "Unavailable"),
            robots: "noindex, nofollow",
            scripts: false,
            manifest: false,
            // Only the carousel script: swipe loops round at the ends (the rest of the page needs no script).
            head: unit.status === "active"
              ? html`${ogTags({ title: unit.og.title, description: unit.og.description, imageUrl: ogImageUrl, url: pageUrl, lang, siteName: unit.agency.name || unit.contact?.name || "" })}<script src="${assets.url("carousel.js")}" defer></script>`
              : null,
            body: html`${team ? teamNotice(lang) : ""}${unitBody(unit, { otherLangUrl, interest: { action: `${base}&lang=${lang}#interest`, ...interest }, plans: plansView(unit, listing, `${base}&lang=${lang}`, req.query.plan, lang), listing })}`
          })
        )
      );
  }

  function teamNotice(lang) {
    return Kit.notice({
      tone: "warn",
      data: { "team-view": true },
      text: L(
        lang,
        "إنت داخل على حساب الشركة، فالفتحة دي مش بتتحسب ومفيش تنبيه. التنبيه بيوصل لما العميل يفتحها. عشان تجرب، افتح الرابط في نافذة خاصة (متصفح مخفي) أو من موبايل تاني.",
        "You are signed in to this agency, so this visit is not counted and no alert is sent. You get the alert when a client opens it. To test, open the link in a private (incognito) window or on another phone."
      )
    });
  }

  function plansView(unit, listing, base, planParam, lang) {
    const plan = /^\d{1,2}$/.test(String(planParam ?? "")) ? Number(planParam) : null;
    const schedule = plan !== null && unit.plans[plan] ? ClientPlans.schedule(listing, plan, { lang, start: cairoToday() }) : null;
    return { base, plan: schedule ? plan : null, schedule };
  }

  const skip = (req) => !SLUG.test(req.params.slug) || RESERVED_SLUGS.includes(req.params.slug);

  // "Ask the owner": the owner's page. It names the unit and the agency only, and records nothing until they answer.
  async function ownerLink(req, res, limit) {
    res.set({ "X-Robots-Tag": "noindex, nofollow, noarchive", "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" });
    const gate = await RateLimit.hit(pool, `${limit}:ip:${req.ip}`, RateLimit.LIMITS.publicPageIp);
    if (!gate.allowed) return void res.status(429).set("Retry-After", String(gate.retryAfterSec)).send("Too many requests");
    const resolved = await OwnerConfirm.resolve(pool, req.params.slug, String(req.params.token));
    if (!resolved) return void notFound(res);
    return resolved;
  }

  /** Branded 1200×630 OG card spec for an owner availability confirmation link (respects show_price strictly). */
  function ownerOgSpec({ link, listing }, lang) {
    const type = listing.property_type ? require("../../domain/describe").typeLabel(listing, lang) : L(lang, "الوحدة", "Unit");
    const facts = [type, listing.compound].filter(Boolean).join(" · ");
    const showPrice = Boolean(link.show_price && listing.price_display);
    return {
      lang,
      title: L(lang, `هل الوحدة ${listing.code} لسه متاحة؟`, `Is unit ${listing.code} still available?`),
      price: showPrice ? String(listing.price_display) : "",
      specs: facts,
      badge: listing.code || "",
      brandName: link.agency_name || "",
      logoUrl: link.agency_logo_url ? photoUrl(link.agency_logo_url) : "",
      imageUrl: ""
    };
  }

  app.get("/:slug/owner/:token/og.jpg", securityHeaders, async (req, res, next) => {
    if (skip(req)) return next();
    const resolved = await ownerLink(req, res, "public");
    if (!resolved) return;
    const lang = req.query.lang === "en" ? "en" : "ar";
    return sendOgCard(res, ownerOgSpec(resolved, lang), { onFail: () => notFound(res), label: "Owner OG card" });
  });

  app.get("/:slug/owner/:token", securityHeaders, async (req, res, next) => {
    if (skip(req)) return next();
    const resolved = await ownerLink(req, res, "public");
    if (!resolved) return;
    const lang = req.query.lang === "en" ? "en" : "ar";
    const spec = ownerOgSpec(resolved, lang);
    const ogTitle = [spec.title, spec.brandName].filter(Boolean).join(" · ");
    const head = ogTags({
      title: ogTitle,
      description: [spec.specs, spec.price].filter(Boolean).join(" · "),
      imageUrl: Links.ownerOgImageUrl(resolved.link.agency_slug, String(req.params.token), lang, OgCard.ogCardKey(spec)),
      url: Links.ownerConfirmUrl(resolved.link.agency_slug, String(req.params.token)),
      lang,
      siteName: spec.brandName
    });
    res.type("html").send(String(layout({ assets: assets.url, lang, title: resolved.listing.code, robots: "noindex, nofollow", scripts: false, manifest: false, head, body: ownerBody(resolved, lang, req.query.done === "1") })));
  });

  app.post("/:slug/owner/:token", securityHeaders, sameOrigin(), express.urlencoded({ extended: false, limit: "2kb", parameterLimit: 5 }), async (req, res, next) => {
    if (skip(req)) return next();
    const resolved = await ownerLink(req, res, "answer");
    if (!resolved) return;
    const out = await OwnerConfirm.answer(pool, resolved, String(req.body?.answer || ""), req.body?.price);
    const lang = req.query.lang === "en" ? "en" : "ar";
    return res.redirect(303, `/${resolved.link.agency_slug}/owner/${encodeURIComponent(req.params.token)}?lang=${lang}${out.ok ? "&done=1" : ""}`);
  });

  // C7: a comparison of 2 or 3 units the broker sent.
  // The client's answer on one unit of a shortlist. Bots and the agency's own signed-in people are never recorded.
  app.post("/:slug/compare/:token", securityHeaders, sameOrigin(), express.urlencoded({ extended: false, limit: "2kb", parameterLimit: 5 }), Session.loadSession(pool), async (req, res, next) => {
    if (skip(req)) return next();
    const byIp = await RateLimit.hit(pool, `answer:ip:${req.ip}`, RateLimit.LIMITS.publicPageIp);
    if (!byIp.allowed) return res.status(429).set("Retry-After", String(byIp.retryAfterSec)).send("Too many requests");
    const resolved = await Compare.resolveCompareLink(pool, req.params.slug, String(req.params.token));
    if (!resolved) return notFound(res);
    const own = req.session?.agency?.id === resolved.link.agency_id;
    if (!own && !Share.isBot(req.get("user-agent"))) await Compare.saveAnswer(pool, resolved, String(req.body?.code || ""), String(req.body?.answer || ""), String(req.body?.reason || ""));
    const lang = req.query.lang === "en" ? "en" : req.query.lang === "ar" ? "ar" : resolved.link.lang;
    return res.redirect(303, `/${resolved.agency.slug}/compare/${encodeURIComponent(req.params.token)}?lang=${lang}`);
  });

  // Branded 1200×630 OG preview card for a comparison shortlist.
  app.get("/:slug/compare/:token/og.jpg", securityHeaders, async (req, res, next) => {
    if (skip(req)) return next();
    const gate = await RateLimit.hit(pool, `public:ip:${req.ip}`, RateLimit.LIMITS.publicPageIp);
    if (!gate.allowed) return res.status(429).set("Retry-After", String(gate.retryAfterSec)).send("Too many requests");
    const resolved = await Compare.resolveCompareLink(pool, req.params.slug, String(req.params.token));
    if (!resolved) return notFound(res);
    const lang = req.query.lang === "en" || req.query.lang === "ar" ? req.query.lang : resolved.link.lang;
    const broker = resolved.broker?.is_active ? resolved.broker : null;
    const units = [];
    for (let listing of resolved.listings) {
      listing = await Catalogue.withDelivery(pool, listing);
      if (listing.status !== "active") continue;
      const { rows: images } = await pool.query("SELECT url FROM listing_images WHERE listing_id = $1 AND agency_id = $2 AND (role IS NULL OR role NOT IN ('document', 'unrelated', 'layout')) ORDER BY position LIMIT 1", [listing.id, listing.agency_id]);
      units.push(PublicUnit.toPublicUnit(listing, { agency: resolved.agency, broker, images: images.map((i) => ({ ...i, url: photoUrl(i.url) })), lang }));
    }
    const spec = compareOgSpec(units, { agency: resolved.agency, contact: PublicUnit.contactOf(broker, resolved.agency), lang });
    return sendOgCard(res, spec, { onFail: () => notFound(res), label: "Compare OG card" });
  });

  app.get("/:slug/compare/:token", securityHeaders, Session.loadSession(pool), async (req, res, next) => {
    if (skip(req)) return next();
    res.set({ "X-Robots-Tag": "noindex, nofollow, noarchive", "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" });
    const gate = await RateLimit.hit(pool, `public:ip:${req.ip}`, RateLimit.LIMITS.publicPageIp);
    if (!gate.allowed) return res.status(429).set("Retry-After", String(gate.retryAfterSec)).send("Too many requests");
    const resolved = await Compare.resolveCompareLink(pool, req.params.slug, String(req.params.token));
    if (!resolved) return notFound(res);
    const lang = req.query.lang === "en" || req.query.lang === "ar" ? req.query.lang : resolved.link.lang;
    await Compare.recordOpen(pool, resolved, { userAgent: req.get("user-agent"), viewerAgencyId: req.session?.agency?.id || null }).catch((e) => console.warn("Compare open record failed:", e.message));
    const broker = resolved.broker?.is_active ? resolved.broker : null;
    const units = [];
    for (let listing of resolved.listings) {
      listing = await Catalogue.withDelivery(pool, listing);
      if (listing.status !== "active") {
        units.push({ ...PublicUnit.unavailable(listing, { agency: resolved.agency, lang }), per_m2: null });
        continue;
      }
      const { rows: images } = await pool.query("SELECT url FROM listing_images WHERE listing_id = $1 AND agency_id = $2 AND (role IS NULL OR role NOT IN ('document', 'unrelated', 'layout')) ORDER BY position LIMIT 1", [listing.id, listing.agency_id]);
      const u = PublicUnit.toPublicUnit(listing, { agency: resolved.agency, broker, images: images.map((i) => ({ ...i, url: photoUrl(i.url) })), lang, ...(await projectOf(listing)) });
      const perM2 = listing.listing_type !== "rent" && Number(listing.area_value) > 0 && Number(listing.price_value) > 0 ? Math.round(Number(listing.price_value) / Number(listing.area_value)) : null;
      const currency = ["USD", "EUR"].includes(listing.details?.currency) ? listing.details.currency : "EGP";
      units.push({ ...u, per_m2: perM2, currency, first_year: FirstYear.firstYear(listing, { now: cairoToday() }) });
    }
    const contact = PublicUnit.contactOf(broker, resolved.agency);
    const self = `/${resolved.agency.slug}/compare/${encodeURIComponent(req.params.token)}`;
    const compareSpec = compareOgSpec(units, { agency: resolved.agency, contact, lang });
    const compareTitle = [compareSpec.title, compareSpec.brandName].filter(Boolean).join(" · ");
    const compareUrl = Links.compareUrl(resolved.agency.slug, String(req.params.token));
    const compareOgImg = Links.compareOgImageUrl(resolved.agency.slug, String(req.params.token), lang, OgCard.ogCardKey(compareSpec));
    return res.type("html").send(
      String(
        layout({
          assets: assets.url,
          lang,
          title: L(lang, "مقارنة الوحدات", "Unit comparison"),
          robots: "noindex, nofollow",
          scripts: false,
          manifest: false,
          head: units.some((u) => u.status === "active")
            ? ogTags({ title: compareTitle, description: compareSpec.specs, imageUrl: compareOgImg, url: compareUrl, lang, siteName: compareSpec.brandName })
            : null,
          body: compareBody(units, { agency: resolved.agency, contact, lang, otherLangUrl: `${self}?lang=${lang === "en" ? "ar" : "en"}`, answers: await Compare.answersOf(pool, resolved.link.token_hash), action: `${self}?lang=${lang}`, ids: resolved.listings.map((l) => l.id) })
        })
      )
    );
  });

  // Branded 1200×630 OG preview card for a public unit link (shared across all tokens for the same unit).
  app.get("/:slug/:code/og.jpg", securityHeaders, async (req, res, next) => {
    if (skip(req)) return next();
    const ctx = await load(req, res);
    if (!ctx) return undefined;
    const { agency, broker } = ctx.resolved;
    if (ctx.resolved.listing.status !== "active") return notFound(res);
    const listing = await Catalogue.withDelivery(pool, ctx.resolved.listing);
    const { rows: own } = await pool.query("SELECT url FROM listing_images WHERE listing_id = $1 AND agency_id = $2 AND (role IS NULL OR role NOT IN ('document', 'unrelated', 'layout')) ORDER BY position LIMIT 1", [listing.id, listing.agency_id]);
    const first = own[0]?.url ? [{ url: photoUrl(own[0].url) }] : (await Gallery.sharedFor(pool, listing, { limit: 1 }));
    const unit = PublicUnit.toPublicUnit(listing, { agency, broker: broker?.is_active ? broker : null, images: first, lang: ctx.lang, ...(await projectOf(listing)) });
    const spec = unitOgSpec(unit);
    return sendOgCard(res, spec, { onFail: () => notFound(res), label: "Unit OG card" });
  });

  // C7: one plan's schedule as a PDF (agency name and logo, the broker to call; nothing internal).
  app.get("/:slug/:code/schedule.pdf", securityHeaders, async (req, res, next) => {
    if (skip(req)) return next();
    const ctx = await load(req, res);
    if (!ctx) return undefined;
    const { agency, broker } = ctx.resolved;
    if (ctx.resolved.listing.status !== "active") return notFound(res);
    const listing = await Catalogue.withDelivery(pool, ctx.resolved.listing);
    const byIp = await RateLimit.hit(pool, `pdf:ip:${req.ip}`, PDF_IP);
    if (!byIp.allowed) return res.status(429).set("Retry-After", String(byIp.retryAfterSec)).send("Too many requests");
    const plan = /^\d{1,2}$/.test(String(req.query.plan ?? "")) ? Number(req.query.plan) : 0;
    const schedule = ClientPlans.schedule(listing, plan, { lang: ctx.lang, start: cairoToday() });
    if (!schedule) return notFound(res);
    const unit = PublicUnit.toPublicUnit(listing, { agency, broker: broker?.is_active ? broker : null, lang: ctx.lang });
    const sender = broker?.is_active ? broker : null;
    // A role that shows no photo (domain/avatars) gets none here either.
    const hideAvatar = Boolean(sender && hidesAvatar(sender.role));
    const first = (await pool.query("SELECT url FROM listing_images WHERE listing_id = $1 AND agency_id = $2 AND (role IS NULL OR role NOT IN ('document', 'unrelated', 'layout')) ORDER BY position LIMIT 1", [listing.id, listing.agency_id])).rows[0]?.url
      || (await Gallery.sharedFor(pool, listing, { limit: 1 }))[0]?.url;
    const [logo, cover, face] = await Promise.all([
      pictureData(unit.agency.logo_url, (i) => i.resize(240, 240, { fit: "inside" })),
      pictureData(first, (i) => i.resize(SchedulePdf.COVER.width, SchedulePdf.COVER.height, { fit: "cover", position: "attention" }), "jpeg"),
      pictureData(hideAvatar ? null : sender?.avatar_path, (i) => i.resize(184, 184, { fit: "cover" }))
    ]);
    let pdf;
    try {
      pdf = await SchedulePdf.renderSchedulePdf({
        lang: ctx.lang,
        agency: { name: unit.agency.name, logo },
        photo: cover,
        facts: coverFacts({ specs: unit.facts }),
        unit: { code: unit.code, headline: unit.headline },
        schedule,
        contact: { ...unit.contact, photo: face, hideAvatar },
        today: Stages.toCairoLocal(new Date()).slice(0, 10)
      });
    } catch (err) {
      if (err?.code === "QUEUE_FULL") return res.set("Retry-After", "5").status(503).type("text/plain").send(ctx.lang === "en" ? "Server is busy, try again in a few seconds." : "السيرفر مشغول لحظة، جرّب تاني بعد ثواني.");
      if (err?.code === "PDF_TOO_LARGE") return res.status(422).type("text/plain").send(ctx.lang === "en" ? "This schedule is too long to export as a PDF." : "الجدول ده طويل أوي على ملف PDF.");
      throw err;
    }
    return res
      .set({ "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${listing.code.replace(/[^A-Za-z0-9_-]/g, "")}-schedule.pdf"` })
      .send(pdf);
  });

  app.get("/:slug/:code", securityHeaders, Session.loadSession(pool), async (req, res, next) => {
    if (skip(req)) return next();
    const ctx = await load(req, res);
    if (!ctx) return undefined;
    const sent = req.query.sent === "1";
    let open = null;
    if (!sent) {
      open = await Share.recordOpen(pool, ctx.resolved, { userAgent: req.get("user-agent"), viewerAgencyId: req.session?.agency?.id || null, ip: req.ip }).catch((e) =>
        console.warn("Share open record failed:", e.message)
      );
    }
    // The agency's own signed-in brokers are not counted; say so, or a broker testing the link sees nothing happen.
    return render(req, res, ctx, { sent }, null, { team: open?.skipped === "team" });
  });

  app.post("/:slug/:code", securityHeaders, sameOrigin(), express.urlencoded({ extended: false, limit: "8kb", parameterLimit: 20 }), async (req, res, next) => {
    if (skip(req)) return next();
    const ctx = await load(req, res);
    if (!ctx) return undefined;
    const { resolved, token, lang } = ctx;
    const { listing, agency } = resolved;
    const body = req.body || {};
    const values = { name: String(body.name || "").trim().slice(0, 60), phone: String(body.phone || "").trim().slice(0, 20), message: String(body.message || "").trim().slice(0, 500) };
    const done = () => res.redirect(303, `/${agency.slug}/${encodeURIComponent(listing.code)}?s=${encodeURIComponent(token)}&lang=${lang}&sent=1#interest`);
    // The sharing broker left: the request goes to an active manager instead of being lost.
    const broker = resolved.broker?.is_active
      ? resolved.broker
      : await Leads.firstActiveManager(pool, listing.agency_id);
    if (listing.status !== "active") return render(req, res, ctx, {}, 410);
    if (!broker) return render(req, res, ctx, { error: "no_contact", values }, 503);
    // A bot filled the hidden field: look successful, keep nothing.
    if (body.website) return done();
    if (!values.name) return render(req, res, ctx, { error: "name", values }, 400);
    const byIp = await RateLimit.hit(pool, `interest:ip:${req.ip}`, INTEREST_IP);
    const byLink = byIp.allowed ? await RateLimit.hit(pool, `interest:link:${resolved.link.token_hash}`, INTEREST_LINK) : byIp;
    if (!byLink.allowed) return render(req, res, ctx, { error: "rate", values }, 429);

    const r = await Leads.captureLead(pool, broker, {
      phones: values.phone,
      name: values.name,
      lang,
      source: "Unit link",
      lawfulBasis: "consent",
      // F19: no tick box; the notice under the Send button says sending is agreeing to be contacted.
      consentNote: `Interest form on the unit page ${listing.code} (sent under the contact notice)`,
      notes: [`${L(lang, "سأل عن", "Asked about")} ${listing.code}`, values.message].filter(Boolean).join("\n"),
      // They contacted us themselves, with consent: an earlier erasure doesn't block a fresh request.
      allowErased: true
    });
    if (r.outcome === "invalid") return render(req, res, ctx, { error: "phone", values }, 400);
    const lead = r.lead || r.colleagueLead;
    if (lead) {
      const ref = Card.refLabel(lead.ref);
      // A colleague's lead: the client's request goes on that lead and its own broker is told (not the sharing broker).
      const target = r.outcome === "colleague" && lead.assigned_broker_id && lead.assigned_broker_id !== broker.id ? (await Leads.activeBrokerById(pool, lead.agency_id, lead.assigned_broker_id)) || broker : broker;
      if (r.outcome === "colleague" || r.outcome === "merged")
        await Leads.addSystemNote(pool, lead, { text: `Client asked about ${listing.code}${values.message ? `: ${values.message}` : ""}`, code: listing.code }).catch((e) => console.warn("Interest note failed:", e.message));
      const en = target.preferred_lang === "en";
      await Notifications.notifyBroker(pool, target, {
        kind: "hot_client",
        // Cairo day: a second request on the same day for the same unit is one alert, the next day is new.
        dedupeKey: `interest:${lead.id}:${listing.id}:${new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(new Date())}`,
        title: en ? `🙋 ${Card.displayName(lead, "en")} (${ref}) asked about ${listing.code}` : `🙋 ${Card.displayName(lead, "ar")} (${ref}) سأل عن ${listing.code}`,
        body: [`📞 ${lead.phone_e164 || ""}`, values.message].filter(Boolean).join("\n"),
        url: `/app/leads/${ref}`,
        leadId: lead.id,
        listingId: listing.id
      }).catch((e) => console.warn("Interest alert failed:", e.message));
    }
    return done();
  });
}

module.exports = { formatFactItem, interestForm, ogTags, sendOgCard, INTEREST_IP, INTEREST_LINK, PDF_IP, mountPublic };
