// web/routes/signup.js — /app/signup is the install-the-app page: sign-up itself happens in the app (POST /api/v1/auth/signup).
// Store links come from APP_ANDROID_URL / APP_IOS_URL (config.appInstall); unset = "coming soon". The visitor's device decides
// which card comes first; the QR code (server-side SVG of the store URL) is shown on desktop only (CSS). ?ref= shows the invite code.
"use strict";

const express = require("express");
const Kit = require("../views/kit");

const Signup = require("../../services/signup");
const Referrals = require("../../services/referrals");
const Qr = require("../../lib/qr");
const UsageLog = require("../../lib/usageLog");
const { getConfig } = require("../../config");
const { html, raw } = require("../html");
const { publicSecurityHeaders } = require("../security");
const { icon } = require("../icons");

const { L } = require("../../lib/copy");

function closedPage(lang) {
  return html`<div class="ui-card auth">${Kit.pageHeading({ title: L(lang, "التسجيل مقفول دلوقتي", "Sign-up is closed for now") })}
<p>${L(lang, "سيب بياناتك في فورم «احجز عرض توضيحي» وهنكلمك.", "Leave your details in the \"Book a live demo\" form and we'll call you.")}</p>
<p>${Kit.button({ href: `/?lang=${lang}#book`, label: L(lang, "احجز عرض توضيحي", "Book a demo") })}</p></div>`;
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
  ${Kit.button({ href: url, label: buttonLabel(lang, os, url), data: { store: os }, attrs: { rel: "noopener" } })}
  ${withQr ? html`<figure class="ui-qr-wrap" data-qr>${raw(Qr.toSvg(url, name))}<figcaption>${L(lang, "صوّر الكود بموبايلك", "Scan with your phone")}</figcaption></figure>` : ""}
</section>`;
}

const num = (n) => Number(n).toLocaleString("en-US");

function trialTierCard(lang, key, tier) {
  const isTeam = key === "team";
  return html`<section class="ui-card stack" data-trial-tier="${key}">
  <h2>${isTeam ? L(lang, "لو معاك فريق", "With a team") : L(lang, "لو شغال لوحدك", "Working solo")}</h2>
  <ul>
    <li><strong>${num(tier.days)}</strong> ${L(lang, "يوم مجانًا", "days free")}</li>
    <li>${tier.seats === 1 ? L(lang, "حساب واحد", "1 user") : L(lang, `لحد ${num(tier.seats)} مستخدمين`, `Up to ${num(tier.seats)} users`)}</li>
    <li>${L(lang, `${num(tier.units)} وحدة`, `${num(tier.units)} units`)}</li>
    <li>${L(lang, `${num(tier.credits)} رصيد ذكاء اصطناعي طول التجربة`, `${num(tier.credits)} AI credits for the trial`)}</li>
  </ul>
</section>`;
}

const confirmStep = (lang, ch) =>
  ch.whatsapp && ch.telegram
    ? L(lang, "بواتساب أو تيليجرام، اللي يريحك.", "On WhatsApp or Telegram, whichever you prefer.")
    : ch.whatsapp
      ? L(lang, "برسالة واتساب واحدة.", "With one WhatsApp message.")
      : L(lang, "على تيليجرام. لو مش عندك، نزّله الأول.", "On Telegram. If you don't have it, install it first.");

function pausedPage(lang) {
  return html`<div class="ui-card auth">${Kit.pageHeading({ title: L(lang, "التسجيل واقف مؤقتًا", "Sign-up is paused"), description: L(lang, "جرّب تاني كمان شوية.", "Please try again soon.") })}</div>`;
}

// The link in the WhatsApp and Telegram sign-up messages: opens the app, or the store when it isn't on this phone.
function openPage(lang) {
  return html`<div class="ui-card auth stack">${Kit.pageHeading({ title: L(lang, "ارجع للتطبيق", "Back to the app"), description: L(lang, "افتح وحدات هب واكتب الكود اللي وصلك.", "Open Wehdat Hub and type the code you received.") })}
${Kit.button({ href: "wehdathub://open", label: L(lang, "افتح التطبيق", "Open the app") })}
${Kit.button({ href: "/app/signup", variant: "quiet", label: L(lang, "التطبيق مش عندي", "I don't have the app") })}</div>`;
}

function installPage(lang, { android, ios, ref, platform, tiers, ch }) {
  const cards = [["android", android], ["ios", ios]].filter(([, url]) => url).sort(([a], [b]) => (b === platform) - (a === platform));
  const matchedCard = cards[0] || null; // both stores or none (config.appInstall); the visitor's own comes first
  const openTiers = [["solo", tiers.solo], ["team", tiers.team]].filter(([, t]) => t && t.enabled);
  return html`<div class="ui-install stack">
  <div class="ui-card auth stack">
    ${Kit.pageHeading({ title: L(lang, "جرّب وحدات هب مجانًا", "Try Wehdat Hub free") })}
    <p class="muted">${L(lang, "نظّم وحداتك وعملاءك ومتابعاتك من مكان واحد. ابدأ من غير فيزا أو أي التزام.", "Organize your units, leads and follow-ups in one place. Start with no credit card and no commitment.")}</p>
    ${matchedCard
      ? html`<div class="row" data-hero-download>
      ${Kit.button({ href: platform === "desktop" ? "#install" : matchedCard[1], label: platform === "desktop" ? L(lang, "نزّل التطبيق وابدأ تجربتك", "Download the app to start") : L(lang, `نزّل من ${buttonLabel(lang, matchedCard[0], matchedCard[1])}`, `Get it on ${buttonLabel(lang, matchedCard[0], matchedCard[1])}`), data: platform === "desktop" ? {} : { store: matchedCard[0] }, attrs: platform === "desktop" ? {} : { rel: "noopener" } })}
      ${Kit.button({ href: "/app/login?next=%2Fapp%2Fbilling", variant: "quiet", label: L(lang, "تسجيل الدخول", "Sign in") })}
    </div>`
      : ""}
    ${Kit.notice({ tone: "info", text: html`<strong data-web-price>${L(lang, "أفضل سعر مباشرة من الموقع (من غير رسوم المتاجر).", "Best price directly on web (no app store fees).")}</strong> ${L(lang, "جرّب في التطبيق، ولما تحب تشترك ادفع من حسابك على الموقع.", "Try it in the app, then subscribe from your account on this website.")}` })}
    ${ref ? html`<p data-copy-scope>${icon("gift", 16)} ${L(lang, "كود الدعوة بتاعك:", "Your invite code:")} <b dir="ltr" data-copy-src>${ref}</b> ${Kit.button({ type: "button", variant: "quiet", size: "sm", label: L(lang, "انسخ", "Copy"), data: { copy: "self" } })} ${L(lang, "الصقه وإنت بتسجل في التطبيق.", "Paste it when you sign up in the app.")}</p>` : ""}
  </div>
  ${openTiers.length ? html`<div class="ui-grid" data-trial-tiers>${openTiers.map(([key, tier]) => trialTierCard(lang, key, tier))}</div>` : ""}
  <div class="ui-card stack">
    <h2>${L(lang, "ابدأ في ٣ خطوات", "Start in 3 steps")}</h2>
    <ol class="stack">
      <li><strong>${L(lang, "نزّل التطبيق", "Download the app")}</strong></li>
      <li><strong>${L(lang, "اختار تجربة مجانية", "Tap \"Start free trial\"")}</strong> — ${L(lang, "سجّل اسمك ورقم موبايلك واختار لو شغال لوحدك أو معاك فريق.", "Enter your name and mobile number and pick solo or team.")}</li>
      <li><strong>${L(lang, "أكّد رقمك وابدأ", "Confirm your number and start")}</strong> — ${confirmStep(lang, ch)}</li>
    </ol>
  </div>
  ${cards.length
    ? html`<div class="ui-grid" id="install">${cards.map(([os, url]) => card(lang, os, url, platform === "desktop"))}</div>`
    : Kit.notice({ tone: "info", text: html`${L(lang, "التطبيق جاي قريب.", "The app is coming soon.")} <a href="/?lang=${lang}#book">${L(lang, "احجز عرض توضيحي", "Book a demo")}</a>` })}
  <section class="ui-card stack" data-after-trial>
    <h2>${L(lang, "بعد التجربة إيه اللي هيحصل؟", "What happens after the trial?")}</h2>
    <p class="muted">${L(lang, "لو حابب تكمّل، اختار الباقة المناسبة ليك من حسابك على الموقع. مفيش تجديد تلقائي أو خصم من غير موافقتك، وبياناتك مش بتتمسح.", "If you want to continue, choose a plan from your account on the website. There is no auto-renewal or surprise charge, and your data is never deleted.")}</p>
    <div class="row">
      ${Kit.button({ href: `/?lang=${lang}#plans`, variant: "quiet", label: L(lang, "شوف الباقات والأسعار", "See plans & pricing") })}
      ${Kit.button({ href: "/app/login?next=%2Fapp%2Fbilling", label: L(lang, "عندك حساب؟ تسجيل الدخول وإدارة الاشتراك", "Already have an account? Sign in & manage billing") })}
    </div>
  </section>
  <section class="ui-card stack" data-trial-faq>
    <h2>${L(lang, "أسئلة سريعة", "Quick FAQs")}</h2>
    <details><summary>${L(lang, "يعني إيه رصيد الذكاء الاصطناعي؟", "What are AI credits?")}</summary><p class="muted">${L(lang, "الرصيد بتستخدمه لما تطلب من الذكاء الاصطناعي يساعدك، زي إنه يحوّل فويس أو وصف مكتوب لبيانات وحدة. كل عملية ليها تكلفة تقدر تشوفها من صفحة الاستهلاك.", "Credits are used when AI helps you, like turning a voice note or text message into a unit listing. Each action's cost is listed on your Usage page.")}</p></details>
    <details><summary>${L(lang, "لو الرصيد خلص، الحساب هيقف؟", "Does my account stop if credits run out?")}</summary><p class="muted">${L(lang, "لأ، طول ما اشتراكك أو تجربتك شغّالة تقدر تضيف وحدات يدوي، وتبحث وتتابع عملاءك. ولو محتاج ذكاء اصطناعي تقدر تشحن رصيد إضافي من الموقع.", "No. While your plan or trial is active you can still add units manually, search and follow up with leads. You can buy extra AI credits anytime from the website.")}</p></details>
    <details><summary>${L(lang, "رصيد التجربة بيتجدد كل شهر؟", "Do trial credits reset monthly?")}</summary><p class="muted">${L(lang, "لأ، رصيد التجربة متاح مرة واحدة طول فترة التجربة. أما الباقات المدفوعة فليها رصيد شهري حسب الباقة.", "No, trial credits are one pool for the entire trial. Paid plans include a monthly credit pool.")}</p></details>
  </section>
</div>`;
}

function register(web, { pool, page, assets }) {
  const title = (lang) => L(lang, "نزّل التطبيق وابدأ تجربتك", "Get the app & start your trial");

  // The old web form is gone: a stale POST gets a clean 404, not the login 401.
  web.post("/signup", (_req, res) => res.sendStatus(404));

  // Public store-button click beacon from landing/tags.js; answers 204 immediately and logs asynchronously.
  const clickCap = new Map();
  web.post("/signup/click", express.json({ limit: "1kb" }), (req, res) => {
    const platform = req.body?.platform === "ios" ? "ios" : req.body?.platform === "android" ? "android" : null;
    if (platform && UsageLog.allowBeacon(clickCap, req.ip)) {
      UsageLog.recordQuiet(pool, { agencyId: null, brokerId: null, channel: "web", events: [{ event: "signup_install_click", ok: true, ms: null, meta: { platform } }] });
    }
    res.status(204).end();
  });

  web.get("/open", (req, res) => page(req, res, { title: L(req.lang, "افتح التطبيق", "Open the app"), langSwitch: true, body: openPage(req.lang) }));

  // The one /app page with ad tracking: visits and store-button clicks (web/static/landing/tags.js).
  web.get("/signup", publicSecurityHeaders, async (req, res) => {
    const lang = req.lang;
    const { enabled, tiers } = await Signup.trialSettings(pool);
    const closed = !enabled || !Object.values(tiers).some((tier) => tier.enabled);
    const show = (body, pageTitle = title(lang)) => page(req, res, { title: pageTitle, langSwitch: true, head: html`<script defer src="${assets.url("landing/tags.js")}"></script>`, body });
    if (closed) return show(closedPage(lang), L(lang, "التسجيل مقفول دلوقتي", "Sign-up is closed"));
    const cfg = getConfig();
    const ch = await require("../../services/signinChannels").channels(pool);
    if (!ch.any) return show(pausedPage(lang));
    const ua = req.get("user-agent") || "";
    const platform = /Android/i.test(ua) ? "android" : /iPhone|iPad|iPod/i.test(ua) ? "ios" : "desktop";
    res.on("finish", () => {
      if (res.statusCode < 400) {
        UsageLog.recordQuiet(pool, { agencyId: null, brokerId: null, channel: "web", events: [{ event: "signup_page_view", ok: true, ms: null, meta: { platform } }] });
      }
    });
    res.set("Vary", "User-Agent");
    return show(installPage(lang, { ...cfg.appInstall, ref: Referrals.normalize(req.query.ref), platform, tiers, ch }));
  });
}

module.exports = { register };
