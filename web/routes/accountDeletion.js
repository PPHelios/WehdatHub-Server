// web/routes/accountDeletion.js — Deleting your own account.
// Private (/app/settings/delete-account): what happens, then the person types the confirm word (services/accountDeletion.js).
// Public (/delete-account): the page Google Play's Data safety form links to: how to ask from the app, the website or by
// email, what is deleted and what the agency keeps. Static text only: no data is read.
"use strict";

const AppBare = require("../appBare");
const Kit = require("../views/kit");

const AccountDeletion = require("../../services/accountDeletion");
const { BRAND } = require("../../domain/brand");
const { securityHeaders } = require("../security");
const { html, layout } = require("../html");
const Session = require("../session");
const { searchHead } = require("./legal");
const { L } = require("../../lib/copy");

const CONTACT = require("../../config").getConfig().supportEmail;
const SUBJECT = { ar: "طلب حذف الحساب - وحدات هب", en: "Account Deletion Request - Wehdat Hub" };
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const mailto = (lang) => `mailto:${CONTACT}?subject=${encodeURIComponent(SUBJECT[lang])}`;

/** What deleting does: a member, a one-person account or the owner of an agency with a team (the same words on the private and the public page). */
function whatHappens(lang, scope) {
  const closed = html`<li>${L(lang, "حسابك بيتقفل فورًا: بتخرج من كل الأجهزة والتنبيهات بتقف.", "Your account is closed at once: you are signed out on every device and alerts stop.")}</li>`;
  if (scope === "agency") return html`<ul>
  <li>${L(lang, "إنت مالك الشركة، فالطلب ده لحذف الشركة كلها: حسابك وحسابات فريقك والوحدات والعملاء والصفقات.", "You are the agency owner, so this deletes the whole agency: your account, your team's accounts, and the units, clients and deals.")}</li>
  <li>${L(lang, "بنبعتلك كود على تيليجرام، ولما تكتبه الطلب بيتأكد. من غير مكالمة. بعدها بنمسح كل حاجة خلال ٣٠ يوم.", "We send you a code on Telegram; typing it confirms the request, with no call. We then delete everything within 30 days.")}</li>
  <li>${L(lang, "لو عايز تحتفظ بنسخة، صدّر الوحدات والعملاء قبل التأكيد.", "If you want a copy, export your units and clients before you confirm.")}</li>
</ul>`;
  if (scope === "solo") return html`<ul>
  ${closed}
  <li>${L(lang, "بنمسح كل بياناتك خلال ٣٠ يوم: الاسم والموبايل والوحدات والعملاء والصفقات.", "We delete all your data within 30 days: name, mobile, units, clients and deals.")}</li>
  <li>${L(lang, "لو عايز تحتفظ بنسخة، صدّر الوحدات والعملاء قبل الحذف.", "If you want a copy, export your units and clients before you delete.")}</li>
</ul>`;
  return html`<ul>
  ${closed}
  <li>${L(lang, "بنمسح بيانات حسابك (الاسم والموبايل والجلسات والأجهزة) خلال ٣٠ يوم .", "We delete your account data (name, mobile, sessions and devices) within 30 days.")}</li>
  <li>${L(lang, "الوحدات والعملاء والصفقات ملك الشركة وبتفضل معاها. الليدز بتاعتك بتروح للمديرين.", "Units, clients and deals belong to your agency and stay with it. Your leads go to your managers.")}</li>
</ul>`;
}

const emailInstead = (lang) => html` <a href="${mailto(lang)}">${CONTACT}</a>`;

function storeWarning(lang, storeProvider) {
  if (!storeProvider) return "";
  const storeName = storeProvider === "play_store" ? "Google Play" : "App Store";
  return Kit.notice({
    tone: "warn",
    text: L(
      lang,
      `تنبيه مهم: عندك اشتراك نشط في ${storeName}. حذف الحساب مش هيلغي الاشتراك تلقائيًا — لازم تلغيه من إعدادات المتجر عشان متتحاسبش تاني.`,
      `Important: You have an active ${storeName} subscription. Deleting your account does not cancel it automatically — cancel it in your store settings to stop future charges.`
    )
  });
}

/** requestId: the code was sent, so the form asks for it (the owner of an agency with a team only). */
function confirmForm(lang, scope, { error = null, requestId = null, storeProvider = null } = {}) {
  const needsCode = scope === "agency";
  return html`<p class="muted"><a href="/app/settings#delete-account">${L(lang, "الإعدادات · الحساب والأمان", "Settings · Account security")}</a></p>
${Kit.pageHeading({ title: L(lang, "حذف الحساب", "Delete account"), glyph: "trash" })}
<section class="ui-card stack" data-delete-account="${scope}">
  ${whatHappens(lang, scope)}
  ${storeWarning(lang, storeProvider)}
  ${error ? Kit.notice({ tone: "bad", text: error }) : ""}
  ${requestId && !error ? Kit.notice({ tone: "ok", text: L(lang, "بعتنالك الكود على تيليجرام. صالح 5 دقايق.", "We sent you the code on Telegram. It works for 5 minutes.") }) : ""}
  <form method="post" action="/app/settings/delete-account" class="stack">
    ${needsCode && !requestId ? html`<input type="hidden" name="step" value="code">` : html`${needsCode ? html`<input type="hidden" name="requestId" value="${requestId}">
    <label>${L(lang, "الكود (6 أرقام)", "Code (6 digits)")} <input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9٠-٩]{6}" maxlength="6" required dir="ltr"></label>` : ""}
    <label>${L(lang, "اكتب «حذف» أو DELETE للتأكيد", "Type DELETE (or حذف) to confirm")}
      <input name="confirm" autocomplete="off" required>
    </label>`}
    <div class="row">
      ${Kit.button({ label: !needsCode ? L(lang, "احذف حسابي", "Delete my account") : requestId ? L(lang, "احذف الشركة", "Delete the agency") : L(lang, "ابعتلي كود التأكيد", "Send me the code"), danger: true })}
      ${Kit.button({ href: "/app/settings", label: L(lang, "إلغاء", "Cancel"), variant: "quiet" })}
    </div>
  </form>
</section>`;
}

function register(web, { pool, page }) {
  web.get("/settings/delete-account", async (req, res) => {
    const lang = langOf(req);
    const scope = await AccountDeletion.scopeOf(pool, req.session.broker);
    const storeProvider = await AccountDeletion.activeStoreProvider(pool, req.session.broker.agency_id);
    return page(req, res, { title: L(lang, "حذف الحساب", "Delete account"), nav: "settings", body: confirmForm(lang, scope, { storeProvider }) });
  });

  web.post("/settings/delete-account", async (req, res) => {
    const lang = langOf(req);
    const broker = req.session.broker;
    const title = L(lang, "حذف الحساب", "Delete account");
    const scope = await AccountDeletion.scopeOf(pool, broker);
    const storeProvider = await AccountDeletion.activeStoreProvider(pool, broker.agency_id);
    const form = (opts, status = 200) => page(req, res, { title, nav: "settings", body: confirmForm(lang, scope, { storeProvider, ...opts }) }, status);
    const typed = String(req.body?.requestId || "").slice(0, 100) || null;
    const wantsCode = req.body?.step === "code" || (scope === "agency" && !req.body?.code);
    const out = wantsCode
      ? await AccountDeletion.sendCode(pool, broker, { ip: req.ip })
      : await AccountDeletion.requestDeletion(pool, broker, { source: "web", confirm: req.body?.confirm, code: req.body?.code, requestId: typed });
    if (wantsCode && out.ok) return form({ requestId: out.requestId });
    if (out.error === "confirm") return form({ requestId: typed, error: L(lang, "اكتب كلمة التأكيد زي ما هي.", "Type the confirm word exactly.") }, 400);
    if (out.error === "invalid_code") return form({ requestId: typed, error: L(lang, "الكود مش صح أو انتهى. راجعه، أو ارجع واطلب كود جديد.", "That code is wrong or expired. Check it, or go back and ask for a new one.") }, 422);
    if (out.error === "too_many") return form({ error: L(lang, "محاولات كتير. استنى شوية وحاول تاني.", "Too many attempts. Wait a little and try again.") }, 429);
    if (out.error === "code_not_sent") return form({ error: html`${L(lang, "معرفناش نبعتلك الكود. وصّل تيليجرام من الإعدادات وجرّب تاني، أو ابعتلنا على", "We couldn't send you the code. Connect Telegram in Settings and try again, or email")}${emailInstead(lang)}` }, 503);
    if (out.error === "changed" || out.error === "not_needed") return form({}, 409); // somebody joined or left meanwhile: the form says what applies now
    if (out.error === "acting") return page(req, res, { title, body: Kit.notice({ tone: "bad", text: L(lang, "مينفعش وإنت بتجرب بحساب حد تاني.", "Not while acting as someone else.") }) }, 403);
    if (out.error) return page(req, res, { title, body: Kit.notice({ tone: "bad", text: html`${L(lang, "مقدرناش نسجل الطلب. ابعتلنا على", "We could not record the request. Email")}${emailInstead(lang)}` }) }, 500);
    if (out.scope !== "agency") {
      Session.clearSessionCookie(res);
      return res.redirect(303, `/delete-account?lang=${lang}&done=account`);
    }
    return page(req, res, {
      title,
      nav: "settings",
      body: Kit.notice({
        tone: "ok",
        title: L(lang, "طلب حذف الشركة اتأكد", "Your agency deletion is confirmed"),
        text: L(lang, "هنمسح كل بيانات الشركة خلال ٣٠ يوم. مش محتاج تعمل حاجة تانية.", "We will delete all the agency's data within 30 days. You don't need to do anything else."),
        action: Kit.button({ href: "/app/settings#delete-account", label: L(lang, "ارجع للحساب والأمان", "Back to Account security"), variant: "quiet", size: "sm" })
      })
    });
  });
}

/** The public page (no sign-in): how to delete an account, for Google Play's Data safety form and the App Store listing. */
function mountPublic(app, { assets }) {
  app.get("/delete-account", securityHeaders, (req, res) => {
    const lang = req.query.lang === "en" ? "en" : "ar";
    const other = lang === "en" ? "ar" : "en";
    const done = req.query.done === "account";
    const title = L(lang, "حذف الحساب", "Delete your account");
    const fromApp = AppBare.fromApp(req);
    const appQ = fromApp ? "&app=1" : "";
    res.set("Cache-Control", done || fromApp ? "private, no-store" : "public, max-age=3600");
    if (!done && !fromApp) res.vary("Referer");
    const { brandLink, brandStatic, themeToggle } = require("../html");
    const body = html`<nav class="top lp-top">${fromApp ? brandStatic(lang) : brandLink(`/?lang=${lang}`, lang, { label: true })}<a class="logout" href="/delete-account?lang=${other}${appQ}" data-lang-switch hreflang="${other}">${other === "en" ? "English" : "العربية"}</a>${themeToggle(lang)}</nav>
<article class="ui-card stack privacy reading-page" data-delete-account-page>
  ${Kit.pageHeading({ title: `${title} · ${BRAND.name}` })}
  ${done ? Kit.notice({ tone: "ok", text: L(lang, "حسابك اتقفل ووصلنا طلب الحذف. هنمسح بياناتك خلال ٣٠ يوم .", "Your account is closed and we received your deletion request. We will delete your data within 30 days.") }) : ""}
  <h2>${L(lang, "إزاي تطلب الحذف", "How to ask")}</h2>
  <ol>
    <li>${L(lang, "من التطبيق (أندرويد أو آيفون): الإعدادات ← إعدادات التطبيق ← «حذف الحساب».", "In the app (Android or iPhone): Settings → App settings → \"Delete account\".")}</li>
    <li>${L(lang, "من الموقع: سجّل دخول ← الإعدادات ← «حذف الحساب».", "On the website: sign in → Settings → \"Delete account\".")} <a href="/app/settings/delete-account">${L(lang, "افتح", "Open")}</a></li>
    <li>${L(lang, "أو ابعت إيميل من الإيميل المسجل على حسابك، واكتب اسمك ورقمك المسجل واسم الشركة:", "Or email us from your account's address, with your name, registered mobile and agency name:")} <a href="${mailto(lang)}">${CONTACT}</a></li>
  </ol>
  <h2>${L(lang, "لو إنت عضو في شركة (بروكر، مدير، مدخل بيانات)", "If you are a member of an agency (broker, manager, data entry)")}</h2>
  ${whatHappens(lang, "account")}
  <h2>${L(lang, "لو بتشتغل لوحدك", "If you work on your own")}</h2>
  ${whatHappens(lang, "solo")}
  <h2>${L(lang, "لو إنت مالك شركة فيها فريق", "If you own the agency and have a team")}</h2>
  ${whatHappens(lang, "agency")}
  <h2>${L(lang, "اللي بيتحفظ", "What we keep")}</h2>
  <ul>
    <li>${L(lang, "نسخ الباك أب بتتمسح لوحدها خلال ٣٠ يوم.", "Backup copies expire on their own within 30 days.")}</li>
    <li>${L(lang, "إحصاءات مجمّعة من غير أي اسم أو رقم.", "Aggregate statistics with no name or number in them.")}</li>
  </ul>
  <p><a href="/privacy?lang=${lang}${appQ}">${L(lang, "سياسة الخصوصية", "Privacy Policy")}</a></p>
</article>`;
    return res
      .status(200)
      .type("html")
      .send(((out) => (fromApp ? AppBare.bare(out) : out))(String(layout({ assets: assets.url, lang, title, robots: "index, follow", scripts: false, manifest: false, theme: true, head: searchHead("/delete-account", lang, L(lang, "إزاي تطلب حذف حسابك وبياناتك من وحدات هب، وإيه اللي بيتمسح.", "How to delete your Wehdat Hub account and data, and what is removed.")), body }))));
  });
}

module.exports = { register, mountPublic, whatHappens };
