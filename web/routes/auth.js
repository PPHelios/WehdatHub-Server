// web/routes/auth.js — Magic-link sign-in. The link (from WhatsApp) opens a confirm page (GET, uses
// nothing), whose button signs in with a POST: link previews and scanners can never use the token.
"use strict";

const Kit = require("../views/kit");

const WebAuth = require("../../lib/webAuth");
const RateLimit = require("../../lib/rateLimit");
const LoginCodes = require("../../lib/loginCodes");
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
const SigninChannels = require("../../services/signinChannels");
const { getConfig } = require("../../config");
const S = require("../session");
const { html } = require("../html");
const { icon, MARK } = require("../icons");
const { phoneField } = require("../views/phoneHelp");
const { isDemoBroker } = require("../../lib/testRole");
const Staging = require("../../lib/staging");


const tooMany = (page, req, res, gate) => {
  res.set("Retry-After", String(gate.retryAfterSec));
  const lang = req.lang;
  return page(
    req,
    res,
    { title: L(lang, "محاولات كتير", "Too many attempts"), langSwitch: true, body: Kit.notice({ tone: "bad", title: L(lang, "محاولات كتير", "Too many attempts"), text: L(lang, "استنى شوية وحاول تاني.", "Wait a little and try again.") }) },
    429
  );
};

/** "The code didn't arrive?": the likely reasons, never whether this number is registered. */
function noCodeHelp(lang, ch, signupOpen = true) {
  return html`<details data-no-code><summary>${L(lang, "مش واصلك حاجة؟", "Nothing arrived?")}</summary><ul class="muted">
    <li>${L(lang, "راجع الرقم: لازم يكون نفس الرقم المسجل عندنا.", "Check the number: it must be the one registered with us.")}</li>
    <li>${L(lang, "الكود بيوصل على تيليجرام بس لو حسابك مربوط بيه. لو مدير فريقك ضافك، افتح لينك الدعوة الأول.", "Codes reach Telegram only when your account is connected to it. If your team added you, open the invite link first.")}</li>
    ${ch.whatsapp ? html`<li>${L(lang, "ممكن تدخل بواتساب بدل تيليجرام.", "You can sign in with WhatsApp instead.")}</li>` : ""}
    <li>${L(lang, "لسه معندكش حساب؟", "No account yet?")} <a href="/app/signup">${signupOpen ? L(lang, "ابدأ تجربة مجانية", "Start a free trial") : L(lang, "احجز عرض توضيحي", "Book a demo")}</a></li>
  </ul></details>`;
}

// One main way first (WhatsApp when it is on, otherwise Telegram code), the others under "More ways". Only channels that work right now are shown.
function loginForm({ pre, next, message = null, lang = "ar", ch, helpSaved = false, helpError = null, signupOpen = true }) {
  const bot = getConfig().telegram.botUsername;
  const wa = Kit.button({ type: "submit", label: L(lang, "ادخل بواتساب", "Sign in with WhatsApp"), attrs: { name: "mode", value: "whatsapp", "data-wa-login-btn": "" } });
  const tgCode = (variant) => Kit.button({ type: "submit", ...(variant ? { variant } : {}), name: "mode", value: "code", label: L(lang, "ابعتلي كود على تيليجرام", "Send me a Telegram code") });
  const tgLink = (variant) => Kit.button({ type: "submit", ...(variant ? { variant } : {}), name: "mode", value: "link", label: L(lang, "ابعتلي لينك على تيليجرام", "Send me a Telegram link") });
  const description = ch.whatsapp
    ? L(lang, "اكتب رقم الموبايل المسجل وأكّده على واتساب.", "Enter your registered mobile and confirm it on WhatsApp.")
    : ch.telegram
      ? L(lang, "اكتب رقم الموبايل المسجل وهيوصلك كود الدخول على تيليجرام.", "Enter your registered mobile and a sign-in code reaches you on Telegram.")
      : L(lang, "الدخول بالرقم واقف مؤقتًا. جرّب كمان شوية.", "Signing in by number is paused. Try again soon.");
  return html`<div class="ui-card auth">
  <div class="auth-head">
    <span class="auth-mark" aria-hidden="true">${MARK}</span>
    ${Kit.pageHeading({ title: L(lang, "الدخول", "Sign in"), description })}
  </div>
  ${message ? Kit.notice({ tone: "info", text: message }) : ""}
  <form method="post" action="/app/login" class="stack" novalidate>
    <input type="hidden" name="_csrf" value="${pre}">
    <input type="hidden" name="next" value="${next}">
    ${ch.any ? phoneField(lang, { name: "phone", label: L(lang, "رقم الموبايل", "Mobile number"), required: true }) : ""}
    ${ch.whatsapp ? wa : ch.telegram ? tgCode() : ""}
    ${ch.telegram ? html`<details data-more-ways><summary>${L(lang, "طرق دخول تانية", "More ways to sign in")}</summary><div class="stack">
      ${ch.whatsapp ? tgCode("quiet") : ""}
      ${tgLink("quiet")}
      ${Kit.button({ href: `https://t.me/${bot}`, variant: "quiet", icon: "send", label: L(lang, "افتح بوت وحدات هب", "Open the Wehdat Hub bot"), attrs: { rel: "noopener" } })}
    </div></details>` : ""}
  </form>
  ${message ? noCodeHelp(lang, ch, signupOpen) : ""}
  <div id="passkey-login" class="stack" data-csrf="${pre}" data-next="${next}" hidden>
    <p class="or"><span>${L(lang, "أو", "or")}</span></p>
    ${Kit.button({ type: "button", variant: "quiet", icon: "key", label: L(lang, "ادخل ببصمة الإصبع أو الوجه", "Sign in with a passkey"), attrs: { "data-passkey-login": "" } })}
    <p class="muted" data-passkey-status></p>
  </div>
  <div class="auth-tip"><p>${L(lang, "أول مرة هنا؟", "New here?")} <a href="/app/signup">${signupOpen ? L(lang, "نزّل التطبيق وابدأ تجربة مجانية", "Get the app and start a free trial") : L(lang, "احجز عرض توضيحي", "Book a demo")}</a></p></div>
  ${require("../views/support").loginHelpSection({ pre, lang, saved: helpSaved, error: helpError })}
</div>`;
}

const codeInput = (lang) => html`<label>${L(lang, "الكود (6 أرقام)", "Code (6 digits)")} <input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9٠-٩]{6}" maxlength="6" required dir="ltr"></label>`;

const waOffText = (lang) => L(lang, "الدخول بواتساب مش متاح دلوقتي. ارجع وادخل بطريقة تانية.", "WhatsApp sign-in isn't available right now. Go back and use another way.");

// What the typed-code screen says for a progress status or a refused code.
function waText(lang, key) {
  const texts = {
    code_sent: ["بعتنالك الكود على واتساب. صالح 10 دقايق.", "We sent your code on WhatsApp. It works for 10 minutes."],
    mismatch: ["الرسالة جت من رقم تاني. ابعتها من الرقم اللي كتبته.", "The message came from another number. Send it from the number you entered."],
    wrong_code: ["الكود مش صح. راجعه وجرّب تاني.", "That code isn't right. Check it and try again."],
    locked: ["جربت 5 مرات. ابدأ من الأول عشان يوصلك كود جديد.", "That was 5 tries. Start again to get a new code."],
    too_many: ["طلبت أكواد كتير النهارده. ادخل بطريقة تانية أو جرّب بكرة.", "Too many codes today. Use another way or try tomorrow."],
    send_failed: ["معرفناش نبعت الكود. ابدأ من الأول أو ادخل بطريقة تانية.", "We couldn't send the code. Start again or use another way."],
    expired: ["الطلب انتهى. ابدأ من الأول.", "This request expired. Start again."],
    not_found: ["ملقيناش حساب مسجل بالرقم ده.", "We couldn't find an account for this number."]
  };
  return texts[key] ? L(lang, ...texts[key]) : waOffText(lang);
}

// url: the ready WhatsApp message (first view, which also polls). Without it: a wrong or dead code, shown after a submit.
function waLoginPage({ pre, next, url = null, pollToken, expiresMinutes, lang = "ar", error = null }) {
  const again = `/app/login?next=${encodeURIComponent(next)}`;
  const dead = error && error !== "wrong_code";
  const msg = (key) => waText(lang, key);
  return html`<div class="ui-card auth stack"${url ? html` data-wa-login-poll data-poll-token="${pollToken}" data-csrf="${pre}" data-expires-minutes="${expiresMinutes}" data-code_sent-msg="${msg("code_sent")}" data-mismatch-msg="${msg("mismatch")}" data-not_found-msg="${msg("not_found")}" data-capped-msg="${msg("capped")}" data-send_failed-msg="${msg("send_failed")}" data-too_many-msg="${msg("too_many")}" data-locked-msg="${msg("locked")}" data-expired-msg="${msg("expired")}" data-csrf-msg="${L(lang, "الجلسة انتهت. ارجع وابدأ الدخول من الأول.", "Your session expired. Go back and start sign-in again.")}" data-error-msg="${L(lang, "حصلت مشكلة في الاتصال. اتأكد من النت وجرّب تاني.", "Connection error. Check your internet and try again.")}"` : ""}>
  <div class="auth-head">
    <span class="auth-mark" aria-hidden="true">${MARK}</span>
    ${Kit.pageHeading({ title: L(lang, "أكّد دخولك على واتساب", "Confirm sign-in on WhatsApp") })}
    ${url ? html`<p class="muted">${L(lang, "ابعت الرسالة الجاهزة من نفس الرقم، وهيوصلك كود على واتساب. اكتبه هنا.", "Send the ready message from the same number. You'll get a code on WhatsApp. Type it here.")}</p>` : ""}
  </div>
  ${url ? Kit.button({ href: url, label: L(lang, "افتح واتساب وابعت الرسالة", "Open WhatsApp & send message"), attrs: { target: "_blank", rel: "noopener", "data-wa-open": "" } }) : ""}
  ${url ? html`<p class="muted" role="status" data-wa-status>${L(lang, "مستنيين رسالتك…", "Waiting for your message…")}</p>` : Kit.notice({ tone: "bad", text: msg(error) })}
  ${dead ? "" : html`<form method="post" action="/app/login/whatsapp/verify" class="stack">
    <input type="hidden" name="_csrf" value="${pre}">
    <input type="hidden" name="next" value="${next}">
    <input type="hidden" name="pollToken" value="${pollToken}">
    ${codeInput(lang)}
    ${Kit.button({ label: L(lang, "دخول", "Sign in") })}
  </form>`}
  <p class="row">
    ${Kit.button({ href: again, variant: "quiet", size: "sm", label: L(lang, "حاول تاني", "Try again"), attrs: { "data-wa-retry": "", ...(dead ? {} : { hidden: "" }) } })}
    ${Kit.button({ href: again, variant: "quiet", size: "sm", label: L(lang, "رجوع", "Back") })}
  </p>
</div>`;
}

// Second step for a typed code: the same number and token, then the six digits the bot sent.
function codeForm({ pre, next, phone, requestId = "", message = null, lang = "ar", ch }) {
  return html`<div class="ui-card auth">
  <div class="auth-head">
    <span class="auth-mark" aria-hidden="true">${MARK}</span>
    ${Kit.pageHeading({ title: L(lang, "اكتب الكود", "Enter the code"), description: L(lang, "الكود اتبعت على تيليجرام. صالح 5 دقايق.", "The code was sent on Telegram. Valid for 5 minutes.") })}
  </div>
  ${message ? Kit.notice({ tone: "info", text: message }) : ""}
  <form method="post" action="/app/login/code" class="stack">
    <input type="hidden" name="_csrf" value="${pre}">
    <input type="hidden" name="next" value="${next}">
    <input type="hidden" name="phone" value="${phone}">
    <input type="hidden" name="requestId" value="${requestId}">
    ${codeInput(lang)}
    ${Kit.button({ type: "submit", label: L(lang, "دخول", "Sign in") })}
  </form>
  ${noCodeHelp(lang, ch)}
  <p class="muted">${Kit.button({ href: "/app/login", label: L(lang, "رجوع لطرق الدخول", "Back to sign-in options"), variant: "quiet", size: "sm" })}</p>
</div>`;
}

const expiredPage = (lang) => Kit.notice({ tone: "bad", title: L(lang, "اللينك ده انتهى أو اتستخدم قبل كده", "This link has expired or was already used"), text: html`${lang === "en" ? html`Send <strong>"login"</strong> to the Wehdat Hub bot for a new link.` : html`ابعت <strong>«دخول»</strong> لبوت وحدات هب عشان يوصلك لينك جديد.`}`, action: Kit.button({ href: "/app/login", label: L(lang, "صفحة الدخول", "Sign-in page"), variant: "quiet", size: "sm" }) });

function register(web, { pool, page }) {
  const channels = () => SigninChannels.channels(pool);
  const signupOpen = () => require("../../services/signup").isOpen(pool);

  web.get("/login", S.noStore, async (req, res) => {
    if (req.session) return res.redirect(303, S.safeNext(req.query.next));
    const pre = S.issuePreToken(req, res);
    return page(req, res, { title: L(req.lang, "الدخول", "Sign in"), langSwitch: true, body: loginForm({ pre, next: S.safeNext(req.query.next), lang: req.lang, ch: await channels(), signupOpen: await signupOpen() }) });
  });

  // Asking for a link on the web: the answer is the same whether or not the number is registered.
  web.post("/login", S.noStore, async (req, res) => {
    if (!S.verifyPreToken(req)) return S.staleToken(req, res);
    if (Staging.isStaging()) req.body.mode = "code"; // staging sends nothing: the fixed code is typed on the next step
    const ipGate = await RateLimit.hit(pool, `login_request:ip:${req.ip}`, RateLimit.LIMITS.loginRequestIp);
    if (!ipGate.allowed) return tooMany(page, req, res, ipGate);
    const phone = Onboarding.normalizeEgyptMobile(req.body.phone) || String(req.body.phone || "").replace(/\D/g, "");
    const requestId = LoginCodes.newRequestId();
    if (phone.length >= 8) {
      // Per phone + IP, so a stranger cannot use up someone else's number.
      const phoneGate = await RateLimit.hit(pool, `login_request:phone:${phone}:ip:${req.ip}`, RateLimit.LIMITS.loginRequestPhone);
      if (!phoneGate.allowed) return tooMany(page, req, res, phoneGate);
      if (req.body.mode === "whatsapp") {
        const waNumber = SigninChannels.waNumber();
        const r = await TrialSignup.startWaLogin(pool, phone, { waNumber });
        const pre = S.issuePreToken(req, res);
        if (r.error) {
          const msg = r.error === "whatsapp_off"
            ? waOffText(req.lang)
            : L(req.lang, "اكتب رقم موبايل مصري صحيح.", "Enter a valid Egyptian mobile number.");
          return page(req, res, { title: L(req.lang, "الدخول", "Sign in"), langSwitch: true, body: loginForm({ pre, next: S.safeNext(req.body.next), lang: req.lang, message: msg, ch: await channels(), signupOpen: await signupOpen() }) }, r.error === "whatsapp_off" ? 503 : 422);
        }
        return page(req, res, {
          title: L(req.lang, "الدخول بواتساب", "WhatsApp sign-in"),
          langSwitch: true,
          body: waLoginPage({ pre, next: S.safeNext(req.body.next), url: r.url, pollToken: r.pollToken, expiresMinutes: Math.round(TrialSignup.TTL_MS / 60000), lang: req.lang })
        });
      }
      if (req.body.mode === "code") {
        const sentGate = await LoginCodes.requestGate(pool, phone);
        if (!sentGate.allowed) return tooMany(page, req, res, sentGate);
      }
      const { rows } = await pool.query(
        `SELECT id, agency_id, name, phone_number, phone_normalized, role, preferred_lang
         FROM brokers WHERE phone_normalized = $1 AND is_active = true LIMIT 1`,
        [phone]
      );
      // The demo number never gets a code or a link sent: it signs in only with the saved demo code.
      const broker = isDemoBroker(process.env, rows[0]) ? null : rows[0];
      if (broker && req.body.mode === "code") {
        const code = await WebAuth.issueLoginCode(pool, broker, { requestId, ip: req.ip });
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
        body: codeForm({ pre, next: S.safeNext(req.body.next), phone, requestId, lang: req.lang, ch: await channels(), message: Staging.isStaging() ? L(req.lang, "اكتب كود الاختبار.", "Type your staging code.") : L(req.lang, "لو الرقم ده مسجل، الكود هيوصلك على تيليجرام خلال دقايق.", "If this number is registered, the code reaches you on Telegram within minutes.") })
      });
    }
    const pre = S.issuePreToken(req, res);
    return page(req, res, {
      title: L(req.lang, "الدخول", "Sign in"),
      langSwitch: true,
      body: loginForm({
        pre,
        ch: await channels(),
        signupOpen: await signupOpen(),
        next: S.safeNext(req.body.next),
        lang: req.lang,
        message: L(
          req.lang,
          "لو الرقم ده مسجل، هيوصلك لينك الدخول على تيليجرام خلال دقايق.",
          "If this number is registered, a sign-in link reaches you on Telegram within minutes."
        )
      })
    });
  });

  // WhatsApp sign-in progress (never a session); the typed code below signs in.
  web.post("/login/whatsapp/status", S.noStore, async (req, res) => {
    if (!S.verifyPreToken(req)) return res.status(403).json({ error: "csrf" });
    const gate = await TrialSignup.pollGate(pool, req.ip, req.body?.pollToken);
    if (!gate.allowed) return res.set("Retry-After", String(gate.retryAfterSec)).status(429).json({ error: "too_many" });
    return res.json(await TrialSignup.loginStatus(pool, req.body?.pollToken));
  });

  web.post("/login/whatsapp/verify", S.noStore, async (req, res) => {
    res.set("Referrer-Policy", "no-referrer");
    if (!S.verifyPreToken(req)) return S.staleToken(req, res);
    const ipGate = await RateLimit.hit(pool, `login_confirm:ip:${req.ip}`, RateLimit.LIMITS.loginConfirmIp);
    if (!ipGate.allowed) return tooMany(page, req, res, ipGate);
    const next = S.safeNext(req.body.next);
    const r = await TrialSignup.confirmWaLogin(pool, req.body.pollToken, req.body.code);
    if (!r.ok) {
      logOperation(pool, { operation_type: "web_login_wa_code", status: "failed", metadata: { ip: req.ip } });
      const pre = S.issuePreToken(req, res);
      return page(req, res, { title: L(req.lang, "الدخول بواتساب", "WhatsApp sign-in"), langSwitch: true, body: waLoginPage({ pre, next, pollToken: String(req.body.pollToken || ""), lang: req.lang, error: r.error }) }, 422);
    }
    if (req.sid) await WebAuth.revokeSession(pool, req.sid);
    const { sid } = await WebAuth.createSession(pool, r.broker, { userAgent: req.get("user-agent") });
    S.setSessionCookie(res, sid);
    logOperation(pool, { agency_id: r.broker.agency_id, broker_id: r.broker.id, operation_type: "web_login_wa_code", metadata: { ip: req.ip } });
    return res.redirect(303, next || "/app/");
  });

  // Mini App: the website opened from the Telegram bot. The page hands Telegram's signed initData (from the URL
  // fragment, which never reaches us otherwise) to POST /tg/session, which signs the linked broker in.
  web.get("/tg", S.noStore, (req, res) =>
    page(req, res, {
      title: L(req.lang, "وحدات هب", "Wehdat Hub"),
      body: html`<div class="ui-card" id="tg-signin" data-next="${S.safeNext(req.query.next)}">
  ${Kit.pageHeading({ title: L(req.lang, "بنفتح وحدات هب…", "Opening Wehdat Hub…") })}
  <p class="muted" data-tg-status hidden>${L(
    req.lang,
    "افتح الموقع من زرار وحدات هب في بوت تيليجرام، أو ادخل بلينك «دخول».",
    "Open the website from the Wehdat Hub button in the Telegram bot, or sign in with a \"login\" link."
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
    if (!S.verifyPreToken(req)) return S.staleToken(req, res);
    const phone = Onboarding.normalizeEgyptMobile(req.body.phone) || String(req.body.phone || "").replace(/\D/g, "");
    const pre = S.issuePreToken(req, res);
    const next = S.safeNext(req.body.next);
    const bad = async (msg) => page(req, res, { title: L(req.lang, "الكود", "Code"), langSwitch: true, body: codeForm({ pre, next, phone, requestId: String(req.body.requestId || "").slice(0, 100), lang: req.lang, ch: await channels(), message: msg }) }, 422);
    const ipGate = await RateLimit.hit(pool, `login_confirm:ip:${req.ip}`, RateLimit.LIMITS.loginConfirmIp);
    if (!ipGate.allowed) return tooMany(page, req, res, ipGate);
    const { rows } = await pool.query(
      `SELECT id, agency_id, name, phone_number, phone_normalized, role, preferred_lang
       FROM brokers WHERE phone_normalized = $1 AND is_active = true LIMIT 1`,
      [phone]
    );
    const { broker, demo, limited } = await LoginCodes.verify(pool, { found: rows[0], phone, code: req.body.code, requestId: req.body.requestId, ip: req.ip });
    if (limited) return tooMany(page, req, res, limited);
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
      body: html`<div class="ui-card">
  ${Kit.pageHeading({ title: en ? `Hello ${broker.name}` : `أهلاً ${broker.name}` })}
  <p>${en ? "Tap to sign in to Wehdat Hub on this device (you stay signed in for 10 days)." : "دوس للدخول على وحدات هب من الجهاز ده (هتفضل مسجل 10 أيام)."}</p>
  <form method="post" action="/app/login/confirm">
    <input type="hidden" name="_csrf" value="${pre}">
    <input type="hidden" name="t" value="${req.query.t}">
    ${Kit.button({ type: "submit", label: en ? "Sign in" : "دخول" })}
  </form>
</div>`
    });
  });

  web.post("/login/confirm", S.noStore, async (req, res) => {
    res.set("Referrer-Policy", "no-referrer");
    if (!S.verifyPreToken(req)) return S.staleToken(req, res);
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
    const lang = who.preferred_lang === "en" ? "en" : "ar";
    logOperation(pool, { agency_id: who.agency_id, broker_id: who.id, operation_type: "web_logout", metadata: { ip: req.ip } });
    await WebAuth.revokeSession(pool, req.sid);
    S.clearSessionCookie(res);
    res.cookie("aq_lang", lang, { path: "/app", maxAge: 365 * 24 * 3600 * 1000, sameSite: "lax", secure: Boolean(getConfig().isProd), httpOnly: true });
    return res.redirect(303, `/app/login?lang=${lang}`);
  });

  // "Sign out of all devices" (Settings): every session, phone and browser of this person, this one included.
  web.post("/logout-all", S.noStore, S.requireBroker, S.verifyCsrf, async (req, res) => {
    const who = req.session.broker.test_real || req.session.broker;
    const lang = who.preferred_lang === "en" ? "en" : "ar";
    await WebAuth.revokeAllSessions(pool, who.id);
    logOperation(pool, { agency_id: who.agency_id, broker_id: who.id, operation_type: "web_logout_all", metadata: { ip: req.ip } });
    S.clearSessionCookie(res);
    res.cookie("aq_lang", lang, { path: "/app", maxAge: 365 * 24 * 3600 * 1000, sameSite: "lax", secure: Boolean(getConfig().isProd), httpOnly: true });
    return res.redirect(303, `/app/login?lang=${lang}`);
  });
}

module.exports = { register, loginForm };
