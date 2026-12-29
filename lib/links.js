// lib/links.js — Every absolute link the app sends out (WhatsApp messages, OG tags, emails) is built here,
// from PUBLIC_BASE_URL through config.publicUrl. Pages inside the site use relative paths.
"use strict";

const { publicUrl } = require("../config");

const enc = encodeURIComponent;

function withQuery(path, query = {}) {
  const qs = Object.entries(query)
    .filter(([, v]) => v !== null && v !== undefined && v !== "")
    .map(([k, v]) => `${enc(k)}=${enc(v)}`)
    .join("&");
  return qs ? `${path}?${qs}` : path;
}

/** Origin of the site (scheme + host), e.g. for same-origin checks. */
function siteOrigin() {
  return new URL(publicUrl("/")).origin;
}

/** Absolute URL of a page in the broker web app (/app/...). */
function appUrl(path = "/", query = {}) {
  const p = String(path || "/").replace(/^\/+/, "");
  return publicUrl(withQuery(`/app/${p}`, query));
}

/** The lines that send a new customer to subscribe on the website. Only for messages outside the phone apps
 *  (Telegram, WhatsApp, email): the apps may not show or push them (App Store 3.1.1). */
function directPlanNote(lang) {
  const iphone = Boolean(require("../config").getConfig().appInstall.ios);
  return lang === "en"
    ? `Best price directly on web (no app store fees): ${appUrl("billing")}\nOnce you subscribe, sign in with the same number in ${iphone ? "the iPhone or Android app" : "the app"}.`
    : `أفضل سعر مباشرة من الموقع (من غير رسوم المتاجر): ${appUrl("billing")}\nبعد الاشتراك ادخل بنفس رقمك على ${iphone ? "تطبيق الآيفون أو الأندرويد" : "التطبيق"} على طول.`;
}

/** Magic-link login: opens a confirm page (GET), which signs in with a POST. */
function loginLinkUrl(token) {
  return appUrl("login/confirm", { t: token });
}

/** Web search with filters already applied ("refine and see all" from WhatsApp). */
function searchUrl(encodedFilters) {
  return appUrl("search", { f: encodedFilters });
}

/** Short redirect to a stored wa.me link ("📤 Send on WhatsApp" from Telegram when the link is too long). */
function waRedirectUrl(token) {
  return publicUrl(`/go/wa/${enc(token)}`);
}

/** Telegram's webhook for the bot (lib/tgSetup.js registers it). */
function telegramWebhookUrl() {
  return publicUrl("/telegram/webhook");
}

/** The quick guide and FAQ (open to everyone; the bot's help reply links it). */
function guideUrl(lang) {
  return appUrl("guide", { lang: lang === "en" ? "en" : null });
}

/** A unit inside the broker web app. */
function unitAppUrl(code) {
  return appUrl(`units/${enc(code)}`);
}

/** Public unit page for clients: /<agency-slug>/<unit-code>?s=<share-token>. */
function unitPageUrl(agencySlug, code, shareToken) {
  if (!agencySlug || !code || !shareToken) throw new Error("unitPageUrl needs an agency slug, a code and a share token");
  return publicUrl(withQuery(`/${enc(agencySlug)}/${enc(code)}`, { s: shareToken }));
}

/** 1200x630 social preview image for a shared unit page (cache-busted by v). */
function unitOgImageUrl(agencySlug, code, shareToken, lang = "ar", v = "") {
  if (!agencySlug || !code || !shareToken) throw new Error("unitOgImageUrl needs an agency slug, a code and a share token");
  return publicUrl(withQuery(`/${enc(agencySlug)}/${enc(code)}/og.jpg`, { s: shareToken, lang: lang === "en" ? "en" : "ar", v }));
}

/** 1200x630 social preview image for a payment offer link (cache-busted by v). */
function offerOgImageUrl(agencySlug, token, v = "") {
  return publicUrl(withQuery(`/${enc(agencySlug)}/offer/${enc(token)}/og.jpg`, { v }));
}

/** 1200x630 social preview image for a unit comparison link (cache-busted by v). */
function compareOgImageUrl(agencySlug, token, lang = "ar", v = "") {
  return publicUrl(withQuery(`/${enc(agencySlug)}/compare/${enc(token)}/og.jpg`, { lang: lang === "en" ? "en" : "ar", v }));
}

/** 1200x630 social preview image for a client viewing confirmation link. */
function viewingOgImageUrl(token, lang = "ar", v = "") {
  return appUrl(`v/${enc(token)}/og.jpg`, { lang: lang === "en" ? "en" : "ar", v });
}

/** 1200x630 social preview image for an owner availability confirmation link. */
function ownerOgImageUrl(agencySlug, token, lang = "ar", v = "") {
  return publicUrl(withQuery(`/${enc(agencySlug)}/owner/${enc(token)}/og.jpg`, { lang: lang === "en" ? "en" : "ar", v }));
}

/** 1200x630 social preview image for a team invite link. */
function joinOgImageUrl(token, lang = "ar", v = "") {
  return appUrl("join/og.jpg", { t: token, lang: lang === "en" ? "en" : "ar", v });
}

/** The client's viewing page (services/viewings.js): confirm, ask for another time, add to a calendar. */
function viewingUrl(token) {
  return appUrl(`v/${enc(token)}`);
}

/** C7: a client's comparison of up to 3 units. */
function compareUrl(agencySlug, token) {
  return publicUrl(`/${enc(agencySlug)}/compare/${enc(token)}`);
}

/** A client's payment offer (services/paymentOffers.js). */
function paymentOfferUrl(agencySlug, token) {
  return publicUrl(`/${enc(agencySlug)}/offer/${enc(token)}`);
}

/** The owner's private "is it still available?" page. */
function ownerConfirmUrl(agencySlug, token) {
  return publicUrl(`/${enc(agencySlug)}/owner/${enc(token)}`);
}

/** The other site: from staging back to live (the host without "staging."), from live to STAGING_URL. Null = no link. */
function otherSiteUrl(env = process.env) {
  const https = (raw) => (/^https:\/\/[^\s"'<>]+$/i.test(raw) ? raw.replace(/\/+$/, "") : null);
  if (!require("./staging").isStaging(env)) return https(String(env.STAGING_URL || "").trim());
  return https(String(env.MAIN_URL || "").trim() || String(env.PUBLIC_BASE_URL || "").trim().replace("://staging.", "://"));
}

/** Shared welcome message sent after self-serve trial signup (WhatsApp, Telegram, Email — never inside the iOS app). */
function welcomePlanMessage(lang, { trialDays = 14, tier = "solo", soloPrices = null } = {}) {
  const Plans = require("../domain/plans");
  const en = lang === "en";
  const isTeam = tier === "team";
  const plan = Plans.planById(isTeam ? "team" : "solo");
  const planName = plan ? Plans.planName(plan, en ? "en" : "ar") : (isTeam ? (en ? "Team" : "فريق") : (en ? "Freelancer" : "فريلانسر"));
  const fmt = (n) => Number(n).toLocaleString("en-US");
  const web1 = plan ? Plans.priceFor(plan, 1) : null;
  const web12 = plan ? Plans.priceFor(plan, 12) : null;
  const store1 = !isTeam && soloPrices?.store?.[1] ? soloPrices.store[1] : null;
  const url = appUrl("billing");

  if (en) {
    const header = `Welcome! Your ${trialDays}-day free trial on Wehdat Hub has started.`;
    const pitch = isTeam
      ? `When you're ready to continue, Team plans are subscribed directly on our website with no app store fees:`
      : `When you're ready to continue, subscribing directly on our website costs less than App Store / Google Play because there are no store fees:`;
    const priceLines = [];
    if (web1) {
      priceLines.push(store1 && !isTeam
        ? `• ${planName} monthly: ${fmt(web1)} EGP on web vs. ~${fmt(store1)} EGP on the store`
        : `• ${planName} monthly on web: ${fmt(web1)} EGP`);
    }
    if (web12) {
      priceLines.push(isTeam
        ? `• ${planName} yearly on web: ${fmt(web12)} EGP`
        : `• 6-month and yearly discounts are also available on web (yearly: ${fmt(web12)} EGP)`);
    }
    const footer = `Subscribe here: ${url}\n\nOnce subscribed, sign in with this same number in the app. No auto-renewal or surprise charges.`;
    return [header, "", pitch, ...priceLines, footer].join("\n");
  }

  const header = `مبروك، تجربتك المجانية في وحدات هب بدأت لمدة ${trialDays} يوم!`;
  const pitch = isTeam
    ? `لما تحب تكمّل بعد التجربة، اشتراك باقة الفريق بيكون مباشرة من الموقع من غير رسوم المتاجر:`
    : `لما تحب تكمّل بعد التجربة، اشتراكك من الموقع أرخص من المتاجر (App Store / Google Play) لأن مفيش رسوم متاجر:`;
  const priceLines = [];
  if (web1) {
    priceLines.push(store1 && !isTeam
      ? `• باقة ${planName} الشهري: ${fmt(web1)} ج على الموقع بدل ~${fmt(store1)} ج على المتجر`
      : `• باقة ${planName} الشهري على الموقع: ${fmt(web1)} ج`);
  }
  if (web12) {
    priceLines.push(isTeam
      ? `• باقة ${planName} السنوي على الموقع: ${fmt(web12)} ج`
      : `• خصومات الـ 6 شهور والسنوي متاحة على الموقع بس (السنوي: ${fmt(web12)} ج)`);
  }
  const footer = `رابط الاشتراك: ${url}\n\nبعد الاشتراك ادخل بنفس رقمك على التطبيق على طول. مفيش تجديد تلقائي أو خصم من غير موافقتك.`;
  return [header, "", pitch, ...priceLines, footer].join("\n");
}

module.exports = { otherSiteUrl,
  ownerConfirmUrl,
  ownerOgImageUrl,
  paymentOfferUrl,
  offerOgImageUrl,
  compareUrl,
  compareOgImageUrl,
  unitOgImageUrl,
  viewingOgImageUrl,
  joinOgImageUrl,
  viewingUrl,
  waRedirectUrl,
  guideUrl,
  telegramWebhookUrl, withQuery, siteOrigin, appUrl, directPlanNote, welcomePlanMessage, loginLinkUrl, searchUrl, unitAppUrl, unitPageUrl };
