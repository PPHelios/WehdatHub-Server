// web/routes/signup.js — /app/signup is the install-the-app page: sign-up itself happens in the app (POST /api/v1/auth/signup).
// Store links come from APP_ANDROID_URL / APP_IOS_URL (config.appInstall); unset = "coming soon". The visitor's device decides
// which card comes first; the QR code (server-side SVG of the store URL) is shown on desktop only (CSS). ?ref= shows the invite code.
"use strict";

const Kit = require("../views/kit");

const Signup = require("../../services/signup");
const Referrals = require("../../services/referrals");
const Qr = require("../../lib/qr");
const { getConfig } = require("../../config");
const { html, raw } = require("../html");

const { L } = require("../../lib/copy");

function closedPage(lang) {
  return html`<div class="card auth"><h1>${L(lang, "التسجيل مقفول دلوقتي", "Sign-up is closed for now")}</h1>
<p>${L(lang, "سيب بياناتك في فورم «احجز عرض مباشر» وهنكلمك.", "Leave your details in the \"Book a live demo\" form and we'll call you.")}</p>
<p>${Kit.button({ href: `/?lang=${lang}#try`, label: L(lang, "احجز عرض مباشر", "Book a live demo") })}</p></div>`;
}

const hostOf = (url) => new URL(url).hostname;
function buttonLabel(lang, os, url) {
  const host = hostOf(url);
  if (os === "android") return host === "play.google.com" ? "Google Play" : L(lang, "نزّل الـ APK", "Download APK");
  return host === "apps.apple.com" ? "App Store" : "TestFlight";
}

function card(lang, os, url, withQr) {
  const name = os === "android" ? L(lang, "أندرويد", "Android") : L(lang, "آيفون", "iPhone");
  return html`<section class="ui-card" data-install="${os}">
  <h2>${name}</h2>
  <a class="ui-btn" href="${url}" rel="noopener" data-store="${os}">${buttonLabel(lang, os, url)}</a>
  ${withQr ? html`<figure class="ui-qr-wrap" data-qr>${raw(Qr.toSvg(url, name))}<figcaption>${L(lang, "صوّر الكود بموبايلك", "Scan with your phone")}</figcaption></figure>` : ""}
</section>`;
}

function installPage(lang, { android, ios, ref, platform }) {
  const cards = [["android", android], ["ios", ios]].filter(([, url]) => url).sort(([a], [b]) => (b === platform) - (a === platform));
  return html`<div class="ui-install">
  <div class="card auth stack">
    <h1>${L(lang, "نزّل التطبيق وابدأ تجربتك", "Get the app and start your trial")}</h1>
    <p class="muted">${L(lang, "التسجيل بيتم من التطبيق.", "Sign-up happens in the app.")}</p>
    <ol>
      <li>${L(lang, "نزّل التطبيق", "Download the app")}</li>
      <li>${L(lang, "دوس «ابدأ تجربة مجانية»", "Tap \"Start free trial\"")}</li>
      <li>${L(lang, "أكّد رقمك على تيليجرام", "Confirm your number on Telegram")}</li>
    </ol>
    ${ref ? html`<p>🎁 ${L(lang, "كود الدعوة بتاعك:", "Your invite code:")} <b dir="ltr">${ref}</b>. ${L(lang, "اكتبه وإنت بتسجل في التطبيق.", "Type it when you sign up in the app.")}</p>` : ""}
  </div>
  ${cards.length
    ? html`<div class="ui-grid">${cards.map(([os, url]) => card(lang, os, url, platform === "desktop"))}</div>`
    : html`<p class="card notice">${L(lang, "التطبيق جاي قريب.", "The app is coming soon.")} <a href="/?lang=${lang}#try">${L(lang, "احجز عرض مباشر", "Book a live demo")}</a></p>`}
</div>`;
}

function register(web, { pool, page }) {
  const title = (lang) => L(lang, "نزّل التطبيق", "Get the app");

  // The old web form is gone: a stale POST gets a clean 404, not the login 401.
  web.post("/signup", (_req, res) => res.sendStatus(404));

  web.get("/signup", async (req, res) => {
    const lang = req.lang;
    const { enabled, tiers } = await Signup.trialSettings(pool);
    if (!enabled || !Object.values(tiers).some((tier) => tier.enabled)) return page(req, res, { title: title(lang), langSwitch: true, body: closedPage(lang) });
    const ua = req.get("user-agent") || "";
    const platform = /Android/i.test(ua) ? "android" : /iPhone|iPad|iPod/i.test(ua) ? "ios" : "desktop";
    res.set("Vary", "User-Agent");
    return page(req, res, { title: title(lang), langSwitch: true, body: installPage(lang, { ...getConfig().appInstall, ref: Referrals.normalize(req.query.ref), platform }) });
  });
}

module.exports = { register };
