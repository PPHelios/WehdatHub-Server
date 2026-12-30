// api/index.js — The JSON API for the mobile app (/api/v1). Same database, rules and sessions as the website; a signed-in
// phone sends its session token as "Authorization: Bearer <token>" (no cookies, so no CSRF). Who is looking travels with
// the request (lib/visibility), exactly as on the web.
"use strict";

const express = require("express");
const WebAuth = require("../lib/webAuth");
const Vis = require("../lib/visibility");
const ErrorReports = require("../lib/errorReports");
const ViewGuard = require("../lib/viewGuard");
const ErrorText = require("../lib/errorText");

const bearerOf = (req) => {
  const m = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(String(req.get("authorization") || ""));
  return m ? m[1] : null;
};

/** The phone's Firebase identifiers from FIREBASE_CLIENT_CONFIG, only well-formed entries; null when not set. */
function firebaseClientConfig() {
  let raw;
  try {
    raw = JSON.parse(process.env.FIREBASE_CLIENT_CONFIG || "");
  } catch {
    return null;
  }
  const out = {};
  for (const os of ["android", "ios"]) {
    const c = raw && raw[os];
    const ok = c && ["apiKey", "appId", "projectId", "messagingSenderId"].every((k) => typeof c[k] === "string" && c[k].length > 0 && c[k].length < 200);
    if (ok) out[os] = { apiKey: c.apiKey, appId: c.appId, projectId: c.projectId, messagingSenderId: c.messagingSenderId };
  }
  return Object.keys(out).length ? out : null;
}

/** Loads req.token and req.session from the Bearer header (null when missing, unknown, expired or revoked). */
/** The person's language for an error text: their saved one, else the lang they sent (signup, sign-in), else the phone's header. */
const errorLang = (req) => {
  const l = req.session?.broker?.preferred_lang || req.body?.lang || req.query?.lang || String(req.get("accept-language") || "").slice(0, 2);
  return String(l).toLowerCase() === "en" ? "en" : "ar";
};

/** Every JSON error answer gets a `message` in the person's language next to its `error` code (lib/errorText.js), so the app never has to show a raw code. */
const withMessages = () => ErrorText.middleware(errorLang);

// Requests about the phone and the real account, not the office on screen.
const SAMPLE_OPEN = /^\/(auth|config|devices|client-error|usage-events|app-fixes|webhooks)(\/|$)/;

/** The app's chosen language (X-App-Lang) wins over the account's for this request's texts; the account is not changed. */
function useAppLang(req) {
  const lang = req.get("x-app-lang");
  if (req.session?.broker && (lang === "ar" || lang === "en")) req.session.broker = { ...req.session.broker, preferred_lang: lang };
}

function loadBearer(pool) {
  return async (req, res, next) => {
    try {
      req.token = bearerOf(req);
      req.session = req.token ? await WebAuth.getSession(pool, req.token) : null;
      if (req.session) await require("../lib/testRole").applyActing(pool, req.session, req.token);
      useAppLang(req);
      // Same test switch as the website: while this session views NCH, it sees that agency read-only.
      const TestRole = require("../lib/testRole");
      if (req.session && TestRole.canView(req.session.broker) && TestRole.isViewing(req.token)) {
        req.session.broker = TestRole.asViewer(req.session.broker);
        // Read-only, exactly as on the website (web/index.js): switching the view or role and signing out stay open; Ask may
        // be sent but runs read-only; every other write is refused here, and the pool refuses any write statement inside the request.
        if (TestRole.VIEW_API_OPEN.test(req.path)) return next();
        if (req.method !== "GET" && !TestRole.viewPostAllowed(req.method, req.path)) return res.status(403).json({ error: "read_only_view" });
        ViewGuard.guardPool(pool);
        return ViewGuard.runReadOnly(() => next());
      }
      // The sample office (services/sampleOffice.js): the app sends the header while someone looks around in it. Signing out stays open.
      if (req.session && req.get("x-sample-office") === "1" && !SAMPLE_OPEN.test(req.path)) {
        const Sample = require("../services/sampleOffice");
        ViewGuard.guardPool(pool);
        const session = await Sample.enter(pool, req.session);
        if (!session) return res.status(409).json({ error: "sample_unavailable" });
        if (!Sample.allowed(req.method, req.path)) return res.status(403).json({ error: "sample_view", message: Sample.viewOnly(session.broker.preferred_lang) });
        req.session = session;
        useAppLang(req);
        return ViewGuard.runSample(() => next());
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

function requireAuth(req, res, next) {
  if (req.session) return next();
  return res.status(401).json({ error: "unauthorized" });
}

/**
 * Mounts the API on an Express app.
 * @param {import("express").Express} app
 * @param {Object} deps - { pool, config }
 */
function mountApi(app, { pool, config }) {
  const api = express.Router();
  api.use((_req, res, next) => {
    res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    next();
  });
  // The oldest app version the server still supports: an older app shows "Update the app" instead of failing in odd ways.
  // Raise APP_MIN_VERSION (e.g. 1.2.0) on Render when an API change breaks old apps. Public, no sign-in.
  // "firebase": the phone's public Firebase identifiers (not secrets), set once on Render as FIREBASE_CLIENT_CONFIG
  // ({"android":{apiKey,appId,projectId,messagingSenderId},"ios":{...}}) so alerts and crash reports switch on without a new app build.
  const Switches = require("../services/platformSwitches");
  api.get("/config", async (_req, res) =>
    res.json({ distributeBatch: require("../services/leads").DISTRIBUTE_BATCH, minAppVersion: (await Switches.state(pool)).minAppVersion, storeUrl: { android: process.env.APP_STORE_URL_ANDROID || process.env.APP_ANDROID_URL || null, ios: process.env.APP_STORE_URL_IOS || process.env.APP_IOS_URL || null }, firebase: firebaseClientConfig(), revenueCat: config.revenueCat?.publicKeys || null })
  );
  api.use(withMessages());
  api.use(require("../services/audit").withClient);
  api.use(loadBearer(pool));
  // Every change the platform owner makes from the app is written down, as the website's are (without phones or secrets).
  api.use("/platform", async (req, res, next) => {
    const b = req.session?.broker;
    if (req.method === "POST" && b && require("../services/dashboards").isOwner(b)) {
      const REDACT_KEY = /phone|mobile|password|token|secret/i;
      const redact = (val, depth = 0) => {
        if (depth > 4 || !val || typeof val !== "object") return val;
        if (Array.isArray(val)) return val.map((item) => redact(item, depth + 1));
        const out = {};
        for (const [k, v] of Object.entries(val)) out[k] = REDACT_KEY.test(k) ? "[redacted]" : redact(v, depth + 1);
        return out;
      };
      const payload = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? redact(req.body) : {};
      const Audit = require("../services/audit");
      try {
        await Audit.recordStrict(pool, { agencyId: b.agency_id, brokerId: b.id, action: `app.platform${req.path}`.slice(0, 120), payload, ...Audit.fromReq(req) });
      } catch {
        return res.status(503).json({ error: "audit_unavailable" });
      }
    }
    return next();
  });
  api.use(Switches.pause(pool, require("../services/dashboards").isOwner, (_req, res, message) => res.status(503).json({ error: "maintenance", message })));
  // Whether this phone may look for a quick fix (services/appFixes.js). Works signed out too: a fix may be for the sign-in screen.
  api.get("/app-fixes", async (req, res, next) => {
    try {
      res.json({ open: await require("../services/appFixes").openFor(pool, req.session?.broker) });
    } catch (err) {
      next(err);
    }
  });
  require("./auth").register(api, { pool, config });
  require("./support").registerPublic(api, { pool });
  require("./bankSmsWebhook").register(api, { pool });

  const priv = express.Router();
  priv.use(requireAuth);
  priv.use(require("../lib/failureLog").middleware(pool, { type: "app_failed", app: true }));
  // The workspace (tier, mode, team style) travels with the request, like on the website; one memoised read (lib/workspace.js).
  priv.use(async (req, _res, next) => {
    const b = req.session.broker;
    if (b?.agency_id) b.workspace = await require("../lib/workspace").stateOf(pool, b.agency_id, { role: b.role }).catch(() => null);
    next();
  });
  // After the plan period ended (read-only, blocked): writes are refused with 402 plan_readonly / plan_blocked (lib/planGuard.js).
  priv.use(require("../lib/planGuard").api(pool));
  priv.use(require("../lib/entitlements").api(pool));
  // The app's money, team and settings changes are written down before they happen, as the website's are (web/index.js).
  priv.use(require("../services/audit").auditWrites(pool, /^\/(catalogue|settings|team|owners|usage|payment|units\/[^/]+\/project|import\/[^/]+\/apply|cold-calls\/import\/[^/]+\/apply)(\/|$)/, { api: true }));
  priv.use(require("../lib/readCaps").apiReadLimiter(pool));
  priv.use(require("../lib/usageLog").track(pool));
  priv.use(require("../lib/usageLog").countActions(pool, "app"));
  priv.use((req, _res, next) => Vis.run(req.session.broker, next));
  // Data entry works on units, owners and the leases assigned to them: leads, deals, viewings, Ask and the rest are refused to that role.
  const NOT_FOR_DATA_ENTRY = /^\/(leads|client-requests|deals|commissions|links|opened-links|viewings|ask|compare|payment)(\/|$)/i;
  priv.use((req, res, next) => (NOT_FOR_DATA_ENTRY.test(req.path) && require("../lib/authz").isDataEntry(req.session.broker) ? res.status(403).json({ error: "forbidden" }) : next()));
  require("./chatDecisions").register(priv, { pool });
  require("./ownerConfirm").register(priv, { pool });
  require("./unitsWrite").register(priv, { pool });
  require("./units").register(priv, { pool });
  require("./ads").register(priv, { pool });
  require("./today").register(priv, { pool });
  require("./search").register(priv, { pool });
  require("./leads").register(priv, { pool });
  require("./coldCalls").register(priv, { pool });
  require("./reviewList").register(priv, { pool });
  require("./viewings").register(priv, { pool });
  require("./team").register(priv, { pool });
  require("./avatar").register(priv, { pool });
  require("./usage").register(priv, { pool });
  require("./settings").register(priv, { pool });
  require("./accountDeletion").register(priv, { pool });
  require("./leases").register(priv, { pool });
  require("./savedSearches").register(priv, { pool });
  require("./requests").register(priv, { pool });
  require("./capabilities").register(priv, { pool });
  require("./owners").register(priv, { pool });
  require("./access").register(priv, { pool });
  require("./teamAdmin").register(priv, { pool });
  require("./insights").register(priv, { pool });
  require("./deals").register(priv, { pool });
  require("./campaigns").register(priv, { pool });
  require("./more").register(priv, { pool });
  require("./platformOwner").register(priv, { pool });
  require("./catalogueUpdates").register(priv, { pool });
  require("./market").register(priv, { pool });
  require("./ask").register(priv, { pool });
  require("./assistant").register(priv, { pool });
  require("./map").register(priv, { pool });
  require("./places").register(priv, { pool });
  require("./devices").register(priv, { pool });
  require("./support").register(priv, { pool });
  require("./clientError").register(priv, { pool });
  require("./notificationSettings").register(priv, { pool });
  require("./notifications").register(priv, { pool });
  require("./paymentOffers").register(priv, { pool });
  api.use(priv);

  api.use((_req, res) => res.status(404).json({ error: "not_found" }));
  // eslint-disable-next-line no-unused-vars
  api.use(async (err, req, res, _next) => {
    if (err.code === "VIEW_READ_ONLY" && req.session?.broker?.sample_of && !res.headersSent) return res.status(403).json({ error: "sample_view", message: require("../services/sampleOffice").viewOnly(req.session.broker.preferred_lang) });
    const status = err.status >= 400 && err.status < 500 ? err.status : 500;
    if (status === 500) await ErrorReports.capture(err, { pool, source: "http", path: `${req.method} ${req.path}` });
    if (!res.headersSent) res.status(status).json({ error: status === 500 ? "server_error" : "bad_request" });
  });
  app.use("/api/v1", api);
}

module.exports = { mountApi, requireAuth, bearerOf };
