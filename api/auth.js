// api/auth.js — App sign-in with the six-digit code the bot sends (the same code and rules as the website's "send me a
// code"), then a session token. Asking for a code answers the same whether or not the number is registered.
"use strict";

const WebAuth = require("../lib/webAuth");
const { hidesAvatar } = require("../domain/avatars");
const RateLimit = require("../lib/rateLimit");
const LoginCodes = require("../lib/loginCodes");
const Phone = require("../domain/phone");
const Onboarding = require("../lib/onboarding");
const FirstSteps = require("../services/onboarding");
const { isDemoBroker } = require("../lib/testRole");
const { notifyTelegram } = require("../lib/dispatcher");
const { logOperation: logOp } = require("../lib/db");
const Audit = require("../services/audit");
const { t } = require("../lib/copy");

const logOperation = (pool, p) => {
  Audit.fromOperation(pool, p);
  return logOp(pool, p);
};

const phoneOf = (v) => Onboarding.normalizeEgyptMobile(v) || String(v || "").replace(/\D/g, "");
const BROKER_BY_PHONE = `SELECT id, agency_id, name, phone_number, phone_normalized, role, preferred_lang
   FROM brokers WHERE phone_normalized = $1 AND is_active = true LIMIT 1`;

const canEditEmail = (b) => require("../lib/authz").isManager(b) || b?.workspace?.mode === "solo";
const brokerView = (b) => ({ id: b.id, name: b.name, role: b.role, lang: b.preferred_lang === "en" ? "en" : "ar", avatarUrl: hidesAvatar(b.role) ? null : require("../lib/supabase").photoUrl(b.avatar_path), ...(canEditEmail(b) ? { email: b.email || null } : {}) });

const agencyView = (a) => ({ id: a.id, name: a.name, slug: a.slug, logoUrl: a.logo_url || null });

async function onboardingOf(pool, b) {
  if (!b?.agency_id) return { hasUnit: false, hasSharedLink: false, telegramConnected: false, hasAsked: false, hasPhotos: false };
  const [unitRow, linkRow, tgRow, askRow, photoRow] = await Promise.all([
    pool.query("SELECT EXISTS (SELECT 1 FROM listings WHERE agency_id = $1) AS ok", [b.agency_id]),
    pool.query("SELECT EXISTS (SELECT 1 FROM share_links WHERE agency_id = $1) AS ok", [b.agency_id]),
    pool.query("SELECT telegram_user_id IS NOT NULL AS ok FROM brokers WHERE id = $1 AND agency_id = $2", [b.id, b.agency_id]),
    // Asked = any search or assistant question by this broker (search_log, or the app's usage events).
    pool.query(
      `SELECT (EXISTS (SELECT 1 FROM search_log WHERE agency_id = $1 AND broker_id = $2)
         OR EXISTS (SELECT 1 FROM usage_events WHERE agency_id = $1 AND broker_id = $2 AND event IN ('ask','search','voice_search','assistant_query_run'))) AS ok`,
      [b.agency_id, b.id]
    ),
    pool.query("SELECT EXISTS (SELECT 1 FROM listing_images WHERE agency_id = $1) AS ok", [b.agency_id])
  ]);
  return {
    hasUnit: Boolean(unitRow.rows[0]?.ok),
    hasSharedLink: Boolean(linkRow.rows[0]?.ok),
    telegramConnected: Boolean(tgRow.rows[0]?.ok),
    hasAsked: Boolean(askRow.rows[0]?.ok),
    hasPhotos: Boolean(photoRow.rows[0]?.ok)
  };
}

function register(api, { pool, config = require("../config").getConfig() }) {
  const waNumber = config.whatsapp.enabled ? Phone.normalizePhone(process.env.WHATSAPP_BUSINESS_PHONE || "") : "";
  // Sign-in/sign-up codes: the session is only ever returned here, for the code plus the starting device's poll token.
  const codeError = (res, error) => res.status({ whatsapp_off: 503, closed: 403, trial_used: 409, phone_taken: 409, expired: 410 }[error] || 401).json({ error: error === "wrong_code" || error === "invalid" ? "invalid_code" : error });
  const confirmGate = async (req, res) => {
    const g = await RateLimit.hit(pool, `login_confirm:ip:${req.ip}`, RateLimit.LIMITS.loginConfirmIp);
    if (!g.allowed) res.set("Retry-After", String(g.retryAfterSec)).status(429).json({ error: "too_many" });
    return g.allowed;
  };
  const openSession = async (req, res, broker, operation) => {
    const { sid, expiresAt } = await WebAuth.createSession(pool, broker, { userAgent: req.get("user-agent") });
    const session = await WebAuth.getSession(pool, sid);
    logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, operation_type: operation, metadata: { ip: req.ip } });
    return res.json({ status: "verified", token: sid, expiresAt, broker: brokerView(session.broker), agency: agencyView(session.agency) });
  };

  api.get("/auth/trial-options", async (req, res) => {
    const Signup = require("../services/signup");
    const settings = await Signup.trialSettings(pool);
    const { whatsapp, telegram } = await require("../services/signinChannels").channels(pool);
    // Only apps that can take a typed code ask with waCode=1; older ones (waPoll=1) get false and hide the button.
    const waAvailable = whatsapp && config.whatsapp.enabled && req.query.waCode === "1";
    return res.json({ ...settings, waAvailable, tgAvailable: telegram });
  });

  // Lightweight pre-login beacon when a user taps "Start free trial" in the app; never blocks the UI.
  const startCap = new Map();
  api.post("/auth/signup/start", (req, res) => {
    const UsageLog = require("../lib/usageLog");
    if (UsageLog.allowBeacon(startCap, req.ip)) {
      const appPlatform = String(req.get("X-App-Platform") || "").slice(0, 16);
      UsageLog.recordQuiet(pool, {
        agencyId: null,
        brokerId: null,
        channel: "app",
        events: [{ event: "signup_started", ok: true, ms: null, meta: appPlatform ? { platform: appPlatform } : null }]
      });
    }
    return res.status(204).end();
  });

  api.post("/auth/signup", async (req, res) => {
    const TrialSignup = require("../services/trialSignup");
    const body = req.body || {};
    const gate = await TrialSignup.gate(pool, req.ip, Phone.normalizePhone(body.phone));
    if (!gate.allowed) return res.set("Retry-After", String(gate.retryAfterSec)).status(429).json({ error: "too_many" });
    const tier = body.tier === "team" ? "team" : "solo";
    const name = String(body.name || "").trim().slice(0, 80);
    const agency = String(body.agency || "").trim().slice(0, 120) || (tier === "solo" ? name : "");
    const channel = body.channel === "whatsapp" ? "whatsapp" : "telegram";
    if (channel === "whatsapp" && body.flow !== "code") return res.status(503).json({ error: "whatsapp_off" });
    const UsageLog = require("../lib/usageLog");
    const r = await TrialSignup.start(pool, { agency, name, phone: body.phone, email: body.email, lang: body.lang, tier, referral: body.referral, source: body.source, channel }, { waNumber });
    const appPlatform = String(req.get("X-App-Platform") || "").slice(0, 16);
    if (r.error) {
      UsageLog.recordQuiet(pool, { agencyId: null, brokerId: null, channel: "app", events: [{ event: "signup_submitted", ok: false, ms: null, meta: { reason: String(r.error).slice(0, 40), kind: tier, ...(appPlatform ? { platform: appPlatform } : {}) } }] });
      const status = r.error === "closed" ? 403 : r.error === "phone_taken" || r.error === "trial_used" ? 409 : r.error === "telegram_off" || r.error === "whatsapp_off" ? 503 : 422;
      return res.status(status).json({ error: r.error });
    }
    UsageLog.recordQuiet(pool, { agencyId: null, brokerId: null, channel: "app", events: [{ event: "signup_submitted", ok: true, ms: null, meta: { kind: tier, ...(appPlatform ? { platform: appPlatform } : {}) } }] });
    return res.json({ ok: true, channel: r.channel, verifyUrl: r.url, pollToken: r.pollToken, phone: r.phone, codeMinutes: WebAuth.LOGIN_CODE_TTL_MINUTES });
  });

  api.post("/auth/signup/status", async (req, res) => {
    const TrialSignup = require("../services/trialSignup");
    const gate = await TrialSignup.pollGate(pool, req.ip, req.body?.pollToken);
    if (!gate.allowed) return res.set("Retry-After", String(gate.retryAfterSec)).status(429).json({ error: "too_many" });
    return res.json(await TrialSignup.signupStatus(pool, req.body?.pollToken));
  });

  api.post("/auth/signup/verify", async (req, res) => {
    if (!(await confirmGate(req, res))) return undefined;
    const UsageLog = require("../lib/usageLog");
    const appPlatform = String(req.get("X-App-Platform") || "").slice(0, 16);
    const r = await require("../services/trialSignup").confirmSignup(pool, req.body?.pollToken, req.body?.code);
    if (r.ok) {
      UsageLog.recordQuiet(pool, { agencyId: r.broker.agency_id, brokerId: r.broker.id, channel: "app", events: [{ event: "signup_verified", ok: true, ms: null, meta: appPlatform ? { platform: appPlatform } : null }] });
      return openSession(req, res, r.broker, "api_signup_wa_code");
    }
    UsageLog.recordQuiet(pool, { agencyId: null, brokerId: null, channel: "app", events: [{ event: "signup_verified", ok: false, ms: null, meta: { reason: String(r.error || "failed").slice(0, 40), ...(appPlatform ? { platform: appPlatform } : {}) } }] });
    return codeError(res, r.error);
  });

  api.post("/auth/whatsapp-login/start", async (req, res) => {
    if (req.body?.flow !== "code") return res.status(503).json({ error: "whatsapp_off" });
    const ipGate = await RateLimit.hit(pool, `login_request:ip:${req.ip}`, RateLimit.LIMITS.loginRequestIp);
    if (!ipGate.allowed) return res.set("Retry-After", String(ipGate.retryAfterSec)).status(429).json({ error: "too_many" });
    const phone = Phone.normalizePhone(req.body?.phone);
    if (phone) {
      // Phone + IP: a stranger cannot use up someone else's number.
      const phoneGate = await RateLimit.hit(pool, `login_request:phone:${phone}:ip:${req.ip}`, RateLimit.LIMITS.loginRequestPhone);
      if (!phoneGate.allowed) return res.set("Retry-After", String(phoneGate.retryAfterSec)).status(429).json({ error: "too_many" });
    }
    const TrialSignup = require("../services/trialSignup");
    const r = await TrialSignup.startWaLogin(pool, req.body?.phone, { waNumber });
    if (r.error) return res.status(r.error === "whatsapp_off" ? 503 : 422).json({ error: r.error });
    return res.json({ ok: true, loginUrl: r.url, pollToken: r.pollToken, expiresMinutes: Math.round(TrialSignup.TTL_MS / 60000) });
  });

  api.post("/auth/whatsapp-login/status", async (req, res) => {
    const TrialSignup = require("../services/trialSignup");
    const gate = await TrialSignup.pollGate(pool, req.ip, req.body?.pollToken);
    if (!gate.allowed) return res.set("Retry-After", String(gate.retryAfterSec)).status(429).json({ error: "too_many" });
    return res.json(await TrialSignup.loginStatus(pool, req.body?.pollToken));
  });

  api.post("/auth/whatsapp-login/verify", async (req, res) => {
    if (!(await confirmGate(req, res))) return undefined;
    const r = await require("../services/trialSignup").confirmWaLogin(pool, req.body?.pollToken, req.body?.code);
    return r.ok ? openSession(req, res, r.broker, "api_login_wa_code") : codeError(res, r.error);
  });

  api.post("/auth/code/request", async (req, res) => {
    const ipGate = await RateLimit.hit(pool, `login_request:ip:${req.ip}`, RateLimit.LIMITS.loginRequestIp);
    if (!ipGate.allowed) return res.set("Retry-After", String(ipGate.retryAfterSec)).status(429).json({ error: "too_many" });
    const phone = phoneOf(req.body?.phone);
    // The app sends it back with the typed code (code/verify): wrong tries count against this request only.
    const requestId = LoginCodes.newRequestId();
    if (phone.length >= 8) {
      const phoneGate = await RateLimit.hit(pool, `login_request:phone:${phone}:ip:${req.ip}`, RateLimit.LIMITS.loginRequestPhone);
      if (!phoneGate.allowed) return res.set("Retry-After", String(phoneGate.retryAfterSec)).status(429).json({ error: "too_many" });
      const sentGate = await LoginCodes.requestGate(pool, phone);
      if (!sentGate.allowed) return res.set("Retry-After", String(sentGate.retryAfterSec)).status(429).json({ error: "too_many" });
      const broker = (await pool.query(BROKER_BY_PHONE, [phone])).rows[0];
      // The demo number never gets a real code: it signs in only with the saved demo code.
      if (broker && !isDemoBroker(process.env, broker)) {
        const code = await WebAuth.issueLoginCode(pool, broker, { requestId, ip: req.ip });
        const lang = broker.preferred_lang || "ar";
        const sent = await notifyTelegram(broker, t("web_login_code", lang, { code, minutes: WebAuth.LOGIN_CODE_TTL_MINUTES }), { pool, kind: "web_login_link", action: "sign_in" });
        logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, operation_type: "api_login_code_request", status: sent ? "success" : "dropped" });
      }
    }
    return res.json({ ok: true, codeMinutes: WebAuth.LOGIN_CODE_TTL_MINUTES, requestId });
  });

  api.post("/auth/code/verify", async (req, res) => {
    const phone = phoneOf(req.body?.phone);
    const ipGate = await RateLimit.hit(pool, `login_confirm:ip:${req.ip}`, RateLimit.LIMITS.loginConfirmIp);
    if (!ipGate.allowed) return res.set("Retry-After", String(ipGate.retryAfterSec)).status(429).json({ error: "too_many" });
    const found = (await pool.query(BROKER_BY_PHONE, [phone])).rows[0];
    const { broker, demo, limited } = await LoginCodes.verify(pool, { found, phone, code: req.body?.code, requestId: req.body?.requestId, ip: req.ip });
    if (limited) return res.set("Retry-After", String(limited.retryAfterSec)).status(429).json({ error: "too_many" });
    if (!broker) {
      logOperation(pool, { operation_type: "api_login_code", status: "failed", metadata: { ip: req.ip } });
      return res.status(401).json({ error: "invalid_code" }); // wrong, expired and used read the same
    }
    const { sid, expiresAt } = await WebAuth.createSession(pool, broker, { userAgent: req.get("user-agent") });
    const session = await WebAuth.getSession(pool, sid);
    logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, operation_type: "api_login_code", metadata: demo ? { ip: req.ip, demo: true } : { ip: req.ip } });
    return res.json({ token: sid, expiresAt, broker: brokerView(session.broker), agency: agencyView(session.agency) });
  });

  api.post("/auth/logout", async (req, res) => {
    if (req.token) await WebAuth.revokeSession(pool, req.token);
    if (req.session) logOperation(pool, { agency_id: req.session.broker.agency_id, broker_id: req.session.broker.id, operation_type: "api_logout" });
    return res.json({ ok: true });
  });

  // "Sign out of all devices": every session, phone and browser of this person, this one included.
  api.post("/auth/logout-all", async (req, res) => {
    if (!req.session) return res.status(401).json({ error: "unauthorized" });
    const who = req.session.broker.test_real || req.session.broker;
    const ended = await WebAuth.revokeAllSessions(pool, who.id);
    await require("../services/mobileBiometric").revokeAll(pool, who.id);
    logOperation(pool, { agency_id: who.agency_id, broker_id: who.id, operation_type: "api_logout_all" });
    return res.json({ ok: true, sessions: ended });
  });

  // Mobile biometric re-sign-in: enroll on an active session, sign back in with no code, revoke anytime.
  api.post("/auth/biometric/register", async (req, res) => {
    if (!req.session) return res.status(401).json({ error: "unauthorized" });
    const who = req.session.broker.test_real || req.session.broker;
    const MobileBiometric = require("../services/mobileBiometric");
    const r = await MobileBiometric.register(pool, who, { deviceLabel: req.body?.deviceLabel });
    logOperation(pool, { agency_id: who.agency_id, broker_id: who.id, operation_type: "api_biometric_register", metadata: { ip: req.ip } });
    return res.json({ ok: true, biometricToken: r.biometricToken, expiresAt: r.expiresAt, brokerName: who.name });
  });

  api.post("/auth/biometric/login", async (req, res) => {
    if (!(await confirmGate(req, res))) return undefined;
    const MobileBiometric = require("../services/mobileBiometric");
    const r = await MobileBiometric.verify(pool, req.body?.biometricToken);
    if (!r) {
      logOperation(pool, { operation_type: "api_login_biometric", status: "failed", metadata: { ip: req.ip } });
      return res.status(401).json({ error: "biometric_invalid" });
    }
    return openSession(req, res, r.broker, "api_login_biometric");
  });

  api.post("/auth/biometric/revoke", async (req, res) => {
    const MobileBiometric = require("../services/mobileBiometric");
    const token = req.body?.biometricToken;
    if (token) {
      const who = req.session ? req.session.broker.test_real || req.session.broker : null;
      await MobileBiometric.revoke(pool, token, who ? who.id : null);
    } else if (req.session) {
      const who = req.session.broker.test_real || req.session.broker;
      await MobileBiometric.revokeAll(pool, who.id);
    }
    return res.json({ ok: true });
  });

  // The language button in the app: the same preferred_lang the website switch and the bot command change.
  api.post("/me/lang", async (req, res) => {
    if (!req.session) return res.status(401).json({ error: "unauthorized" });
    const lang = await require("../lib/mySettings").setLanguage(pool, req.session.broker, req.body?.lang);
    if (!lang) return res.status(422).json({ error: "lang" });
    return res.json({ ok: true, lang });
  });

  api.post("/me/email", async (req, res) => {
    if (!req.session) return res.status(401).json({ error: "unauthorized" });
    const b = req.session.broker;
    const ws = b.workspace || (b.agency_id ? await require("../lib/workspace").stateOf(pool, b.agency_id, { role: b.role }).catch(() => null) : null);
    if (!canEditEmail({ ...b, workspace: ws })) return res.status(403).json({ error: "forbidden" });
    const r = await require("../lib/mySettings").setEmail(pool, b, req.body?.email);
    if (r.error) return res.status(422).json({ error: "email" });
    return res.json({ ok: true, email: r.email });
  });

  // The first steps list: close it, bring it back (Settings), or tick a step that opening its page completes.
  api.post("/me/checklist", async (req, res) => {
    if (!req.session) return res.status(401).json({ error: "unauthorized" });
    const { broker } = req.session;
    const { action, step } = req.body || {};
    if (action === "close") await FirstSteps.closeWelcome(pool, broker, new Date(), { channel: "app" });
    else if (action === "open") await FirstSteps.reopen(pool, broker, new Date(), { channel: "app" });
    else if (action !== "seen" || !(await FirstSteps.markSeen(pool, broker, String(step || ""), new Date(), { channel: "app" }))) return res.status(422).json({ error: "invalid" });
    return res.json({ ok: true });
  });

  // Daily unused-feature tips: got_it | try | dismiss | reopen (stored in brokers.onboarding.tips).
  api.post("/me/tips", async (req, res) => {
    if (!req.session) return res.status(401).json({ error: "unauthorized" });
    const { action, tip } = req.body || {};
    const out = await FirstSteps.actOnTip(pool, req.session.broker, String(action || ""), String(tip || ""), { channel: "app" });
    if (out.error) return res.status(422).json({ error: out.error });
    return res.json(out);
  });

  // One-time t.me start link; the bot's /start <token> handler (lib/tgLink.linkByToken) does the linking.
  api.post("/me/telegram-link", async (req, res) => {
    if (!req.session) return res.status(401).json({ error: "unauthorized" });
    const b = req.session.broker;
    const gate = await RateLimit.hit(pool, `tg_link:broker:${b.id}`, { limit: 10, windowSec: 3600 });
    if (!gate.allowed) return res.set("Retry-After", String(gate.retryAfterSec)).status(429).json({ error: "too_many" });
    const TgLink = require("../lib/tgLink");
    const username = require("../config").getConfig().telegram.botUsername;
    if (!TgLink.startLink(username, "x")) return res.status(503).json({ error: "no_bot" });
    return res.json({ url: TgLink.startLink(username, await TgLink.issueLinkToken(pool, b)) });
  });

  api.get("/me", async (req, res) => {
    if (!req.session) return res.status(401).json({ error: "unauthorized" });
    const TestRole = require("../lib/testRole");
    const b = req.session.broker;
    const real = b.test_real || b;
    const testSwitch = TestRole.canSwitch(b) ? { roles: TestRole.ROLES, role: real.home_role || real.role, people: (real.test_people || []).filter((p) => p.id !== real.id), actingAs: b.test_real ? b.id : null, canView: TestRole.canView(b), viewing: TestRole.isViewing(req.token), staging: require("../lib/staging").isStaging(), refreshedAt: require("../lib/staging").isStaging() ? await require("../lib/staging").refreshedAt(pool) : null } : null;
    const rights = await require("../services/unitRights").rights(pool, b);
    const workspace = b.workspace || (b.agency_id ? await require("../lib/workspace").stateOf(pool, b.agency_id, { role: b.role }).catch(() => null) : null);
    const inviteRoles = workspace ? require("../domain/segments").inviteRolesFor(workspace, require("../services/team").ADD_ROLES) : [];
    const [onboarding, checklist] = await Promise.all([
      onboardingOf(pool, b),
      FirstSteps.checklistFor(pool, { ...b, workspace }).catch(require("../lib/swallow").logged(pool, "me.checklist", { open: false }))
    ]);
    const tips = !checklist?.open
      ? await FirstSteps.tipsFor(pool, { ...b, workspace }, { checklistOpen: false, channel: "app" }).catch(require("../lib/swallow").logged(pool, "me.tips", { open: false, paused: false, skips: 0, items: [], index: 0 }))
      : { open: false, paused: false, skips: 0, items: [], index: 0 };
    return res.json({ broker: brokerView({ ...b, workspace }), workspace, inviteRoles, onboarding, checklist, tips, agency: agencyView(req.session.agency), rights, nav: require("../lib/navSpec").forBroker(b, { rights, workspace }), expiresAt: req.session.expiresAt, testSwitch, sample: { on: Boolean(b.sample_of), available: Boolean(b.sample_of) || await require("../services/sampleOffice").isReady(pool) }, platformOwner: require("../lib/authz").isCrmOwner(b), ...(b.sample_of && { tour: require("../domain/tour").build({ ...b, workspace }, b.preferred_lang) }) });
  });

  // The test switch from the app: the same actions as the website's test switch (web/routes/testRole.js).
  api.post("/test-role", async (req, res) => {
    if (!req.session) return res.status(401).json({ error: "unauthorized" });
    const TestRole = require("../lib/testRole");
    const broker = req.session.broker.test_real || req.session.broker;
    if (!TestRole.canSwitch(broker)) return res.status(403).json({ error: "forbidden" });
    const role = String(req.body?.role || "");
    if (!TestRole.ROLES.includes(role)) return res.status(422).json({ error: "unknown_role" });
    const home = TestRole.homeAgencyOf(broker);
    const from = broker.home_role || broker.role;
    await pool.query("UPDATE brokers SET role = $2 WHERE id = $1 AND agency_id = $3", [broker.id, role, home]);
    logOperation(pool, { agency_id: home, broker_id: broker.id, operation_type: "test_role_switch", metadata: { from, to: role } });
    TestRole.setActing(req.token, null);
    return res.json({ ok: true, role });
  });

  api.post("/test-act", async (req, res) => {
    if (!req.session) return res.status(401).json({ error: "unauthorized" });
    const TestRole = require("../lib/testRole");
    const broker = req.session.broker.test_real || req.session.broker;
    if (!TestRole.canSwitch(broker)) return res.status(403).json({ error: "forbidden" });
    const user = String(req.body?.user || "");
    if (user !== "me" && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(user)) return res.status(422).json({ error: "invalid" });
    TestRole.setActing(req.token, user === "me" ? null : user);
    return res.json({ ok: true });
  });

  api.post("/test-refresh", async (req, res) => {
    if (!req.session) return res.status(401).json({ error: "unauthorized" });
    const TestRole = require("../lib/testRole");
    const Staging = require("../lib/staging");
    const broker = req.session.broker.test_real || req.session.broker;
    if (!Staging.isStaging() || !TestRole.canSwitch(broker)) return res.status(403).json({ error: "forbidden" });
    TestRole.setActing(req.token, null);
    await Staging.refresh(pool);
    return res.json({ ok: true, refreshedAt: await Staging.refreshedAt(pool) });
  });

  api.post("/test-view", async (req, res) => {
    if (!req.session) return res.status(401).json({ error: "unauthorized" });
    const TestRole = require("../lib/testRole");
    const broker = req.session.broker;
    if (!TestRole.canSwitch(broker)) return res.status(403).json({ error: "forbidden" });
    const on = req.body?.view === "other" && TestRole.canView(broker);
    TestRole.setViewing(req.token, on);
    return res.json({ ok: true, viewing: on });
  });
}

module.exports = { register, onboardingOf };
