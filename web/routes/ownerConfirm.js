// web/routes/ownerConfirm.js — "Ask the owner" from a unit, and "Units to confirm" (/app/units/confirm).
// The owner's own page is in web/routes/publicUnit.js; the rules are services/ownerConfirm.js.
"use strict";

const Kit = require("../views/kit");
const OwnerConfirm = require("../../services/ownerConfirm");
const Store = require("../../lib/listingStore");
const Authz = require("../../lib/authz");
const { html } = require("../html");
const { L } = require("../../lib/copy");

const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const unitUrl = (code) => `/app/units/${encodeURIComponent(code)}`;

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
    const lists = await OwnerConfirm.listFor(pool, req.session.broker);
    const section = (title, rows, note) =>
      rows.length
        ? Kit.card({ title: `${title} (${rows.length})`, body: html`${rows.map((r) => html`<p data-confirm-unit="${r.code}"><a href="${unitUrl(r.code)}" dir="ltr">${r.code}</a> ${[r.property_type && require("../../domain/describe").typeLabel(r, lang), r.compound].filter(Boolean).join(" · ")}${note(r) ? html` ${Kit.tag({ text: note(r), tone: "info" })}` : ""} ${phoneForm(req, r.code, "list")}</p>`)}` })
        : "";
    const empty = !lists.answered.length && !lists.waiting.length && !lists.due.length;
    return page(req, res, {
      title: L(lang, "وحدات محتاجة تأكيد", "Units to confirm"),
      nav: "units",
      help: "owner-confirm",
      body: html`${Kit.pageHeading({ title: L(lang, "وحدات محتاجة تأكيد", "Units to confirm"), back: { href: "/app/units", label: L(lang, "الوحدات", "Units") } })}
${section(L(lang, "المالك رد", "The owner answered"), lists.answered, (r) => L(lang, ...OwnerConfirm.ANSWER_WORDS[r.answer]))}
${section(L(lang, "مستنيين رد المالك", "Waiting for the owner"), lists.waiting, () => "")}
${section(L(lang, "محتاجة تأكيد", "Due"), lists.due, () => "")}
${empty ? Kit.emptyState({ title: L(lang, "مفيش وحدات محتاجة تأكيد", "Nothing to confirm") }) : ""}`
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
