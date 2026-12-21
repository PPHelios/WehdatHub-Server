// web/routes/landing.js — The public landing page at /: a static page (web/landing/index.html + web/static/landing/*, no build step)
// read once at startup. GET / injects the live plans, bundles and trial as JSON in #wh-data (CSP: no inline script) and the page
// script reads it. POST /try is the "Book a demo" form (honeypot, rate limit, same-origin) kept in demo_requests (kind 'demo') that
// alerts the owner; it redirects back to /#book with ?sent=1 or ?err=<field> (never name or phone in the URL).
"use strict";

const fs = require("fs");
const path = require("path");
const express = require("express");
const RateLimit = require("../../lib/rateLimit");
const ErrorReports = require("../../lib/errorReports");
const Phone = require("../../domain/phone");
const { MARK } = require("../icons");
const { LANDING_SCREENS } = require("../assets");
const Plans = require("../../domain/plans");
const Signup = require("../../services/signup");
const { securityHeaders, sameOrigin } = require("../security");

const TRY_IP = { limit: 5, windowSec: 3600 };
const TEMPLATE = fs.readFileSync(path.join(__dirname, "..", "landing", "index.html"), "utf8");
const FIELDS = new Set(["name", "phone", "agency", "team", "rate"]);

/** JSON for a <script type="application/json"> block: "<" escaped so the data can never close the tag. */
const jsonForScript = (data) => JSON.stringify(data).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

// The public address search engines and link previews should use (canonical, hreflang, og:url).
const SITE = "https://wehdathub.com";

/** schema.org data for search engines: the app and its paid plans at their shortest period on sale. */
function structuredData(plans) {
  const offers = plans.filter((p) => ["solo", "team", "office", "agency"].includes(p.id)).flatMap((p) => {
    const m = [1, 6, 12].find((k) => p.prices && p.prices[k] != null);
    if (!m) return [];
    const price = p.prices[m];
    return [{ "@type": "Offer", name: p.name[1], price, priceCurrency: "EGP", priceSpecification: { "@type": "UnitPriceSpecification", price, priceCurrency: "EGP", billingDuration: `P${m}M` } }];
  });
  return { "@context": "https://schema.org", "@type": "SoftwareApplication", name: "WehdatHub", alternateName: "وحدات هب", url: `${SITE}/`, applicationCategory: "BusinessApplication", operatingSystem: "Android, Web", inLanguage: ["ar", "en"], offers };
}

function mountLanding(app, { pool, assets }) {
  const langOf = (req) => (req.query.lang === "en" ? "en" : "ar");

  app.get("/", securityHeaders, async (req, res) => {
    const { enabled, tiers } = await Signup.trialSettings(pool);
    const signupOpen = enabled && Object.values(tiers).some((tier) => tier.enabled);
    const solo = tiers.solo;
    const team = tiers.team;
    const data = {
      plans: Plans.PLANS.map((p) => ({ id: p.id, name: p.name, seats: p.seats, units: p.units >= Plans.UNLIMITED ? "unlimited" : p.units, credits: p.credits, prices: p.prices })),
      bundles: Plans.BUNDLES.map((b) => ({ credits: b.credits, price: b.priceEgp })),
      trial: {
        days: solo.days,
        units: solo.units,
        credits: solo.credits,
        solo: { enabled: solo.enabled, days: solo.days, seats: solo.seats, units: solo.units, credits: solo.credits },
        team: { enabled: team.enabled, days: team.days, seats: team.seats, units: team.units, credits: team.credits }
      },
      demos: Array.from({ length: 4 }, (_, i) => assets.url(`landing/demo-${i}.webp`)),
      screens: Object.fromEntries(LANDING_SCREENS.map(name =>
        [name, Object.fromEntries(["ar", "en"].map(lang => [lang, assets.url(`landing/${name}-${lang}.webp`)]))])),
      signupOpen,
      // null when the visitor gave no ?lang: the page then keeps the language they chose last.
      lang: req.query.lang === "en" || req.query.lang === "ar" ? req.query.lang : null,
      sent: req.query.sent === "1",
      err: FIELDS.has(req.query.err) ? req.query.err : null
    };
    const page = TEMPLATE.replace("__THEME__", assets.url("landing/theme-init.js"))
      .replace("__MARK__", () => String(MARK).replace('class="mark"', 'class="lmk"'))
      .replace("__RESIDENCE__", assets.url("landing/residence.webp"))
      .replaceAll("__PROJECT__", data.demos[3])
      .replaceAll("__INTERIOR__", assets.url("landing/interior.webp"))
      .replace("__FONT__", assets.url("fonts/readex-400.woff2"))
      .replace("__CSS__", assets.url("landing/site.css"))
      .replace("__APPCSS__", assets.url("app.css"))
      .replace("__JS__", assets.url("landing/site.js"))
      .replace("__OGIMG__", SITE + assets.url("landing/residence.webp"))
      .replace("__LD__", () => jsonForScript(structuredData(data.plans)))
      .replace("__DATA__", () => jsonForScript(data));
    // The page's scripts build small styled bits with style="" attributes; allow those (not <style> blocks, not inline script).
    res.set("Cache-Control", "no-cache");
    const csp = res.get("Content-Security-Policy");
    if (csp) res.set("Content-Security-Policy", csp.replace("style-src 'self'", "style-src 'self'; style-src-attr 'unsafe-inline'"));
    return res.type("html").send(page);
  });

  app.post("/try", securityHeaders, sameOrigin(), express.urlencoded({ extended: false, limit: "8kb", parameterLimit: 20 }), async (req, res) => {
    const lang = langOf(req);
    const body = req.body || {};
    // The form posts "team" twice (a hidden 1 and the broker count): the last non-empty one wins.
    const last = (v) => [].concat(v ?? "").map((x) => String(x).trim()).filter(Boolean).pop() || "";
    const values = {
      name: last(body.name).slice(0, 80),
      agency: last(body.agency).slice(0, 120),
      phone: last(body.phone).slice(0, 20),
      team: last(body.team).slice(0, 4) || "1"
    };
    const back = (q) => res.redirect(303, `/?lang=${lang}&${q}#book`);
    if (body.website) return back("sent=1");
    if (!values.name) return back("err=name");
    const e164 = Phone.toE164(values.phone);
    if (!e164) return back("err=phone");
    if (!/^\d{1,4}$/.test(values.team) || Number(values.team) < 1 || Number(values.team) > 1000) return back("err=team");
    const gate = await RateLimit.hit(pool, `try:ip:${req.ip}`, TRY_IP);
    if (!gate.allowed) return back("err=rate");
    const team = Number(values.team);
    const agency = values.agency || null;
    const { rows } = await pool.query(
      "INSERT INTO demo_requests (name, agency_name, phone_e164, team_size, lang, kind) VALUES ($1, $2, $3, $4, $5, 'demo') RETURNING id",
      [values.name, agency, e164, team, lang]
    );
    ErrorReports.alertOwner(
      [`📅 Demo request #D${rows[0].id}`, [values.name, agency].filter(Boolean).join(" · "), `📞 ${e164}`, `👥 ${team} brokers`].join("\n"),
      { category: "new_trial", pool }
    ).catch(() => {});
    return back("sent=1");
  });
}

module.exports = { mountLanding };
