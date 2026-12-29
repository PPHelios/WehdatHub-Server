// web/routes/viewing.js — The client's viewing page (phase 2 step 6), opened from the broker's WhatsApp message:
// /app/v/<token>. Open without signing in; it shows the agency, the broker, the time, the place and the unit, and lets
// the client confirm or ask for another time, and add it to a calendar. Never the client's own data.
"use strict";

const Kit = require("../views/kit");

const Viewings = require("../../services/viewings");
const Stages = require("../../domain/leadStages");
const Phone = require("../../domain/phone");
const RateLimit = require("../../lib/rateLimit");
const Links = require("../../lib/links");
const OgCard = require("../../lib/ogCard");
const { photoUrl } = require("../../lib/supabase");
const { ogTags } = require("./publicUnit");
const { html } = require("../html");
const { icon } = require("../icons");

const { L } = require("../../lib/copy");
const RESPOND = { limit: 10, windowSec: 3600 };
const STATUS = {
  proposed: { tone: "warn", label: ["مستني تأكيدك", "Waiting for your confirmation"] },
  confirmed: { tone: "ok", label: ["اتأكدت", "Confirmed"] },
  reschedule: { tone: "info", label: ["طلبت ميعاد تاني؛ البروكر هيكلمك", "You asked for another time; the broker will contact you"] }
};

function langFor(req, v) {
  if (req.query.lang === "ar" || req.query.lang === "en") return req.query.lang;
  return v.lang === "en" ? "en" : "ar"; // the language chosen for this client when the viewing was made
}

function viewingPage(v, token, lang, { notice = null } = {}) {
  const entry = Viewings.calendarEntry(v, { lang });
  const call = v.broker_phone ? Phone.normalizePhone(v.broker_phone) : null;
  return html`<section class="ui-card stack" id="viewing" data-status="${v.status}">
  <p><a class="lang" data-lang-switch href="?lang=${lang === "en" ? "ar" : "en"}">${lang === "en" ? "عربي" : "English"}</a></p>
  ${Kit.pageHeading({ title: L(lang, "ميعاد المعاينة", "Your showing"), glyph: "calendar", description: `${v.agency_name}${v.broker_name ? ` · ${v.broker_name}` : ""}` })}
  ${notice || ""}
  <p><strong>${icon("calendar", 16)} ${Viewings.whenLabel(v.starts_at, lang)}</strong></p>
  ${v.code ? html`<p>${icon("home", 16)} ${Viewings.unitLabel(v, lang)}</p>` : ""}
  ${v.place ? html`<p>${icon("pin", 16)} ${v.place}</p>` : ""}
  <p data-status-line>${Kit.tag({ tone: STATUS[v.status].tone, text: L(lang, ...STATUS[v.status].label) })}</p>
  <div class="row wrap">
    ${Kit.button({ href: `/app/v/${token}/calendar.ics`, label: L(lang, "ضيف للتقويم", "Add to calendar"), variant: "quiet" })}
    ${Kit.button({ href: Viewings.googleCalendarUrl(entry), label: "Google Calendar", variant: "quiet", attrs: { target: "_blank", rel: "noopener" } })}
    ${call ? html`${Kit.button({ href: `tel:+${call}`, label: L(lang, "كلّم البروكر", "Call the broker"), variant: "quiet" })}` : ""}
  </div>
</section>
${v.status === "confirmed"
  ? ""
  : html`<form method="post" action="/app/v/${token}" class="ui-card">
  <input type="hidden" name="action" value="confirm">
  ${Kit.button({ label: L(lang, "أكّد الميعاد", "Confirm the time"), icon: "check" })}
</form>`}
<form method="post" action="/app/v/${token}" class="ui-card stack">
  <h2>${icon("calendar", 18)} ${L(lang, "الميعاد مش مناسب؟", "That time doesn't suit you?")}</h2>
  <input type="hidden" name="action" value="reschedule">
  <label>${L(lang, "اقترح ميعاد (بتوقيت القاهرة)", "Suggest a time (Cairo time)")} <input type="datetime-local" name="at" value="${Stages.toCairoLocal(new Date())}"></label>
  <label>${L(lang, "أو اكتب للبروكر", "Or write to the broker")} <input name="note" maxlength="300"></label>
  ${Kit.button({ label: L(lang, "ابعت للبروكر", "Send to the broker"), variant: "quiet" })}
</form>`;
}

function gonePage(lang) {
  return Kit.errorPage({ code: "410", title: L(lang, "اللينك ده مبقاش شغال", "This link no longer works"), text: L(lang, "الميعاد اتغير أو عدّى. كلّم البروكر بتاعك.", "The showing was changed or has passed. Please contact your broker."), glyph: "calendar" });
}

/** Branded 1200×630 OG card spec for a client viewing confirmation link (solo-safe). */
function viewingOgSpec(v, lang) {
  const when = Viewings.whenLabel(v.starts_at, lang);
  const unit = v.code ? Viewings.unitLabel(v, lang) : "";
  const specs = [unit, v.place].filter(Boolean).join(" · ");
  return {
    lang,
    title: when,
    price: L(lang, "ميعاد المعاينة", "Your showing"),
    specs,
    badge: v.status === "confirmed" ? L(lang, "مؤكد", "Confirmed") : L(lang, "تأكيد الميعاد", "Confirm time"),
    brandName: v.agency_name || v.broker_name || "",
    logoUrl: v.agency_logo_url ? photoUrl(v.agency_logo_url) : "",
    imageUrl: ""
  };
}

function register(web, { pool, page }) {
  const title = (lang) => L(lang, "ميعاد المعاينة", "Your showing");
  const show = (req, res, v, token, lang, extra = {}, status = 200) => {
    const spec = viewingOgSpec(v, lang);
    const ogTitle = [L(lang, "ميعاد المعاينة", "Your showing"), spec.title, spec.brandName].filter(Boolean).join(" · ");
    const head = ogTags({
      title: ogTitle,
      description: spec.specs || (v.broker_name ? `${L(lang, "مع", "With")} ${v.broker_name}` : ""),
      imageUrl: Links.viewingOgImageUrl(token, lang, OgCard.ogCardKey(spec)),
      url: Links.viewingUrl(token),
      lang,
      siteName: spec.brandName
    });
    return page(req, res, { title: title(lang), lang, langSwitch: true, head, body: viewingPage(v, token, lang, extra) }, status);
  };

  web.get("/v/:token/og.jpg", async (req, res) => {
    const gate = await RateLimit.hit(pool, `public:ip:${req.ip}`, RateLimit.LIMITS.publicPageIp);
    if (!gate.allowed) return res.status(429).set("Retry-After", String(gate.retryAfterSec)).send("Too many requests");
    const v = await Viewings.byToken(pool, req.params.token);
    if (!v || !Viewings.isLive(v)) return res.status(404).type("text/plain").send("Not found");
    const lang = langFor(req, v);
    try {
      const jpg = await OgCard.renderOgCard(viewingOgSpec(v, lang));
      return res.set({ "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=86400", "X-Robots-Tag": "noindex, nofollow, noarchive" }).send(jpg);
    } catch (err) {
      console.warn("Viewing OG card render failed:", err.message);
      return res.status(404).type("text/plain").send("Not found");
    }
  });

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
