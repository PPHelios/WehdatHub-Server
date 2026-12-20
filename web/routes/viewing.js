// web/routes/viewing.js — The client's viewing page (phase 2 step 6), opened from the broker's WhatsApp message:
// /app/v/<token>. Open without signing in; it shows the agency, the broker, the time, the place and the unit, and lets
// the client confirm or ask for another time, and add it to a calendar. Never the client's own data.
"use strict";

const Kit = require("../views/kit");

const Viewings = require("../../services/viewings");
const Stages = require("../../domain/leadStages");
const Phone = require("../../domain/phone");
const RateLimit = require("../../lib/rateLimit");
const { html } = require("../html");

const { L } = require("../../lib/copy");
const RESPOND = { limit: 10, windowSec: 3600 };
const STATUS = {
  proposed: ["⏳ مستني تأكيدك", "⏳ Waiting for your confirmation"],
  confirmed: ["✅ اتأكدت", "✅ Confirmed"],
  reschedule: ["🔁 طلبت ميعاد تاني؛ البروكر هيكلمك", "🔁 You asked for another time; the broker will contact you"]
};

function langFor(req, v) {
  if (req.query.lang === "ar" || req.query.lang === "en") return req.query.lang;
  return v.lang === "en" ? "en" : "ar"; // the language chosen for this client when the viewing was made
}

function viewingPage(v, token, lang, { notice = null } = {}) {
  const entry = Viewings.calendarEntry(v, { lang });
  const call = v.broker_phone ? Phone.normalizePhone(v.broker_phone) : null;
  return html`<section class="card stack" id="viewing" data-status="${v.status}">
  <p><a class="lang" data-lang-switch href="?lang=${lang === "en" ? "ar" : "en"}">${lang === "en" ? "عربي" : "English"}</a></p>
  <h1>🏠 ${L(lang, "ميعاد المعاينة", "Your showing")}</h1>
  <p class="muted">${v.agency_name}${v.broker_name ? ` · ${v.broker_name}` : ""}</p>
  ${notice || ""}
  <p><strong>📅 ${Viewings.whenLabel(v.starts_at, lang)}</strong></p>
  ${v.code ? html`<p>🏠 ${Viewings.unitLabel(v, lang)}</p>` : ""}
  ${v.place ? html`<p>📍 ${v.place}</p>` : ""}
  <p data-status-line>${STATUS[v.status][lang === "en" ? 1 : 0]}</p>
  <div class="row">
    ${Kit.button({ href: `/app/v/${token}/calendar.ics`, label: L(lang, "ضيف للتقويم", "Add to calendar"), variant: "quiet" })}
    <a class="btn secondary" href="${Viewings.googleCalendarUrl(entry)}" target="_blank" rel="noopener">Google Calendar</a>
    ${call ? html`${Kit.button({ href: `tel:+${call}`, label: L(lang, "كلّم البروكر", "Call the broker"), variant: "quiet" })}` : ""}
  </div>
</section>
${v.status === "confirmed"
  ? ""
  : html`<form method="post" action="/app/v/${token}" class="card">
  <input type="hidden" name="action" value="confirm">
  <button type="submit">✅ ${L(lang, "أكّد الميعاد", "Confirm the time")}</button>
</form>`}
<form method="post" action="/app/v/${token}" class="card stack">
  <h2>🔁 ${L(lang, "الميعاد مش مناسب؟", "That time doesn't suit you?")}</h2>
  <input type="hidden" name="action" value="reschedule">
  <label>${L(lang, "اقترح ميعاد (بتوقيت القاهرة)", "Suggest a time (Cairo time)")} <input type="datetime-local" name="at" value="${Stages.toCairoLocal(new Date())}"></label>
  <label>${L(lang, "أو اكتب للبروكر", "Or write to the broker")} <input name="note" maxlength="300"></label>
  <button type="submit" class="secondary">${L(lang, "ابعت للبروكر", "Send to the broker")}</button>
</form>`;
}

function gonePage(lang) {
  return html`<div class="card"><h1>⌛ ${L(lang, "اللينك ده مبقاش شغال", "This link no longer works")}</h1><p>${L(lang, "الميعاد اتغير أو عدّى. كلّم البروكر بتاعك.", "The showing was changed or has passed. Please contact your broker.")}</p></div>`;
}

function register(web, { pool, page }) {
  const title = (lang) => L(lang, "ميعاد المعاينة", "Your showing");
  const show = (req, res, v, token, lang, extra = {}, status = 200) =>
    page(req, res, { title: title(lang), lang, langSwitch: true, body: viewingPage(v, token, lang, extra) }, status);

  web.get("/v/:token", async (req, res) => {
    // A private link: never indexed, cached or passed on as a referrer.
    res.set({ "X-Robots-Tag": "noindex, nofollow, noarchive", "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" });
    const v = await Viewings.byToken(pool, req.params.token);
    const lang = v ? langFor(req, v) : req.lang;
    if (!v || !Viewings.isLive(v)) return page(req, res, { title: title(lang), lang, body: gonePage(lang) }, v ? 410 : 404);
    const notice = req.query.sent === "1" ? Kit.notice({ tone: "ok", text: L(lang, "وصل للبروكر. شكراً!", "The broker has it. Thank you!") }) : null;
    return show(req, res, v, req.params.token, lang, { notice });
  });

  web.post("/v/:token", async (req, res) => {
    const token = req.params.token;
    const v = await Viewings.byToken(pool, token);
    const lang = v ? langFor(req, v) : req.lang;
    if (!v || !Viewings.isLive(v)) return page(req, res, { title: title(lang), lang, body: gonePage(lang) }, v ? 410 : 404);
    const gate = await RateLimit.hit(pool, `viewing:${v.id}`, RESPOND);
    if (!gate.allowed) return show(req, res, v, token, lang, { notice: Kit.notice({ tone: "bad", text: L(lang, "طلبات كتير؛ جرب بعد شوية.", "Too many requests; try again later.") }) }, 429);
    const action = req.body?.action === "confirm" ? "confirm" : "reschedule";
    const proposedAt = req.body?.at ? Stages.fromCairoLocal(req.body.at) || new Date(NaN) : null;
    const r = await Viewings.respond(pool, token, { action, proposedAt, note: req.body?.note });
    if (r.error === "time") return show(req, res, v, token, lang, { notice: Kit.notice({ tone: "bad", text: L(lang, "اختار ميعاد جاي أو اكتب ملاحظة.", "Pick a future time or write a note.") }) }, 400);
    if (r.error) return page(req, res, { title: title(lang), lang, body: gonePage(lang) }, 410);
    return res.redirect(303, `/app/v/${token}?sent=1`);
  });

  web.get("/v/:token/calendar.ics", async (req, res) => {
    const v = await Viewings.byToken(pool, req.params.token);
    if (!v || !Viewings.isLive(v)) return res.status(404).type("text/plain").send("Not found");
    const lang = langFor(req, v);
    res.type("text/calendar; charset=utf-8");
    res.set("Content-Disposition", 'attachment; filename="viewing.ics"');
    return res.send(Viewings.ics(v, Viewings.calendarEntry(v, { lang })));
  });
}

module.exports = { register };
