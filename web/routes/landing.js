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
const GUIDE_TEMPLATE = fs.readFileSync(path.join(__dirname, "..", "landing", "guide.html"), "utf8");
const GUIDE_BODY = fs.readFileSync(path.join(__dirname, "..", "landing", "guide-body.html"), "utf8");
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

const { escapeHtml } = require("../html");
const { scenarios } = require("../landing/scenarios");
const { visual } = require("../landing/visuals");
const groups = [
  ["الذكاء الاصطناعي والأولويات", "AI and priorities", ["ai-assistant", "project-questions", "client-search", "voice-search", "daily-priorities"]],
  ["الوحدات والمشاريع", "Inventory and projects", ["property-inventory", "primary-resale", "payment-plans", "stale-inventory", "client-sharing"]],
  ["العملاء والمعاينات", "Clients and viewings", ["buyer-matching", "lead-follow-up", "waiting-leads", "viewing-calendar", "after-viewing"]],
  ["الإدارة والمبيعات", "Management and sales", ["lead-distribution", "team-bottlenecks", "campaign-tracking", "deals-commissions", "target-pace"]]
];
const bySlug = new Map(guides.map(g => [g[0], g]));

function featureMenu(en, mobile = false) {
  const label = (ar, english) => `<span data-en="${escapeHtml(english)}">${escapeHtml(en ? english : ar)}</span>`;
  const columns = groups.map(([ar, english, slugs]) => {
    const links = slugs.map(slug => {
      const [, a, e] = bySlug.get(slug);
      return `<a href="${guidePath(slug, en)}" data-lhref="${guidePath(slug)}">${label(a.at(-1), e.at(-1))}</a>`;
    }).join("");
    const title = label(ar, english);
    return mobile ? `<details><summary>${title}</summary>${links}</details>` : `<div><strong>${title}</strong>${links}</div>`;
  }).join("");
  return `<details class="feature-menu"><summary>${label("المميزات", "Features")}</summary><div class="feature-panel">${columns}</div></details>`;
}

function guidePage([slug, ar, english], en, assets, signupOpen) {
  const lang = en ? "en" : "ar";
  const brand = en ? "WehdatHub" : "وحدات هب";
  const content = (en ? english : ar).map(escapeHtml);
  const [heading, description, , , , tip] = content;
  const steps = content.slice(2, 5);
  const group = groups.find(g => g[2].includes(slug));
  const related = group[2].filter(s => s !== slug).map(s =>
    `<a href="${guidePath(s, en)}">${escapeHtml(bySlug.get(s)[en ? 2 : 1][0])}</a>`).join("");
  const matching = slug === "buyer-matching";
  const faq = matching ? "" : [6, 8].map(i => `<details><summary>${content[i]}</summary><p>${content[i+1]}</p></details>`).join("");
  const title = heading + " | " + brand;
  const url = SITE + guidePath(slug, en);
  const preview = assets.url(`landing/guides/${slug}-${lang}.webp`);
  const home = "/?lang=" + lang;
  const values = {
    __MENU__: featureMenu(en),
    __MENU_JS__: assets.url("landing/menu.js"),
    __VISUAL_CSS__: assets.url(matching ? "landing/buyer.css" : "landing/visuals.css"),
    __VISUAL__: matching ? "" : visual(slug, en),
    __CATEGORY__: group[en ? 1 : 0],
    __FAQ__: faq,
    __FAQ_TITLE__: en ? "Common questions" : "أسئلة بتتكرر",
    __RELATED__: en ? "Related features" : "مميزات مرتبطة",
    __BREADCRUMB__: jsonForScript({ "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: [
      { "@type": "ListItem", position: 1, name: brand, item: SITE + home },
      { "@type": "ListItem", position: 2, name: (en ? english : ar)[0], item: url }
    ] }),
    __LANG__: lang,
    __DIR__: en ? "ltr" : "rtl",
    __TITLE__: title,
    __DESCRIPTION__: description,
    __URL__: url,
    __AR_URL__: SITE + guidePath(slug),
    __EN_URL__: SITE + guidePath(slug, true),
    __IMAGE__: SITE + preview,
    __THEME_INIT__: assets.url("landing/theme-init.js"),
    __STYLESHEET__: assets.url("landing/site.css"),
    __HOME__: home,
    __MARK__: String(MARK).replace('class="mark"', 'class="lmk"'),
    __BRAND__: brand,
    __SWITCH_URL__: guidePath(slug, !en),
    __SWITCH_LANG__: en ? "ar" : "en",
    __SWITCH_LABEL__: en ? "عربي" : "English",

    __HEADING__: heading,
    __STEPS__: steps.map((step) => `<li>${step}</li>`).join(""),
    __TIP_LABEL__: en ? "Broker tip" : "نصيحة للبروكر",
    __TIP__: tip,
    __PLANS_LABEL__: en ? "Compare plans" : "قارن الباقات",

    __CAPTION__: en ? "Illustrative preview. Features vary by plan and role." : "صورة توضيحية. المميزات بتختلف حسب الباقة وصلاحياتك.",
    __LINKS__: related
  };
  const render = template => template.replace(/__[A-Z_]+__/g, (k) => values[k]);
  values.__BODY__ = matching
    ? require("../landing/buyer")(en, heading, description, assets, signupOpen)
    : render(GUIDE_BODY);
  return render(GUIDE_TEMPLATE);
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

  const isOpen = ({ enabled, tiers }) => enabled && Object.values(tiers).some((tier) => tier.enabled);
  const signupOpen = async () => isOpen(await Signup.trialSettings(pool));
  mountGuides(app);
  for (const guide of guides) {
    app.get(guidePath(guide[0]), securityHeaders, async (req, res) =>
      res.type("html").send(guidePage(guide, langOf(req) === "en", assets, guide[0] === "buyer-matching" && await signupOpen())));
  }

  app.get("/", securityHeaders, async (req, res) => {
    const { enabled, tiers } = await Signup.trialSettings(pool);
    const open = isOpen({ enabled, tiers });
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
      signupOpen: open,
      // null when the visitor gave no ?lang: the page then keeps the language they chose last.
      lang: req.query.lang === "en" || req.query.lang === "ar" ? req.query.lang : null,
      sent: req.query.sent === "1",
      err: FIELDS.has(req.query.err) ? req.query.err : null
    };
    const page = TEMPLATE.replace("__FEATURE_MENU__", () => featureMenu(false))
      .replace("__MOBILE_FEATURE_MENU__", () => featureMenu(false, true))
      .replace("__SCENARIOS__", () => scenarios(assets))
      .replace("__MENU_JS__", assets.url("landing/menu.js"))
      .replace("__SCENARIO_JS__", assets.url("landing/scenarios.js"))
      .replace("__SCENARIO_CSS__", assets.url("landing/scenarios.css"))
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
