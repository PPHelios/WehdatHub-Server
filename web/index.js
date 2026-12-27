// web/index.js — The broker web app (/app/) and the site's public routes, in the same Express app
// (Release 2). Server-rendered HTML + htmx; PWA with a service worker scoped to /app/.
"use strict";

const Kit = require("./views/kit");

const Vis = require("../lib/visibility");
const Swallow = require("../lib/swallow");
const Authz = require("../lib/authz");
const TestRole = require("../lib/testRole");
const ViewGuard = require("../lib/viewGuard");
const Sample = require("../services/sampleOffice");
const express = require("express");
const { loadAssets } = require("./assets");
const { securityHeaders, sameOrigin } = require("./security");
const Session = require("./session");
const Audit = require("../services/audit");
const RequestIds = require("../lib/requestIds");
const { html, layout, withCsrf } = require("./html");
const Notifications = require("../lib/notifications");
const ErrorReports = require("../lib/errorReports");
const { BRAND } = require("../domain/brand");

const MANIFEST = {
  name: "Wehdat Hub",
  short_name: "Wehdat Hub",
  lang: "ar",
  dir: "rtl",
  start_url: "/app/",
  scope: "/app/",
  display: "standalone",
  background_color: BRAND.colors.bg,
  theme_color: BRAND.colors.brand,
  // Android: "Share to WehdatHub" from WhatsApp opens the add-lead form with the shared text (nothing saved yet).
  share_target: { action: "/app/share", method: "GET", params: { title: "title", text: "text", url: "url" } }
};

/**
 * Mounts the web app on an Express app (after /webhook and /health).
 * @param {import("express").Express} app
 * @param {Object} deps - { pool, config }
 * @returns {{ assets }}
 */
function mountWeb(app, { pool, config }) {
  const assets = loadAssets();
  /** Renders a full page; the signed-in broker (top bar, language) and CSRF token come from req. */
  // A one-person account (set per request below) reads about itself, not about an agency or a team (lib/soloWording.js).
  const solo = (s, lang, htmlText) => (s?.solo ? require("../lib/soloWording").soloPage(htmlText) : htmlText);
  const page = (req, res, opts, status = 200) => {
    const s = req.session;
    const lang = opts.lang || (s ? (s.broker.preferred_lang === "en" ? "en" : "ar") : req.lang === "en" ? "en" : "ar");
    const out = solo(s, lang, withCsrf(layout({ assets: assets.url, broker: s?.broker || null, csrf: s?.csrf || null, unread: s?.unread || 0, aiOff: s?.aiOff || [], planBanner: s?.planBanner || null, path: String(req.originalUrl || ""), ...opts, lang }), s?.csrf));
    return res
      .status(status)
      .type("html")
      .send(opts.appBare ? require("./appBare").bare(out) : out);
  };
  // Behind the reverse proxy, req.ip is the client from X-Forwarded-For (rate limits); only that many hops are trusted.
  if (config.trustProxyHops > 0) app.set("trust proxy", config.trustProxyHops);


  const web = express.Router();
  web.use(securityHeaders);
  web.use(sameOrigin());
  web.use(express.urlencoded({ extended: false, limit: config.bodyLimit, parameterLimit: 500 }));

  web.get("/static/*file", (req, res) => {
    const name = [].concat(req.params.file).join("/");
    const f = assets.files[name];
    if (!f) return res.sendStatus(404);
    res.set("Cache-Control", req.query.v === f.hash ? "public, max-age=31536000, immutable" : "no-cache");
    return res.type(f.type).send(f.body);
  });

  web.get("/manifest.webmanifest", (_req, res) => {
    res.type("application/manifest+json").send(
      JSON.stringify({
        ...MANIFEST,
        icons: [
          { src: assets.url("icons/icon-192.png"), sizes: "192x192", type: "image/png" },
          { src: assets.url("icons/icon-512.png"), sizes: "512x512", type: "image/png" },
          { src: assets.url("icons/maskable-512.png"), sizes: "512x512", type: "image/png", purpose: "maskable" },
          { src: assets.url("icons/icon.svg"), sizes: "any", type: "image/svg+xml" }
        ]
      })
    );
  });

  web.get("/sw.js", (_req, res) => {
    res.set({ "Cache-Control": "no-cache", "Service-Worker-Allowed": "/app/" });
    res.type("application/javascript").send(assets.swSource);
  });

  web.get("/offline", (req, res) =>
    page(req, res, {
      title: "غير متصل / Offline",
      body: Kit.errorPage({ glyph: "globe", title: "مفيش اتصال بالإنترنت", text: html`الصفحة دي محتاجة إنترنت. أول ما الاتصال يرجع، حاول تاني.<br><span lang="en" dir="ltr">You are offline. This page needs a connection.</span>`, data: { offline: true } })
    })
  );

  // While the test number views another agency, every request runs read-only (see lib/viewGuard.js).
  ViewGuard.guardPool(pool);
  const ctx = { pool, config, assets, page };
  const pages = require("./routes");
  web.use(Session.loadSession(pool));
  web.use(Audit.withClient);
  web.use(require("../services/platformSwitches").pause(pool, require("../services/dashboards").isOwner, (_req, res, message) =>
    res.status(503).type("html").send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Wehdat Hub</title><p dir="auto" style="font:18px system-ui;margin:20vh auto;max-width:30em;padding:0 1em;text-align:center">${String(message).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)}</p>`)));
  // P7: ?lang=ar|en on any page switches the language: a cookie before sign-in, the broker's preferred_lang after.
  web.use(async (req, res, next) => {
    try {
      const q = req.method === "GET" ? req.query.lang : null;
      if (q === "ar" || q === "en") {
        res.cookie("aq_lang", q, { path: "/app", maxAge: 365 * 24 * 3600 * 1000, sameSite: "lax", secure: Boolean(config.isProd), httpOnly: true });
        req.cookies.aq_lang = q;
        if (req.session && req.session.broker.preferred_lang !== q) await require("../lib/mySettings").setLanguage(pool, req.session.broker, q);
      }
      req.lang = req.session ? (req.session.broker.preferred_lang === "en" ? "en" : "ar") : req.cookies.aq_lang === "en" ? "en" : "ar";
      next();
    } catch (err) {
      next(err);
    }
  });
  // The server's error sentences, as the app gets them: a JSON error carries `message`, a bare refusal is that sentence.
  web.use(require("../lib/errorText").middleware((req) => req.lang, { plainStatus: true }));
  // Sign-in pages are open; everything after them needs a session and a CSRF token on writes.
  for (const p of pages.PUBLIC) p.register(web, ctx);
  const priv = express.Router();
  priv.use(Session.noStore, Session.requireBroker);
  priv.use(require("../lib/failureLog").middleware(pool));
  priv.use(Session.verifyCsrf);
  // A page a person opened but may not see ("Managers only") gets the shared error page, not a bare line of text.
  priv.use((req, res, next) => {
    if (req.method !== "GET" || req.get("HX-Request")) return next();
    const send = res.send.bind(res);
    res.send = (body) => {
      res.send = send;
      if (res.statusCode !== 403 || typeof body !== "string" || body.length > 300 || /^\s*</.test(body) || /json/.test(String(res.get("Content-Type") || ""))) return send(body);
      const home = req.lang === "en" ? "Home" : "الرئيسية";
      return page(req, res, { title: body, body: Kit.errorPage({ code: 403, glyph: "lock", title: body, action: Kit.button({ href: "/app/", label: home, icon: "home" }) }) }, 403);
    };
    next();
  });
  // A repeated one-time request ID (double tap, retry, re-sent form) is answered without running the action again.
  priv.use(RequestIds.middleware);
  priv.use(require("../lib/usageLog").countActions(pool, "web"));
  // The test number acting as another person of the test agency (the user picker in the top bar).
  priv.use(async (req, _res, next) => {
    try { await TestRole.applyActing(pool, req.session, req.sid); next(); } catch (e) { next(e); }
  });
  // The test number viewing another agency: its data only, read-only; switching back and signing out stay open.
  priv.use((req, res, next) => {
    if (!(TestRole.canView(req.session.broker) && TestRole.isViewing(req.sid))) return next();
    req.session.broker = TestRole.asViewer(req.session.broker);
    if (TestRole.VIEW_OPEN.test(req.path)) return next();
    if (req.method !== "GET" && !TestRole.viewPostAllowed(req.method, req.path)) return res.status(403).type("text/plain").send("Read only while viewing another agency");
    return ViewGuard.runReadOnly(() => next());
  });
  const sampleRefusal = (req) => ({
    title: req.lang === "en" ? "Sample office" : "مكتب تجريبي",
    body: Kit.errorPage({ glyph: "lock", title: Sample.viewOnly(req.lang), data: { "sample-view": true }, action: Kit.button({ href: "/app/sample/exit", label: req.lang === "en" ? "Back to my account" : "ارجع لحسابي" }) })
  });
  // The sample office (services/sampleOffice.js): the same pages over its own tables, view only. The way in and out stays open.
  priv.use(async (req, res, next) => {
    try {
      const real = req.session.broker;
      real.sample_ready = !real.view_of && !real.test_real && (await Sample.isReady(pool));
      if (!real.sample_ready || req.cookies[Sample.COOKIE] !== real.id || /^\/sample(\/|$)/.test(req.path)) return next();
      const session = await Sample.enter(pool, req.session);
      if (!session) return next();
      req.session = session;
      const en = req.lang === "en";
      session.planBanner = { phase: "sample", text: en ? "You are looking around a sample office." : "انت بتتفرج على مكتب تجريبي.", url: "/app/sample/exit", cta: en ? "Back to my account" : "ارجع لحسابي" };
      if (Sample.allowed(req.method, req.path)) return ViewGuard.runSample(() => next());
      const text = Sample.viewOnly(req.lang);
      if (req.get("HX-Request") || !/text\/html/.test(String(req.get("Accept") || ""))) return res.status(403).type("text/plain").send(text);
      return page(req, res, sampleRefusal(req), 403);
    } catch (e) { return next(e); }
  });
  // After the plan period ended (grace, read-only, blocked): the banner on every page and the write guard (lib/planGuard.js).
  priv.use(require("../lib/planGuard").web(pool, { page }));
  // Features the workspace does not get (lib/entitlements.js) are refused here too, not only hidden from the menu.
  priv.use(require("../lib/entitlements").web(pool, { page }));
  // Who is looking travels with the request, so the agency owner (and nobody else) sees private items.
  priv.use((req, _res, next) => Vis.run(req.session.broker, next));
  priv.use(async (req, _res, next) => {
    const b = req.session?.broker;
    if (b?.agency_id) {
      const ws = await require("../lib/workspace").stateOf(pool, b.agency_id, { role: b.role }).catch(() => null);
      if (ws) {
        b.workspace = ws;
        req.session.solo = ws.solo;
        // Data entry sees Owners on the menu only while the agency allows it (services/unitRights.js).
        if (req.method === "GET" && Authz.isDataEntry(b)) b.rights = await require("../services/unitRights").rights(pool, b).catch(() => null);
        // Market analytics: the menu item shows only for managers of an agency the owner switched it on for (the page checks again).
        if (require("../services/analytics").isAgencyManager(b)) b.analytics_enabled = ws.analytics;
      }
    }
    return next();
  });
  // Data entry: only units (add, edit, look up), search, settings and notifications. Everything else is closed to them.
  // places: the add-unit box's place list (read-only suggestions), without which no compound can be picked.
  const DATA_ENTRY_PATHS = /^\/(units|unit-reports|review|places|search|settings|passkeys?|notifications|guide|more|owners|insights|import|cold-calls|logout|csrf|push|test-role|test-view|test-act|test-refresh|sample)(\/|$)/;
  priv.use((req, res, next) => {
    if (!Authz.isDataEntry(req.session.broker)) return next();
    if (req.path === "/" && req.method === "GET") return res.redirect(303, "/app/units");
    if (DATA_ENTRY_PATHS.test(req.path)) return next();
    if (req.method === "GET" && !req.get("HX-Request")) return res.redirect(303, "/app/units");
    return res.status(403).type("text/plain").send(req.lang === "en" ? "Not available for data entry" : "مش متاح لمدخل البيانات");
  });
  // Every change under these areas is written to the audit log first; if that fails the change is refused.
  priv.use(Audit.auditWrites(pool, /^\/(catalogue|settings|team|owner|owners|usage|payment|units\/[^/]+\/project)(\/|$)/));
  // Saving an import (units or a cold-call sheet) is logged too; previews and photo uploads are not.
  priv.use(Audit.auditWrites(pool, /^\/(import\/[^/]+\/apply|cold-calls\/import\/[^/]+\/apply)$/));
  // The bell count in the top bar (pages only; htmx partials don't render the bar).
  priv.use(async (req, _res, next) => {
    if (req.method === "GET" && !req.get("HX-Request")) {
      req.session.unread = await Notifications.unreadCount(pool, req.session.broker).catch(Swallow.logged(pool, "web.unreadCount", 0));
    }
    next();
  });
  priv.use((req, res, next) => {
    res.locals.capPage = (message, lang) => page(req, res, { title: message, body: Kit.errorPage({ code: 429, glyph: "bell", title: message, action: Kit.button({ href: "/app/", label: lang === "en" ? "Home" : "الرئيسية", icon: "home" }) }) }, 429);
    next();
  });
  for (const p of pages.PRIVATE) p.register(priv, ctx);
  web.use(priv);

  web.use((req, res) =>
    req.lang === "en"
      ? page(req, res, { title: "Not found", body: Kit.errorPage({ code: 404, glyph: "search", title: "Page not found", action: Kit.button({ href: "/app/", label: "Home", icon: "home" }) }) }, 404)
      : page(req, res, { title: "غير موجود", body: Kit.errorPage({ code: 404, glyph: "search", title: "الصفحة غير موجودة", action: Kit.button({ href: "/app/", label: "الرئيسية", icon: "home" }) }) }, 404)
  );
  // eslint-disable-next-line no-unused-vars
  web.use(async (err, req, res, _next) => {
    // Path only (query strings may carry tokens); the owner is alerted with the broker and the page. A 4xx (a too-large
    // or broken body) is the request's fault, not a bug.
    if (err.type === "entity.too.large") {
      const message = req.lang === "en" ? "File too large: remove tabs or columns you don't need." : "الملف كبير أوي: شيل التابات أو الأعمدة اللي مش محتاجها.";
      return req.is("json") ? res.status(413).json({ message }) : page(req, res, { title: message, body: Kit.errorPage({ code: 413, glyph: "import", title: message }) }, 413);
    }
    // A page that writes something as it opens, in the sample office: said as such, not reported as an error.
    if (err.code === "VIEW_READ_ONLY" && req.session?.broker?.sample_of) return page(req, res, sampleRefusal(req), 403);
    const ours = !(err.status >= 400 && err.status < 500);
    const id = ours ? await ErrorReports.capture(err, { pool, source: "web", broker: req.session?.broker || null, path: `${req.method} ${req.baseUrl}${req.path}` }) : null;
    const ref = id ? ` #E${id}` : "";
    const reportLink = req.session ? { href: `/app/report?from=${encodeURIComponent(req.baseUrl + req.path)}`, label: req.lang === "en" ? "Report a problem" : "بلّغ عن مشكلة" } : null;
    req.lang === "en"
      ? page(req, res, { title: "Error", body: Kit.errorPage({ code: 500, glyph: "bug", title: `A temporary error${ref}`, text: "Try again in a moment.", reportLink }) }, 500)
      : page(req, res, { title: "خطأ", body: Kit.errorPage({ code: 500, glyph: "bug", title: `حصل خطأ مؤقت${ref}`, text: "حاول تاني بعد شوية.", reportLink }) }, 500);
  });

  // "/app" without the slash is outside the service worker scope; routing is not strict, so check the raw URL.
  app.get("/app", (req, res, next) => (/^\/app(\?|$)/.test(req.originalUrl) ? res.redirect(301, "/app/") : next()));
  app.use("/app", web);
  // The landing page at / and its "try it" form (phase 2 step 3).
  require("./routes/landing").mountLanding(app, { pool, assets });
  require("./routes/legal").mountLegal(app, { assets });
  require("./routes/accountDeletion").mountPublic(app, { assets });
  // A client's payment offer: /<agency-slug>/offer/<token>.
  require("./routes/publicOffer").mountPublic(app, { pool, assets });
  // Public unit pages last: /<agency-slug>/<unit-code>?s=<token> (reserved slugs never reach them).
  require("./routes/publicUnit").mountPublic(app, { pool, assets });
  return { assets };
}

module.exports = { MANIFEST, mountWeb };
