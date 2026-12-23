// web/routes/accountDeletion.js — Deleting your own account.
// Private (/app/settings/delete-account): what happens, then the person types the confirm word (services/accountDeletion.js).
// Public (/delete-account): the page Google Play's Data safety form links to: how to ask from the app, the website or by
// email, what is deleted and what the agency keeps. Static text only: no data is read.
"use strict";

const Kit = require("../views/kit");

const AccountDeletion = require("../../services/accountDeletion");
const { BRAND } = require("../../domain/brand");
const { securityHeaders } = require("../security");
const { html, layout } = require("../html");
const Session = require("../session");
const { searchHead } = require("./legal");
const { L } = require("../../lib/copy");

const CONTACT = require("../../config").getConfig().supportEmail;
const SUBJECT = { ar: "طلب حذف الحساب - وحدات هَب", en: "Account Deletion Request - WehdatHub" };
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const mailto = (lang) => `mailto:${CONTACT}?subject=${encodeURIComponent(SUBJECT[lang])}`;

/** What deleting does, for a member or for the agency owner (the same words on the private and the public page). */
function whatHappens(lang, scope) {
  return scope === "agency"
    ? html`<ul>
  <li>${L(lang, "إنت مالك الشركة، فالطلب ده لحذف الشركة كلها: حسابك وحسابات فريقك والوحدات والعملاء والصفقات.", "You are the agency owner, so this asks us to delete the whole agency: your account, your team's accounts, and the units, clients and deals.")}</li>
  <li>${L(lang, "مفيش حاجة بتتمسح دلوقتي. هنكلمك على رقم موبايلك نأكد الطلب، وبعد التأكيد بنمسح كل حاجة خلال ٣٠ يوم.", "Nothing is deleted right away. We contact you on your mobile number to confirm, and once you confirm we delete everything within 30 days.")}</li>
  <li>${L(lang, "لو عايز تحتفظ بنسخة، صدّر الوحدات والعملاء قبل التأكيد.", "If you want a copy, export your units and clients before you confirm.")}</li>
</ul>`
    : html`<ul>
  <li>${L(lang, "حسابك بيتقفل فورًا: بتخرج من كل الأجهزة والتنبيهات بتقف.", "Your account is closed at once: you are signed out on every device and alerts stop.")}</li>
  <li>${L(lang, "بنمسح بيانات حسابك (الاسم والموبايل والجلسات والأجهزة) خلال ٣٠ يوم .", "We delete your account data (name, mobile, sessions and devices) within 30 days.")}</li>
  <li>${L(lang, "الوحدات والعملاء والصفقات ملك الشركة وبتفضل معاها. الليدز بتاعتك بتروح للمديرين.", "Units, clients and deals belong to your agency and stay with it. Your leads go to your managers.")}</li>
</ul>`;
}

function confirmForm(lang, scope, error) {
  return html`<p class="muted"><a href="/app/settings#delete-account">${L(lang, "الإعدادات · الحساب والأمان", "Settings · Account security")}</a></p>
${Kit.pageHeading({ title: L(lang, "حذف الحساب", "Delete account"), glyph: "trash" })}
<section class="ui-card stack" data-delete-account="${scope}">
  ${whatHappens(lang, scope)}
  ${error ? Kit.notice({ tone: "bad", text: error }) : ""}
  <form method="post" action="/app/settings/delete-account" class="stack">
    <label>${L(lang, "اكتب «حذف» أو DELETE للتأكيد", "Type DELETE (or حذف) to confirm")}
      <input name="confirm" autocomplete="off" required>
    </label>
    <div class="row">
      ${Kit.button({ label: scope === "agency" ? L(lang, "اطلب حذف الشركة", "Request agency deletion") : L(lang, "احذف حسابي", "Delete my account"), danger: true })}
      ${Kit.button({ href: "/app/settings", label: L(lang, "إلغاء", "Cancel"), variant: "quiet" })}
    </div>
  </form>
</section>`;
}

function register(web, { pool, page }) {
  web.get("/settings/delete-account", (req, res) => {
    const lang = langOf(req);
    const scope = AccountDeletion.scopeOf(req.session.broker);
    return page(req, res, { title: L(lang, "حذف الحساب", "Delete account"), nav: "settings", body: confirmForm(lang, scope) });
  });

  web.post("/settings/delete-account", async (req, res) => {
    const lang = langOf(req);
    const broker = req.session.broker;
    const title = L(lang, "حذف الحساب", "Delete account");
    const scope = AccountDeletion.scopeOf(broker);
    const out = await AccountDeletion.requestDeletion(pool, broker, { source: "web", confirm: req.body?.confirm });
    if (out.error === "confirm") return page(req, res, { title, nav: "settings", body: confirmForm(lang, scope, L(lang, "اكتب كلمة التأكيد زي ما هي.", "Type the confirm word exactly.")) }, 400);
    if (out.error === "acting") return page(req, res, { title, body: Kit.notice({ tone: "bad", text: L(lang, "مينفعش وإنت بتجرب بحساب حد تاني.", "Not while acting as someone else.") }) }, 403);
    if (out.error) return page(req, res, { title, body: Kit.notice({ tone: "bad", text: html`${L(lang, "مقدرناش نسجل الطلب. ابعتلنا على ", "We could not record the request. Email ")}<a href="${mailto(lang)}">${CONTACT}</a>` }) }, 500);
    if (out.scope === "account") {
      Session.clearSessionCookie(res);
      return res.redirect(303, `/delete-account?lang=${lang}&done=account`);
    }
    return page(req, res, {
      title,
      nav: "settings",
      body: Kit.notice({
        tone: "ok",
        title: L(lang, "وصلنا طلب حذف الشركة", "We received your agency deletion request"),
        text: L(lang, "هنكلمك على رقم موبايلك نأكد قبل ما نمسح أي حاجة.", "We will contact you on your mobile number to confirm before anything is deleted."),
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
    res.set("Cache-Control", done ? "no-store" : "public, max-age=3600");
    const body = html`<nav class="top lp-top"><span class="brand">${lang === "en" ? BRAND.name : "وحدات هب"}</span><a class="logout" href="/delete-account?lang=${other}" hreflang="${other}">${other === "en" ? "English" : "العربية"}</a></nav>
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
  <h2>${L(lang, "لو إنت مالك الشركة", "If you own the agency")}</h2>
  ${whatHappens(lang, "agency")}
  <h2>${L(lang, "اللي بيتحفظ", "What we keep")}</h2>
  <ul>
    <li>${L(lang, "نسخ الباك أب بتتمسح لوحدها خلال ٣٠ يوم.", "Backup copies expire on their own within 30 days.")}</li>
    <li>${L(lang, "إحصاءات مجمّعة من غير أي اسم أو رقم.", "Aggregate statistics with no name or number in them.")}</li>
  </ul>
  <p><a href="/privacy?lang=${lang}">${L(lang, "سياسة الخصوصية", "Privacy Policy")}</a></p>
</article>`;
    return res
      .status(200)
      .type("html")
      .send(String(layout({ assets: assets.url, lang, title, robots: "index, follow", scripts: false, manifest: false, head: searchHead("/delete-account", lang, L(lang, "إزاي تطلب حذف حسابك وبياناتك من وحدات هب، وإيه اللي بيتمسح.", "How to delete your WehdatHub account and data, and what is removed.")), body })));
  });
}

module.exports = { register, mountPublic, whatHappens };
