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

const guides = require("../landing/guides");
const guidePath = (slug, en) => `/features/${slug}${en ? "?lang=en" : ""}`;

function guideLinks(en, current) {
  const heading = current ? (en ? "Explore more features" : "اكتشف مميزات تانية") : "دليل مميزات وحدات هب";
  return `<section class="sec wrap" id="feature-guides">
    <h2 ${current ? "" : 'data-en="WehdatHub feature guides"'}>${heading}</h2>
    <div class="guide-links">${guides.filter(([slug]) => slug !== current).map(([slug, , ar, english]) =>
      `<a href="${guidePath(slug, en)}" ${current ? "" : `data-lhref="${guidePath(slug)}" data-en="${english[0]}"`}>${en ? english[0] : ar[0]}</a>`
    ).join("")}</div></section>`;
}

function guidePage([slug, screen, ar, english], en, assets) {
  const lang = en ? "en" : "ar";
  const brand = en ? "WehdatHub" : "وحدات هب";
  const [heading, description, ...steps] = en ? english : ar;
  const tip = steps.pop();
  const title = heading + " | " + brand;
  const url = SITE + guidePath(slug, en);
  const preview = assets.url(`landing/${screen}-${lang}.webp`);
  const home = "/?lang=" + lang;
  return `<!doctype html>
<html lang="${lang}" dir="${en ? "ltr" : "rtl"}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><meta name="description" content="${description}">
<link rel="canonical" href="${url}">
<link rel="alternate" hreflang="ar" href="${SITE + guidePath(slug)}">
<link rel="alternate" hreflang="en" href="${SITE + guidePath(slug, true)}">
<meta property="og:title" content="${title}"><meta property="og:description" content="${description}">
<meta property="og:url" content="${url}"><meta property="og:image" content="${SITE + preview}">
<script src="${assets.url("landing/theme-init.js")}"></script>
<link rel="stylesheet" href="${assets.url("landing/site.css")}"></head>
<body><div class="wrap guide-bar">
<a class="logo" href="${home}"><span class="lm" aria-hidden="true">${String(MARK).replace('class="mark"', 'class="lmk"')}</span><b class="lword">${brand}</b></a>
<a class="btn btn-o btn-s" href="${guidePath(slug, !en)}" lang="${en ? "ar" : "en"}">${en ? "عربي" : "English"}</a></div>
<main><article class="wrap guide-story">
<div><a href="${home}#feature-guides">${en ? "All feature guides" : "كل المميزات"}</a>
<h1>${heading}</h1><p class="lead">${description}</p>
<ol>${steps.map(step => `<li>${step}</li>`).join("")}</ol>
<p class="guide-tip"><strong>${en ? "Broker tip" : "نصيحة للبروكر"}</strong> ${tip}</p>
<a class="btn btn-p" href="${home}#plans">${en ? "Compare plans" : "قارن الباقات"}</a></div>
<figure><img src="${preview}" alt=""><figcaption>${en ? "Illustrative preview. Features vary by plan and role." : "صورة توضيحية. المميزات بتختلف حسب الباقة وصلاحياتك."}</figcaption></figure>
</article>${guideLinks(en, slug)}</main></body></html>`;
}

function mountGuides(app) {
  app.get("/robots.txt", (_req, res) => res.type("text/plain").send(`User-agent: *\nDisallow: /app/\nAllow: /app/static/\nSitemap: ${SITE}/sitemap.xml\n`));
  app.get("/sitemap.xml", (_req, res) => {
    const paths = ["/", ...guides.flatMap(([slug]) => [guidePath(slug), guidePath(slug, true)])];
    res.type("application/xml").send(`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${paths.map(path => `<url><loc>${SITE + path}</loc></url>`).join("")}</urlset>`);
  });
}

function mountLanding(app, { pool, assets }) {
  const langOf = (req) => (req.query.lang === "en" ? "en" : "ar");

  mountGuides(app);
  for (const guide of guides) {
    app.get(guidePath(guide[0]), securityHeaders, (req, res) =>
      res.type("html").send(guidePage(guide, langOf(req) === "en", assets)));
  }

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
    const page = TEMPLATE.replace("__GUIDES__", () => guideLinks(false))
      .replace("__THEME__", assets.url("landing/theme-init.js"))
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
