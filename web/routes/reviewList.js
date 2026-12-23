// web/routes/reviewList.js — "To review": what the broker shared into the app and has not saved yet (services/reviewList.js, the
// same list as the app). Each item opens as a unit or a lead; photos and text can be moved apart or items merged; removing can be undone.
"use strict";

const Kit = require("../views/kit");
const ReviewList = require("../../services/reviewList");
const WaIntake = require("../../services/waIntake");
const Uploads = require("../../lib/unitUploads");
const ErrorText = require("../../lib/errorText");
const RateLimit = require("../../lib/rateLimit");
const Rights = require("../../services/unitRights");
const { isDataEntry } = require("../../lib/authz");
const { html } = require("../html");
const { L } = require("../../lib/copy");

const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const when = (d, lang) => new Date(d).toLocaleString(lang === "en" ? "en-GB" : "ar-EG", { timeZone: "Africa/Cairo", dateStyle: "short", timeStyle: "short" });
const nameOf = (item, n, lang) => (item.text ? `${n}. ${item.text.replace(/\s+/g, " ").slice(0, 40)}` : L(lang, `${n}. ${item.photos.length} صور`, `${n}. ${item.photos.length} photos`));

/** Pick photos and/or the message, then where they go: a new item or another one. "Merge" sends the whole item. */
function moveBox(item, items, { lang, csrf }) {
  const others = items.map((it, i) => [it.id, nameOf(it, i + 1, lang)]).filter(([id]) => id !== item.id);
  const splits = item.photos.length + (item.text ? 1 : 0) > 1;
  if (!splits && !others.length) return "";
  return html`<details><summary>${L(lang, "افصل أو ادمج", "Split or merge")}</summary>
  <form method="post" action="/app/review/${item.id}/move" class="stack" data-review-move>
    <input type="hidden" name="_csrf" value="${csrf}">
    ${item.photos.length ? html`<div class="row thumbs big">${item.photos.map((p, i) => html`<label class="thumb"><img src="${p.thumb || p.url}" alt="${L(lang, `صورة ${i + 1}`, `Photo ${i + 1}`)}" loading="lazy"><input type="checkbox" name="photo_keys" value="${p.key}"></label>`)}</div>` : ""}
    ${item.text ? Kit.checkbox({ name: "text", label: L(lang, "الرسالة كمان", "The message too") }) : ""}
    ${Kit.select({ name: "to", label: L(lang, "انقلهم لـ", "Move them to"), options: [...(splits ? [["", L(lang, "عنصر جديد", "A new item")]] : []), ...others] })}
    <div class="row wrap">${Kit.button({ label: L(lang, "انقل المختار", "Move selected"), variant: "quiet", size: "sm" })}
    ${others.length ? Kit.button({ label: L(lang, "ادمج الكل", "Merge everything"), variant: "quiet", size: "sm", name: "all", value: "1" }) : ""}</div>
  </form></details>`;
}

function itemCard(item, items, ctx) {
  const { lang, csrf, canUnit, canLead } = ctx;
  return html`<li class="ui-card stack" data-review-item="${item.id}">
  <p class="ui-muted">${when(item.createdAt, lang)}</p>
  ${item.text ? html`<p dir="auto" class="pre">${item.text}</p>` : ""}
  ${item.photos.length ? html`<div class="row thumbs">${item.photos.map((p, i) => html`<a href="${p.url}" target="_blank" rel="noopener"><img src="${p.thumb || p.url}" alt="${L(lang, `صورة ${i + 1}`, `Photo ${i + 1}`)}" loading="lazy"></a>`)}</div>` : ""}
  <div class="row wrap">
    ${canUnit ? Kit.button({ href: `/app/units/new?review=${item.id}`, label: L(lang, "ضيفها وحدة", "Add as unit"), icon: "units" }) : ""}
    ${canLead && item.text ? Kit.button({ href: `/app/leads/new?review=${item.id}`, label: L(lang, "ضيفها ليد", "Add as lead"), icon: "leads", variant: canUnit ? "quiet" : "main" }) : ""}
    <form method="post" action="/app/review/${item.id}/remove" class="inline"><input type="hidden" name="_csrf" value="${csrf}">${Kit.button({ label: L(lang, "شيلها", "Remove"), variant: "quiet", danger: true })}</form>
  </div>
  ${moveBox(item, items, ctx)}
</li>`;
}

function register(web, { pool, page }) {
  const gate = async (req, res) => {
    const hit = await RateLimit.hit(pool, `crm_write:broker:${req.session.broker.id}`, RateLimit.LIMITS.crmWriteBroker);
    if (hit.allowed) return true;
    res.redirect(303, "/app/review?error=rate_limited");
    return false;
  };
  const back = (res, out, done) => res.redirect(303, `/app/review?${out.error ? `error=${encodeURIComponent(out.error)}` : done}`);

  web.get("/review", async (req, res) => {
    const lang = langOf(req);
    const { broker, csrf } = req.session;
    const [items, canUnit] = await Promise.all([ReviewList.list(pool, broker), Rights.mayWrite(pool, broker)]);
    const removed = ReviewList.isId(req.query.removed) ? String(req.query.removed) : null;
    const title = L(lang, "مستني المراجعة", "To review");
    const forwardTo = WaIntake.numberFor(broker);
    const undo = removed ? html`<form method="post" action="/app/review/${removed}/restore" class="inline"><input type="hidden" name="_csrf" value="${csrf}">${Kit.button({ label: L(lang, "رجّعها", "Undo"), variant: "quiet", size: "sm" })}</form>` : "";
    return page(req, res, {
      title,
      nav: "review",
      body: html`<div class="ui-form-col">${Kit.pageHeading({ title, description: L(lang, "اللي شاركته من واتساب ولسه ما اتحفظش. محدش شايفه غيرك، وبيتمسح لوحده بعد 30 يوم.", "What you shared from WhatsApp and have not saved yet. Only you see it, and it is deleted after 30 days.") })}
${forwardTo ? Kit.notice({ tone: "info", text: L(lang, `ابعت (Forward) رسايل وصور من واتساب للرقم \u2066${forwardTo}\u2069 وهتظهر هنا بعد ثواني.`, `Forward messages and photos on WhatsApp to ${forwardTo} and they appear here in a few seconds.`) }) : ""}
${req.query.error ? Kit.notice({ tone: "bad", text: ErrorText.ofOrGeneric(String(req.query.error), lang) }) : ""}
${removed ? Kit.notice({ tone: "ok", text: L(lang, "اتشالت.", "Removed."), action: undo }) : ""}
${items.length
  ? html`<ul class="portal-list">${items.map((i) => itemCard(i, items, { lang, csrf, canUnit, canLead: !isDataEntry(broker) }))}</ul>`
  : Kit.emptyState({ lang, icon: "inbox", title: L(lang, "مفيش حاجة مستنية", "Nothing waiting"), text: L(lang, "من تطبيق WehdatHub على موبايلك: شارك رسالة أو صور من واتساب واختار «احفظها للمراجعة»، وهتظهر هنا.", "With the WehdatHub app on your phone, share a message or photos from WhatsApp and choose “Save for later”. They appear here.") })}
</div>`
    });
  });

  web.post("/review/:id/move", async (req, res) => {
    if (!(await gate(req, res))) return undefined;
    const b = req.body || {};
    return back(res, await ReviewList.move(pool, req.session.broker, req.params.id, { keys: Uploads.keysOf(b), text: b.text === "1", all: b.all === "1", to: b.to || null }), "moved=1");
  });
  web.post("/review/:id/remove", async (req, res) => {
    if (!(await gate(req, res))) return undefined;
    return back(res, await ReviewList.remove(pool, req.session.broker, req.params.id), `removed=${encodeURIComponent(req.params.id)}`);
  });
  web.post("/review/:id/restore", async (req, res) => {
    if (!(await gate(req, res))) return undefined;
    return back(res, await ReviewList.restore(pool, req.session.broker, req.params.id), "");
  });
}

module.exports = { register };
