// web/routes/reviewList.js — "To review": what the broker shared into the app and has not saved yet (services/reviewList.js, the
// same list as the app). Each item opens as a unit or a lead; photos and text can be moved apart or items merged; removing can be undone.
"use strict";

const Kit = require("../views/kit");
const { seg } = require("../views/tabs");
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
const when = (d, lang) => new Date(d).toLocaleString(lang === "en" ? "en-GB" : "ar-EG-u-nu-latn", { timeZone: "Africa/Cairo", dateStyle: "medium", timeStyle: "short" });
const nameOf = (item, n, lang) => (item.text ? `${n}. ${item.text.replace(/\s+/g, " ").slice(0, 40)}` : L(lang, `${n}. ${item.photos.length} صور`, `${n}. ${item.photos.length} photos`));

const TABS = { all: ["الكل", "All"], unit: ["وحدات", "Units"], lead: ["ليدز", "Clients"], unsure: ["مش واضح", "Not sure"] };
const tabOf = (v) => (Object.hasOwn(TABS, String(v)) ? String(v) : "all");
/** Data entry has no leads, so a client's message counts as "not sure" for them. */
const kindFor = (item, canLead) => (item.kind === "lead" && !canLead ? "unsure" : item.kind);

/** The tabs with their counts; a tab only filters, each item is still saved by hand. */
function tabBar(items, tab, { lang, canLead }) {
  const n = (k) => (k === "all" ? items.length : items.filter((i) => kindFor(i, canLead) === k).length);
  const keys = Object.keys(TABS).filter((k) => canLead || k !== "lead");
  return seg(L(lang, "نوع العنصر", "Item type"), keys.map((k) => [`/app/review?tab=${k}`, `${L(lang, ...TABS[k])} (${n(k)})`]), `/app/review?tab=${tab}`);
}

/** The number to forward to, the rules of a forward, and where a longer list goes. */
function forwardNotice(broker, number, lang) {
  const max = WaIntake.UNITS_PER_FORWARD;
  const importer = WaIntake.mayImport(broker);
  return Kit.notice({
    tone: "info",
    text: `${L(lang, `ابعت (Forward) رسايل وصور من واتساب للرقم \u2066${number}\u2069 وهتظهر هنا بعد ثواني. لحد ${max} وحدة في المرة، والوحدات لوحدها والليدز لوحدهم.`, `Forward messages and photos on WhatsApp to ${number} and they appear here in a few seconds. Up to ${max} units at a time, and units and clients separately.`)} ${importer ? L(lang, "أكتر من كده؟ استخدم استيراد واتساب.", "More than that? Use WhatsApp import.") : L(lang, "أكتر من كده؟ ابعت الباقي بعد 10 دقايق.", "More than that? Forward the rest after 10 minutes.")}`,
    action: importer ? Kit.button({ href: "/app/import?tab=whatsapp", label: L(lang, "استيراد من واتساب", "WhatsApp import"), variant: "quiet", size: "sm", icon: "import" }) : ""
  });
}

/** Pick photos and/or the message, then where they go: a new item or another one. "Merge" sends the whole item. */
function moveBox(item, items, { lang, csrf, tab }) {
  const others = items.map((it, i) => [it.id, nameOf(it, i + 1, lang)]).filter(([id]) => id !== item.id);
  const splits = item.photos.length + (item.text ? 1 : 0) > 1;
  if (!splits && !others.length) return "";
  return html`<details><summary>${L(lang, "افصل أو ادمج", "Split or merge")}</summary>
  <form method="post" action="/app/review/${item.id}/move" class="stack" data-review-move>
    <input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="tab" value="${tab}">
    ${item.photos.length ? html`<div class="row thumbs big">${item.photos.map((p, i) => html`<label class="thumb"><img src="${p.thumb || p.url}" alt="${L(lang, `صورة ${i + 1}`, `Photo ${i + 1}`)}" loading="lazy"><input type="checkbox" name="photo_keys" value="${p.key}"></label>`)}</div>` : ""}
    ${item.text ? Kit.checkbox({ name: "text", label: L(lang, "الرسالة كمان", "The message too") }) : ""}
    ${Kit.select({ name: "to", label: L(lang, "انقلهم لـ", "Move them to"), options: [...(splits ? [["", L(lang, "عنصر جديد", "A new item")]] : []), ...others] })}
    <div class="row wrap">${Kit.button({ label: L(lang, "انقل المختار", "Move selected"), variant: "quiet", size: "sm" })}
    ${others.length ? Kit.button({ label: L(lang, "ادمج الكل", "Merge everything"), variant: "quiet", size: "sm", name: "all", value: "1" }) : ""}</div>
  </form></details>`;
}

function itemCard(item, items, ctx) {
  const { lang, csrf, canUnit, canLead, tab } = ctx;
  const kind = kindFor(item, canLead);
  const unit = canUnit ? Kit.button({ href: `/app/units/new?review=${item.id}`, label: L(lang, "ضيفها وحدة", "Add as unit"), icon: "units", variant: kind === "lead" ? "quiet" : "main" }) : "";
  const lead = canLead && item.text ? Kit.button({ href: `/app/leads/new?review=${item.id}`, label: L(lang, "ضيفها ليد", "Add as lead"), icon: "leads", variant: canUnit && kind !== "lead" ? "quiet" : "main" }) : "";
  return html`<li class="ui-card stack" data-review-item="${item.id}">
  <p class="ui-muted">${when(item.createdAt, lang)}${tab === "all" ? ` · ${L(lang, ...{ unit: ["شكلها وحدة", "Looks like a unit"], lead: ["شكلها ليد", "Looks like a client"], unsure: TABS.unsure }[kind])}` : ""}</p>
  ${item.text ? html`<p dir="auto" class="pre">${item.text}</p>` : ""}
  ${item.photos.length ? html`<div class="row thumbs">${item.photos.map((p, i) => html`<a href="${p.url}" target="_blank" rel="noopener"><img src="${p.thumb || p.url}" alt="${L(lang, `صورة ${i + 1}`, `Photo ${i + 1}`)}" loading="lazy"></a>`)}</div>` : ""}
  <div class="row wrap">
    ${kind === "lead" ? html`${lead}${unit}` : html`${unit}${lead}`}
    <form method="post" action="/app/review/${item.id}/remove" class="inline"><input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="tab" value="${tab}">${Kit.button({ label: L(lang, "شيلها", "Remove"), variant: "quiet", danger: true })}</form>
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
  const back = (req, res, out, done) => res.redirect(303, `/app/review?tab=${tabOf(req.body?.tab)}&${out.error ? `error=${encodeURIComponent(out.error)}` : done}`);

  web.get("/review", async (req, res) => {
    const lang = langOf(req);
    const { broker, csrf } = req.session;
    const [items, canUnit] = await Promise.all([ReviewList.list(pool, broker), Rights.mayWrite(pool, broker)]);
    const removed = ReviewList.isId(req.query.removed) ? String(req.query.removed) : null;
    const title = L(lang, "رسايل واتساب", "WhatsApp messages");
    const forwardTo = await WaIntake.numberFor(pool, broker);
    const canLead = !isDataEntry(broker);
    const tab = req.query.tab === "lead" && !canLead ? "all" : tabOf(req.query.tab);
    const shown = tab === "all" ? items : items.filter((i) => kindFor(i, canLead) === tab);
    const undo = removed ? html`<form method="post" action="/app/review/${removed}/restore" class="inline"><input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="tab" value="${tab}">${Kit.button({ label: L(lang, "رجّعها", "Undo"), variant: "quiet", size: "sm" })}</form>` : "";
    return page(req, res, {
      title,
      nav: "review",
      body: html`<div class="ui-form-col">${Kit.pageHeading({ title, description: L(lang, "اللي شاركته من واتساب ولسه ما اتحفظش. محدش شايفه غيرك، وبيتمسح لوحده بعد 30 يوم.", "What you shared from WhatsApp and have not saved yet. Only you see it, and it is deleted after 30 days.") })}
${forwardTo ? forwardNotice(broker, forwardTo, lang) : ""}
${req.query.error ? Kit.notice({ tone: "bad", text: ErrorText.ofOrGeneric(String(req.query.error), lang) }) : ""}
${removed ? Kit.notice({ tone: "ok", text: L(lang, "اتشالت.", "Removed."), action: undo }) : ""}
${items.length ? tabBar(items, tab, { lang, canLead }) : ""}
${items.length
  ? shown.length ? html`<ul class="portal-list">${shown.map((i) => itemCard(i, items, { lang, csrf, canUnit, canLead, tab }))}</ul>` : Kit.emptyState({ lang, icon: "inbox", title: L(lang, "مفيش حاجة هنا", "Nothing here"), text: L(lang, "الباقي في التابات التانية.", "The rest is in the other tabs.") })
  : Kit.emptyState({ lang, icon: "inbox", title: L(lang, "مفيش حاجة مستنية", "Nothing waiting"), text: L(lang, "من تطبيق وحدات هب على موبايلك: شارك رسالة أو صور من واتساب واختار «احفظها للمراجعة»، وهتظهر هنا.", "With the Wehdat Hub app on your phone, share a message or photos from WhatsApp and choose “Save for later”. They appear here.") })}
</div>`
    });
  });

  web.post("/review/:id/move", async (req, res) => {
    if (!(await gate(req, res))) return undefined;
    const b = req.body || {};
    return back(req, res, await ReviewList.move(pool, req.session.broker, req.params.id, { keys: Uploads.keysOf(b), text: b.text === "1", all: b.all === "1", to: b.to || null }), "moved=1");
  });
  web.post("/review/:id/remove", async (req, res) => {
    if (!(await gate(req, res))) return undefined;
    return back(req, res, await ReviewList.remove(pool, req.session.broker, req.params.id), `removed=${encodeURIComponent(req.params.id)}`);
  });
  web.post("/review/:id/restore", async (req, res) => {
    if (!(await gate(req, res))) return undefined;
    return back(req, res, await ReviewList.restore(pool, req.session.broker, req.params.id), "");
  });
}

module.exports = { register };
