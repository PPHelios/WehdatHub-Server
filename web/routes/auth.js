// web/routes/auth.js — Magic-link sign-in. The link (from WhatsApp) opens a confirm page (GET, uses
// nothing), whose button signs in with a POST: link previews and scanners can never use the token.
"use strict";

const Kit = require("../views/kit");

const WebAuth = require("../../lib/webAuth");
const RateLimit = require("../../lib/rateLimit");
const Links = require("../../lib/links");
const Onboarding = require("../../lib/onboarding");
const Phone = require("../../domain/phone");
const { notifyPreferred } = require("../../lib/dispatcher");
const { logOperation: logOp } = require("../../lib/db");
const Audit = require("../../services/audit");
const logOperation = (pool, p) => { Audit.fromOperation(pool, p); return logOp(pool, p); };
const { t, L } = require("../../lib/copy");
const TgInit = require("../../domain/tgInitData");
const TgLink = require("../../lib/tgLink");
const Passkeys = require("../../services/passkeys");
const TrialSignup = require("../../services/trialSignup");
const { getConfig } = require("../../config");
const S = require("../session");
const { html } = require("../html");
const { icon, MARK } = require("../icons");
const { phoneField } = require("../views/phoneHelp");


/** True only for the demo broker: the demo number inside the demo agency, while DEMO_LOGIN_ENABLED is "true". */
function isDemoBroker(env, broker) {
  if (String(env.DEMO_LOGIN_ENABLED || "").toLowerCase() !== "true") return false;
  if (!env.DEMO_LOGIN_PHONE || !broker) return false;
  const phone = Phone.normalizePhone(env.DEMO_LOGIN_PHONE);
  if (!phone || String(broker.phone_normalized || "") !== phone) return false;
  return String(broker.agency_id) === String(env.DEMO_LOGIN_AGENCY_ID || "").trim();
}

const tooMany = (page, req, res, gate) => {
  res.set("Retry-After", String(gate.retryAfterSec));
  const lang = req.lang;
  return page(
    req,
    res,
    { title: L(lang, "محاولات كتير", "Too many attempts"), langSwitch: true, body: html`<div class="card notice bad"><h1>⏳ ${L(lang, "محاولات كتير", "Too many attempts")}</h1><p>${L(lang, "استنى شوية وحاول تاني.", "Wait a little and try again.")}</p></div>` },
    429
  );
};

const waNumberOf = () => (getConfig().whatsapp.enabled ? Phone.normalizePhone(process.env.WHATSAPP_BUSINESS_PHONE || "") : "");

function loginForm({ pre, next, message = null, lang = "ar", waAvailable = Boolean(waNumberOf()) }) {
  const bot = getConfig().telegram.botUsername;
  const botUrl = /^[A-Za-z0-9_]{5,32}$/.test(bot || "") ? `https://t.me/${bot}` : null;
  return html`<div class="card auth">
  <div class="auth-head">
    <span class="auth-mark" aria-hidden="true">${MARK}</span>
    <h1>${L(lang, "الدخول", "Sign in")}</h1>
    <p class="muted">${L(lang, "اكتب رقم الموبايل المسجل وهيوصلك لينك الدخول على البوت.", "Enter your registered mobile and a sign-in link reaches you through the bot.")}</p>
  </div>
  ${message ? html`<p class="notice card">${message}</p>` : ""}
  <form method="post" action="/app/login" class="stack">
    <input type="hidden" name="_csrf" value="${pre}">
    <input type="hidden" name="next" value="${next}">
    ${phoneField(lang, { name: "phone", label: L(lang, "رقم الموبايل", "Mobile number"), required: true })}
    <button type="submit">${L(lang, "ابعتلي لينك الدخول", "Send me a sign-in link")}</button>
    <button type="submit" name="mode" value="code" class="secondary">${L(lang, "ابعتلي كود بدل اللينك", "Send me a code instead")}</button>
    ${waAvailable ? Kit.button({ type: "submit", variant: "quiet", label: L(lang, "معندكش تيليجرام؟ ادخل عن طريق واتساب", "No Telegram? Sign in with WhatsApp"), attrs: { name: "mode", value: "whatsapp", "data-wa-login-btn": "" } }) : ""}
  </form>
  <div id="passkey-login" class="stack" data-csrf="${pre}" data-next="${next}" hidden>
    <p class="or"><span>${L(lang, "أو", "or")}</span></p>
    <button type="button" class="secondary" data-passkey-login>${icon("key", 18)} ${L(lang, "ادخل ببصمة الإصبع أو الوجه", "Sign in with a passkey")}</button>
    <p class="muted" data-passkey-status></p>
  </div>
  <div class="auth-tip">
    <p>${lang === "en" ? html`Or send <strong>"login"</strong> to the WehdatHub bot. Inside Telegram, the WehdatHub button opens the website already signed in.` : html`أو ابعت <strong>«دخول»</strong> لبوت WehdatHub. ومن جوه تيليجرام، زرار WehdatHub بيفتح الموقع وانت داخل على طول.`}</p>
    ${botUrl ? html`<a class="btn secondary small" href="${botUrl}" rel="noopener">${icon("send", 16)} ${L(lang, "افتح البوت", "Open the bot")}</a>` : ""}
  </div>
</div>`;
}

function waLoginPage({ pre, next, url, pollToken, expiresMinutes, lang = "ar" }) {
  return html`<div class="ui-card auth stack" data-wa-login-poll data-poll-token="${pollToken}" data-csrf="${pre}" data-next="${next}" data-expires-minutes="${expiresMinutes}" data-expired-msg="${L(lang, "الطلب انتهى. ارجع وحاول تاني.", "This request expired. Go back and try again.")}" data-notfound-msg="${L(lang, "ملقيناش حساب مسجل بالرقم ده.", "We couldn't find an account for this number.")}" data-csrf-msg="${L(lang, "الجلسة انتهت. ارجع وابدأ الدخول من الأول.", "Your session expired. Go back and start sign-in again.")}" data-ratelimit-msg="${L(lang, "محاولات كتير في وقت قصير. استنى شوية وحاول تاني.", "Too many attempts. Wait a moment and try again.")}" data-error-msg="${L(lang, "حصلت مشكلة في الاتصال. اتأكد من النت وجرّب تاني.", "Connection error. Check your internet and try again.")}">
  <div class="auth-head">
    <span class="auth-mark" aria-hidden="true">${MARK}</span>
    ${Kit.pageHeading({ title: L(lang, "أكّد دخولك على واتساب", "Confirm sign-in on WhatsApp") })}
    <p class="muted">${L(lang, `دوس الزرار تحت وابعت الرسالة اللي هتظهرلك من نفس رقم موبايلك المسجل. صالح ${expiresMinutes} دقيقة.`, `Tap below and send the pre-filled message from your registered mobile number. Valid for ${expiresMinutes} minutes.`)}</p>
  </div>
  ${Kit.button({ href: url, label: L(lang, "افتح واتساب وابعت الرسالة", "Open WhatsApp & send message"), attrs: { target: "_blank", rel: "noopener", "data-wa-open": "" } })}
  <p class="muted" role="status" data-wa-status>${L(lang, "مستنيين رسالتك… الصفحة هتفتح لوحدها أول ما الرسالة توصل.", "Waiting for your message… this page will sign you in automatically.")}</p>
  <p class="row">
    ${Kit.button({ href: `/app/login?next=${encodeURIComponent(next)}`, variant: "quiet", size: "sm", label: L(lang, "حاول تاني", "Try again"), attrs: { "data-wa-retry": "", hidden: "" } })}
    ${Kit.button({ href: `/app/login?next=${encodeURIComponent(next)}`, variant: "quiet", size: "sm", label: L(lang, "رجوع", "Back") })}
  </p>
</div>`;
}

// Second step for a typed code: the same number and token, then the six digits the bot sent.
function codeForm({ pre, next, phone, message = null, lang = "ar" }) {
  return html`<div class="card auth">
  <div class="auth-head">
    <span class="auth-mark" aria-hidden="true">${MARK}</span>
    <h1>${L(lang, "اكتب الكود", "Enter the code")}</h1>
    <p class="muted">${L(lang, "الكود اتبعت على تيليجرام. صالح 5 دقايق.", "The code was sent on Telegram. Valid for 5 minutes.")}</p>
  </div>
  ${message ? html`<p class="notice card">${message}</p>` : ""}
  <form method="post" action="/app/login/code" class="stack">
    <input type="hidden" name="_csrf" value="${pre}">
    <input type="hidden" name="next" value="${next}">
    <input type="hidden" name="phone" value="${phone}">
    <label>${L(lang, "الكود (6 أرقام)", "Code (6 digits)")} <input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9٠-٩]{6}" maxlength="6" required dir="ltr"></label>
    <button type="submit">${L(lang, "دخول", "Sign in")}</button>
  </form>
  <p class="muted">${Kit.button({ href: "/app/login", label: L(lang, "ارجع وابعت لينك بدل كده", "Go back and send a link instead"), variant: "quiet", size: "sm" })}</p>
</div>`;
}

const expiredPage = (lang) => html`<div class="card notice bad">
  <h1>⌛ ${L(lang, "اللينك ده انتهى أو اتستخدم قبل كده", "This link has expired or was already used")}</h1>
  <p>${lang === "en" ? html`Send <strong>"login"</strong> to the WehdatHub bot for a new link.` : html`ابعت <strong>«دخول»</strong> لبوت WehdatHub عشان يوصلك لينك جديد.`}</p>
  <p>${Kit.button({ href: "/app/login", label: L(lang, "صفحة الدخول", "Sign-in page"), variant: "quiet", size: "sm" })}</p>
</div>`;

function register(web, { pool, page }) {
  web.get("/login", S.noStore, (req, res) => {
    if (req.session) return res.redirect(303, S.safeNext(req.query.next));
    const pre = S.issuePreToken(req, res);
    return page(req, res, { title: L(req.lang, "الدخول", "Sign in"), langSwitch: true, body: loginForm({ pre, next: S.safeNext(req.query.next), lang: req.lang }) });
  });

  // Asking for a link on the web: the answer is the same whether or not the number is registered.
  web.post("/login", S.noStore, async (req, res) => {
    if (!S.verifyPreToken(req)) return res.status(403).send("Invalid or missing CSRF token");
    const ipGate = await RateLimit.hit(pool, `login_request:ip:${req.ip}`, RateLimit.LIMITS.loginRequestIp);
    if (!ipGate.allowed) return tooMany(page, req, res, ipGate);
    const phone = Onboarding.normalizeEgyptMobile(req.body.phone) || String(req.body.phone || "").replace(/\D/g, "");
    if (phone.length >= 8) {
      const phoneGate = await RateLimit.hit(pool, `login_request:phone:${phone}`, RateLimit.LIMITS.loginRequestPhone);
      if (!phoneGate.allowed) return tooMany(page, req, res, phoneGate);
      if (req.body.mode === "whatsapp") {
        const waNumber = waNumberOf();
        const r = await TrialSignup.startWaLogin(pool, phone, { waNumber });
        const pre = S.issuePreToken(req, res);
        if (r.error) {
          const msg = r.error === "whatsapp_off"
            ? L(req.lang, "الدخول عن طريق واتساب مش متاح دلوقتي.", "WhatsApp sign-in isn't available right now.")
            : L(req.lang, "اكتب رقم موبايل مصري صحيح.", "Enter a valid Egyptian mobile number.");
          return page(req, res, { title: L(req.lang, "الدخول", "Sign in"), langSwitch: true, body: loginForm({ pre, next: S.safeNext(req.body.next), lang: req.lang, message: msg }) }, r.error === "whatsapp_off" ? 503 : 422);
        }
        return page(req, res, {
          title: L(req.lang, "الدخول بواتساب", "WhatsApp sign-in"),
          langSwitch: true,
          body: waLoginPage({ pre, next: S.safeNext(req.body.next), url: r.url, pollToken: r.pollToken, expiresMinutes: Math.round(TrialSignup.TTL_MS / 60000), lang: req.lang })
        });
      }
      const { rows } = await pool.query(
        `SELECT id, agency_id, name, phone_number, phone_normalized, role, preferred_lang
         FROM brokers WHERE phone_normalized = $1 AND is_active = true LIMIT 1`,
        [phone]
      );
      // The demo number never gets a code or a link sent: it signs in only with the saved demo code.
      const broker = isDemoBroker(process.env, rows[0]) ? null : rows[0];
      if (broker && req.body.mode === "code") {
        const code = await WebAuth.issueLoginCode(pool, broker);
        const lang = broker.preferred_lang || "ar";
        const sent = await notifyPreferred(broker, t("web_login_code", lang, { code, minutes: WebAuth.LOGIN_CODE_TTL_MINUTES }), { pool, kind: "web_login_link", action: "sign_in" });
        logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, operation_type: "web_login_code", status: sent ? "success" : "dropped" });
      } else if (broker) {
        const token = await WebAuth.issueLoginToken(pool, broker, { channel: "web" });
        const lang = broker.preferred_lang || "ar";
        const sent = await notifyPreferred(broker, t("web_login_link", lang, { url: Links.loginLinkUrl(token), minutes: WebAuth.LOGIN_TOKEN_TTL_MINUTES }), {
          pool,
          kind: "web_login_link",
          action: "sign_in"
        });
        logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, operation_type: "web_login_link", status: sent ? "success" : "dropped" });
      }
    }
    if (req.body.mode === "code" && phone.length >= 8) {
      // Same answer whether or not the number is registered: the code form always shows.
      const pre = S.issuePreToken(req, res);
      return page(req, res, {
        title: L(req.lang, "الكود", "Code"),
        langSwitch: true,
        body: codeForm({ pre, next: S.safeNext(req.body.next), phone, lang: req.lang, message: L(req.lang, "📲 لو الرقم ده مسجل، الكود هيوصلك على تيليجرام خلال دقيقة.", "📲 If this number is registered, the code reaches you on Telegram within a minute.") })
      });
    }
    const pre = S.issuePreToken(req, res);
    return page(req, res, {
      title: L(req.lang, "الدخول", "Sign in"),
      langSwitch: true,
      body: loginForm({
        pre,
        next: S.safeNext(req.body.next),
        lang: req.lang,
        message: L(
          req.lang,
          "📲 لو الرقم ده مسجل، هيوصلك لينك الدخول على بوت تيليجرام خلال دقيقة. لو موصلش، ابعت «دخول» للبوت مباشرة.",
          "📲 If this number is registered, a sign-in link reaches you through the Telegram bot within a minute. If not, send \"login\" to the bot directly."
        )
      })
    });
  });

  // Polling endpoint for inbound WhatsApp sign-in (same zero-outbound flow as the mobile app).
  web.post("/login/whatsapp/status", S.noStore, async (req, res) => {
    if (!S.verifyPreToken(req)) return res.status(403).json({ error: "csrf" });
    const ipGate = await RateLimit.hit(pool, `wa_login_poll:ip:${req.ip}`, { limit: 120, windowSec: 300 });
    if (!ipGate.allowed) return res.set("Retry-After", String(ipGate.retryAfterSec)).status(429).json({ error: "too_many" });
    const r = await TrialSignup.consumeWaLogin(pool, req.body?.pollToken);
    if (r.status !== "verified") return res.json({ status: r.status });
    if (req.sid) await WebAuth.revokeSession(pool, req.sid);
    const { sid } = await WebAuth.createSession(pool, r.broker, { userAgent: req.get("user-agent") });
    S.setSessionCookie(res, sid);
    logOperation(pool, { agency_id: r.broker.agency_id, broker_id: r.broker.id, operation_type: "web_login_wa_poll", metadata: { ip: req.ip } });
    return res.json({ status: "verified", next: S.safeNext(req.body?.next) });
  });

  // Mini App: the website opened from the Telegram bot. The page hands Telegram's signed initData (from the URL
  // fragment, which never reaches us otherwise) to POST /tg/session, which signs the linked broker in.
  web.get("/tg", S.noStore, (req, res) =>
    page(req, res, {
      title: "WehdatHub",
      body: html`<div class="card" id="tg-signin" data-next="${S.safeNext(req.query.next)}">
  <h1>⏳ ${L(req.lang, "بنفتح WehdatHub…", "Opening WehdatHub…")}</h1>
  <p class="muted" data-tg-status hidden>${L(
    req.lang,
    "افتح الموقع من زرار WehdatHub في بوت تيليجرام، أو ادخل بلينك «دخول».",
    "Open the website from the WehdatHub button in the Telegram bot, or sign in with a \"login\" link."
  )} <a href="/app/login">${L(req.lang, "الدخول", "Sign in")}</a></p>
</div>`
    })
  );

  web.post("/tg/session", S.noStore, async (req, res) => {
    const gate = await RateLimit.hit(pool, `login_confirm:ip:${req.ip}`, RateLimit.LIMITS.loginConfirmIp);
    if (!gate.allowed) return res.status(429).json({ error: "too_many" });
    const v = TgInit.verify(String(req.body.initData || ""), process.env.TELEGRAM_BOT_TOKEN || "");
    if (!v) return res.status(403).json({ error: "invalid" });
    // Each signed initData signs in once (a copied one can't be replayed within its hour).
    const once = await RateLimit.hit(pool, `tg_initdata:${v.hash}`, { limit: 1, windowSec: TgInit.MAX_AGE_SEC });
    if (!once.allowed) return res.status(403).json({ error: "used" });
    const broker = await TgLink.findBroker(pool, v.userId);
    if (!broker) return res.status(403).json({ error: "not_linked" });
    if (req.sid) await WebAuth.revokeSession(pool, req.sid);
    const { sid } = await WebAuth.createSession(pool, broker, { userAgent: req.get("user-agent") });
    S.setSessionCookie(res, sid, { crossSite: req.body.framed === "1" });
    logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, operation_type: "web_login_telegram" });
    return res.json({ next: S.safeNext(req.body.next) });
  });

  // R6: passkey sign-in (services/passkeys.js). Same double-submit token as the sign-in form, rate-limited by IP.
  web.post("/passkey/login/options", S.noStore, async (req, res) => {
    if (!S.verifyPreToken(req)) return res.status(403).json({ error: "csrf" });
    const gate = await RateLimit.hit(pool, `login_confirm:ip:${req.ip}`, RateLimit.LIMITS.loginConfirmIp);
    if (!gate.allowed) return res.status(429).json({ error: "too_many" });
    return res.json(await Passkeys.loginOptions(pool));
  });

  web.post("/passkey/login", S.noStore, async (req, res) => {
    if (!S.verifyPreToken(req)) return res.status(403).json({ error: "csrf" });
    const b = req.body || {};
    const out = await Passkeys.login(pool, { credentialId: b.credentialId, clientDataJSON: b.clientDataJSON, authenticatorData: b.authenticatorData, signature: b.signature, userHandle: b.userHandle || null });
    if (out.error) {
      logOperation(pool, { operation_type: "web_login_passkey", status: "failed", error_code: out.error });
      return res.status(403).json({ error: out.error });
    }
    if (req.sid) await WebAuth.revokeSession(pool, req.sid);
    const { sid } = await WebAuth.createSession(pool, out.broker, { userAgent: req.get("user-agent") });
    S.setSessionCookie(res, sid);
    logOperation(pool, { agency_id: out.broker.agency_id, broker_id: out.broker.id, operation_type: "web_login_passkey" });
    return res.json({ next: S.safeNext(b.next) });
  });

  // Typed code: the phone and the six digits. Rate-limited per number and per IP; a wrong code says the same as an expired one.
  web.post("/login/code", S.noStore, async (req, res) => {
    res.set("Referrer-Policy", "no-referrer");
    if (!S.verifyPreToken(req)) return res.status(403).send("Invalid or missing CSRF token");
    const phone = Onboarding.normalizeEgyptMobile(req.body.phone) || String(req.body.phone || "").replace(/\D/g, "");
    const pre = S.issuePreToken(req, res);
    const next = S.safeNext(req.body.next);
    const bad = (msg) => page(req, res, { title: L(req.lang, "الكود", "Code"), langSwitch: true, body: codeForm({ pre, next, phone, lang: req.lang, message: msg }) }, 422);
    const ipGate = await RateLimit.hit(pool, `login_confirm:ip:${req.ip}`, RateLimit.LIMITS.loginConfirmIp);
    if (!ipGate.allowed) return tooMany(page, req, res, ipGate);
    const phoneGate = await RateLimit.hit(pool, `login_code_try:phone:${phone}:ip:${req.ip}`, { limit: 5, windowSec: 900 });
    if (!phoneGate.allowed) return tooMany(page, req, res, phoneGate);
    // Whatever the IP, one phone gets only a few guesses (same ceiling as api/auth.js).
    const phoneOnly = await RateLimit.hit(pool, `login_code_try:phone:${phone}`, { limit: 10, windowSec: 900 });
    if (!phoneOnly.allowed) return tooMany(page, req, res, phoneOnly);
    const { rows } = await pool.query(
      `SELECT id, agency_id, name, phone_number, phone_normalized, role, preferred_lang
       FROM brokers WHERE phone_normalized = $1 AND is_active = true LIMIT 1`,
      [phone]
    );
    const demo = WebAuth.demoLoginAccepted(process.env, rows[0], req.body.code);
    const broker = demo ? rows[0] : await WebAuth.consumeLoginCode(pool, rows[0], req.body.code);
    if (!broker) {
      logOperation(pool, { operation_type: "web_login_code", status: "failed", metadata: { ip: req.ip } });
      return bad(L(req.lang, "الكود مش صح، أو انتهى، أو اتستخدم قبل كده.", "That code is wrong, expired, or already used."));
    }
    if (req.sid) await WebAuth.revokeSession(pool, req.sid);
    const { sid } = await WebAuth.createSession(pool, broker, { userAgent: req.get("user-agent") });
    S.setSessionCookie(res, sid);
    logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, operation_type: "web_login_code", metadata: demo ? { demo: true } : undefined });
    return res.redirect(303, next || "/app/");
  });

  web.get("/login/confirm", S.noStore, async (req, res) => {
    // The token is in this URL: never send it to another site in a Referer.
    res.set("Referrer-Policy", "no-referrer");
    const broker = await WebAuth.peekLoginToken(pool, req.query.t);
    if (!broker) return page(req, res, { title: L(req.lang, "اللينك انتهى", "Link expired"), langSwitch: true, body: expiredPage(req.lang) }, 410);
    const pre = S.issuePreToken(req, res);
    const en = broker.preferred_lang === "en";
    return page(req, res, {
      title: en ? "Sign in" : "تأكيد الدخول",
      lang: en ? "en" : "ar",
      body: html`<div class="card">
  <h1>${en ? `👋 Hello ${broker.name}` : `👋 أهلاً ${broker.name}`}</h1>
  <p>${en ? "Tap to sign in to WehdatHub on this device (you stay signed in for 10 days)." : "دوس للدخول على WehdatHub من الجهاز ده (هتفضل مسجل 10 أيام)."}</p>
  <form method="post" action="/app/login/confirm">
    <input type="hidden" name="_csrf" value="${pre}">
    <input type="hidden" name="t" value="${req.query.t}">
    <button type="submit">${en ? "Sign in" : "دخول"}</button>
  </form>
</div>`
    });
  });

  web.post("/login/confirm", S.noStore, async (req, res) => {
    res.set("Referrer-Policy", "no-referrer");
    if (!S.verifyPreToken(req)) return res.status(403).send("Invalid or missing CSRF token");
    const gate = await RateLimit.hit(pool, `login_confirm:ip:${req.ip}`, RateLimit.LIMITS.loginConfirmIp);
    if (!gate.allowed) return tooMany(page, req, res, gate);
    const broker = await WebAuth.consumeLoginToken(pool, req.body.t);
    if (!broker) return page(req, res, { title: L(req.lang, "اللينك انتهى", "Link expired"), langSwitch: true, body: expiredPage(req.lang) }, 410);
    // A new session id on every sign-in (no session fixation); an older session in this browser ends.
    if (req.sid) await WebAuth.revokeSession(pool, req.sid);
    const { sid } = await WebAuth.createSession(pool, broker, { userAgent: req.get("user-agent") });
    S.setSessionCookie(res, sid);
    logOperation(pool, { agency_id: broker.agency_id, broker_id: broker.id, operation_type: "web_login", metadata: { ip: req.ip, ua: String(req.get("user-agent") || "").slice(0, 200) } });
    return res.redirect(303, "/app/");
  });

  web.post("/logout", S.noStore, S.requireBroker, S.verifyCsrf, async (req, res) => {
    const who = req.session.broker;
    logOperation(pool, { agency_id: who.agency_id, broker_id: who.id, operation_type: "web_logout", metadata: { ip: req.ip } });
    await WebAuth.revokeSession(pool, req.sid);
    S.clearSessionCookie(res);
    return res.redirect(303, "/app/login");
  });
}

module.exports = { register };
