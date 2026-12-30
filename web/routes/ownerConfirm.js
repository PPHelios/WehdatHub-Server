// web/routes/ownerConfirm.js — "Ask the owner" from a unit, and "Units to confirm" (/app/units/confirm).
// The owner's own page is in web/routes/publicUnit.js; the rules are services/ownerConfirm.js.
"use strict";

const Kit = require("../views/kit");
const OwnerConfirm = require("../../services/ownerConfirm");
const UnitFixes = require("../../services/unitFixes");
const { seg } = require("../views/tabs");
const Store = require("../../lib/listingStore");
const Authz = require("../../lib/authz");
const { html } = require("../html");
const { L } = require("../../lib/copy");

const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const unitUrl = (code) => `/app/units/${encodeURIComponent(code)}`;

const TABS = { confirm: ["تأكيد المالك", "Owner confirmation"], photos: ["من غير صور", "No photos"], details: ["سعر أو مساحة أو مكان", "Price, area or place"] };
const LACKS = { price: ["السعر", "price"], area: ["المساحة", "area"], location: ["المكان", "location"] };
const FIX_LINK = { photos: ["ضيف صور", "Add photos"], details: ["كمّل البيانات", "Add details"] };
const listUrl = (tab, brokerId) => `/app/units/confirm?tab=${tab}${brokerId ? `&broker=${encodeURIComponent(brokerId)}` : ""}`;
/** The part of the edit form that fixes a unit: its photos, its size and price, or its place. */
const fixUrl = (row, tab) => `${unitUrl(row.code)}/edit#${tab === "photos" ? "uf-photos" : row.missing[0] === "location" ? "uf-1" : "uf-2"}`;

function register(web, { pool, page }) {
  const unitOf = async (req) => {
    const listing = await Store.findByCode(pool, req.session.broker.agency_id, req.params.code);
    return listing && Authz.canView(req.session.broker, listing) && (await OwnerConfirm.mayAsk(pool, req.session.broker, listing)) ? listing : null;
  };
  const phoneForm = (req, code, back) => html`<form method="post" action="${unitUrl(code)}/phone-confirm" class="inline"><input type="hidden" name="_csrf" value="${req.session.csrf}"><input type="hidden" name="back" value="${back}">${Kit.button({ label: L(langOf(req), "اتأكدت بالتليفون", "Confirmed by phone"), variant: "quiet", size: "sm", icon: "phone" })}</form>`;
  const askPage = (req, res, listing, body) =>
    page(req, res, { title: listing.code, nav: "units", help: "owner-confirm", body: html`${Kit.pageHeading({ title: L(langOf(req), `اسأل مالك ${listing.code}`, `Ask the owner of ${listing.code}`), back: { href: unitUrl(listing.code), label: listing.code } })}${body}` });

  web.get("/units/confirm", async (req, res) => {
    const lang = langOf(req);
    const tab = TABS[req.query.tab] ? req.query.tab : "confirm";
    const brokerId = UnitFixes.pickBroker(req.session.broker, req.query.broker);
    const [lists, fixes] = await Promise.all([OwnerConfirm.listFor(pool, req.session.broker, { brokerId }), UnitFixes.listFor(pool, req.session.broker, { brokerId })]);
    const line = (r) => html`<a href="${unitUrl(r.code)}" dir="ltr">${r.code}</a> ${[r.property_type && require("../../domain/describe").typeLabel(r, lang), r.compound].filter(Boolean).join(" · ")}`;
    const section = (title, rows, note) =>
      rows.length
        ? Kit.card({ title: `${title} (${rows.length})`, body: html`<div class="stack">${rows.map((r) => html`<div class="row between" data-confirm-unit="${r.code}"><span>${line(r)}${note(r) ? html` ${Kit.tag({ text: note(r), tone: "info" })}` : ""}</span> ${phoneForm(req, r.code, "list")}</div>`)}</div>` })
        : "";
    const confirmTab = () => html`${section(L(lang, "المالك رد", "The owner answered"), lists.answered, (r) => L(lang, ...OwnerConfirm.ANSWER_WORDS[r.answer]))}
${section(L(lang, "مستنيين رد المالك", "Waiting for the owner"), lists.waiting, () => "")}
${section(L(lang, "محتاجة تأكيد", "Due"), lists.due, () => "")}`;
    const fixTab = ({ total, rows }) => Kit.card({ body: html`<div class="stack">${rows.map((r) => html`<div class="row between" data-fix-unit="${r.code}"><span>${line(r)}${(r.missing || []).map((k) => html` ${Kit.tag({ text: L(lang, `ناقص ${LACKS[k][0]}`, `No ${LACKS[k][1]}`), tone: "warn" })}`)}${r.broker ? html` <span class="muted">${r.broker}</span>` : ""}</span> ${Kit.button({ href: fixUrl(r, tab), label: L(lang, ...FIX_LINK[tab]), variant: "quiet", size: "sm", icon: tab === "photos" ? "photos" : "edit" })}</div>`)}</div>
${total > rows.length ? html`<p class="muted">${L(lang, `أول ${rows.length} من ${total}. كل ما تكمّل وحدة هتظهر اللي بعدها.`, `The first ${rows.length} of ${total}. As you fix units, the next ones appear.`)}</p>` : ""}` });
    const counts = { confirm: fixes.confirm, photos: fixes.photos.total, details: fixes.details.total };
    const NONE = { confirm: ["مفيش وحدات محتاجة تأكيد", "Nothing to confirm"], photos: ["كل الوحدات ليها صور", "Every unit has photos"], details: ["كل الوحدات بياناتها كاملة", "Every unit has its details"] };
    const people = fixes.brokers.filter((b) => b[tab] > 0 || b.id === brokerId);
    return page(req, res, {
      title: L(lang, "بيانات ناقصة", "Missing details"),
      nav: "units",
      help: "owner-confirm",
      body: html`${Kit.pageHeading({ title: L(lang, "بيانات ناقصة", "Missing details"), back: { href: "/app/units", label: L(lang, "الوحدات", "Units") } })}
${seg(L(lang, "اللي محتاج يتظبط", "What to fix"), Object.keys(TABS).map((k) => [listUrl(k, brokerId), `${L(lang, ...TABS[k])} (${counts[k]})`]), listUrl(tab, brokerId))}
${people.length ? html`<p class="row wrap" data-fix-brokers>${Kit.chip({ text: L(lang, "الكل", "All"), href: listUrl(tab), current: !brokerId, cls: brokerId ? "" : "on" })}${people.map((b) => Kit.chip({ text: b.name, count: b[tab], href: listUrl(tab, b.id), current: b.id === brokerId, cls: b.id === brokerId ? "on" : "" }))}</p>` : ""}
${counts[tab] ? (tab === "confirm" ? confirmTab() : fixTab(fixes[tab])) : Kit.emptyState({ lang, retry: false, title: L(lang, ...NONE[tab]) })}`
    });
  });

  web.get("/units/:code/ask-owner", async (req, res, next) => {
    const lang = langOf(req);
    const listing = await unitOf(req);
    if (!listing || listing.status !== "active") return next();
    return askPage(req, res, listing, html`<p>${phoneForm(req, listing.code, "unit")}</p>${Kit.card({ as: "form", attrs: { method: "post", action: `${unitUrl(listing.code)}/ask-owner` }, body: html`
      <p>${L(lang, `لينك خاص للمالك لمدة ${OwnerConfirm.LINK_DAYS} يوم. أي لينك قديم هيقف.`, `A private link for the owner, for ${OwnerConfirm.LINK_DAYS} days. An older link stops working.`)}</p>
      ${Kit.checkbox({ name: "show_price", value: "1", label: L(lang, "ورّي المالك السعر المسجل (ممكن يكون فيه عمولتك)", "Show the owner the recorded price (it may include your margin)") })}
      ${Kit.formActions({ primary: Kit.button({ label: L(lang, "اعمل اللينك", "Make the link"), icon: "link" }) })}` })}`);
  });

  web.post("/units/:code/ask-owner", async (req, res, next) => {
    const lang = langOf(req);
    const listing = await unitOf(req);
    if (!listing) return next();
    const out = await OwnerConfirm.create(pool, req.session.broker, listing, { showPrice: req.body.show_price === "1" });
    if (!out.ok) return next();
    return askPage(req, res, listing, Kit.card({ body: html`
      <p dir="ltr" data-owner-link>${out.url}</p>
      ${Kit.formActions({ primary: Kit.button({ href: out.whatsapp, label: L(lang, "ابعت على واتساب", "Send on WhatsApp"), icon: "send", attrs: { target: "_blank", rel: "noopener noreferrer" } }) })}` }));
  });

  web.post("/units/:code/phone-confirm", async (req, res, next) => {
    const listing = await unitOf(req);
    if (!listing || !(await OwnerConfirm.confirmByPhone(pool, req.session.broker, listing)).ok) return next();
    return res.redirect(303, req.body.back === "list" ? "/app/units/confirm" : `${unitUrl(listing.code)}?saved=1`);
  });

  web.post("/units/:code/owner-answer/:id", async (req, res, next) => {
    const listing = await unitOf(req);
    if (!listing) return next();
    const out = await OwnerConfirm.decide(pool, req.session.broker, listing, req.params.id, req.body.approve === "1");
    return res.redirect(303, `${unitUrl(listing.code)}?owner_answer=${out.ok ? "done" : out.error === "stale" ? "stale" : "gone"}`);
  });
}

module.exports = { register };
