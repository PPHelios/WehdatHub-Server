// web/views/ownerNeeds.js — The owner's trial tiles (top of Overview and Agencies) and the "Needs you" card (Overview).
// Every tile and row is one link to the section that acts on it. Strings via L(). No style attributes (CSP).
"use strict";

const { html } = require("../html");
const UI = require("./ui");
const { L } = require("../../lib/copy");

const TRIALS = "/app/owner?tab=agencies#trial-agencies";
/** Row label and link per inbox id (services/ownerNeeds.js ORDER). */
const ROWS = {
  payments: { href: "/app/owner?tab=money#payments", ar: "دفعات مستنية تأكيدك", en: "Payments waiting for you to confirm" },
  creditRequests: { href: "/app/owner?tab=money#credit-requests", ar: "طلبات رصيد مستنية", en: "Credit requests waiting" },
  endingSoon: { href: TRIALS, ar: "تجارب هتخلص خلال 3 أيام", en: "Trials ending within 3 days" },
  lapsed: { href: "/app/owner?tab=agencies#grace-agencies", ar: "شركات باقتها خلصت (سماح / قراءة بس)", en: "Agencies whose plan ended (grace / read-only)" },
  aiHigh: { href: "/app/owner?tab=money#ai-agencies", ar: "تكلفة الذكاء الاصطناعي أكبر من نص الدفع", en: "AI cost above half of payments" },
  signups: { href: "/app/owner?tab=agencies#signups", ar: "تسجيلات مستنية موافقتك", en: "Sign-ups waiting for your approval" },
  dormant: { href: "/app/owner?tab=agencies#agencies", ar: "شركات مدفوعة (أو تجربتها قربت تخلص) مفيش بروكر نشط فيها من 7 أيام", en: "Paying or soon-ending agencies with no active broker for 7 days" },
  newErrors: { href: "/app/owner?tab=health#error-log", ar: "أخطاء جديدة في آخر 24 ساعة", en: "New errors in the last 24 hours" },
  failedJobs: { href: "/app/owner?tab=health", ar: "مهام خلفية فشلت أو اتأخرت", en: "Background jobs failed or late" },
  stuck: { href: "/app/owner?tab=health#delivery", ar: "إشعارات عالقة مش واصلة", en: "Notifications stuck and not delivered" },
  fbDown: { href: "/app/owner?tab=market", ar: "صفحة فيسبوك فصلت، الليدز مش بتوصل", en: "Facebook Page disconnected, leads are not arriving" },
  places: { href: "/app/owner?tab=admin", ar: "أماكن مستنية مراجعتك", en: "Places waiting for your review" },
  searches: { href: "/app/owner?tab=overview#owner-search", ar: "كلمات وبلاغات بحث مستنية", en: "Search words and reports waiting" },
  reports: { href: "/app/owner?tab=health#error-log", ar: "بلاغات مفتوحة من المستخدمين", en: "Open user reports" }
};

/** The four trial tiles: [on trial now, ending within 3 days, ended and not renewed, renewed this period] from ownerNeeds.collect(). */
function trialTiles(t, lang) {
  const tile = (href, label, value, key) =>
    html`<a href="${href}" data-trial-tile="${key}">${UI.kpi({ label, value })}</a>`;
  return html`<div class="ui-kpis ui-kpis-wrap" id="trial-tiles" data-trial-tiles>
    ${tile(TRIALS, L(lang, "تجربة شغالة دلوقتي", "On trial now"), t.onTrial, "on-trial")}
    ${tile(TRIALS, L(lang, "التجربة هتخلص خلال 3 أيام", "Trial ends within 3 days"), t.endingSoon, "ending")}
    ${tile(TRIALS, L(lang, "خلصت التجربة ومجددتش", "Trial ended, not renewed"), t.ended, "ended")}
    ${tile("/app/owner?tab=agencies#agencies", L(lang, "جددوا الفترة دي", "Renewed this period"), t.renewed, "renewed")}
  </div>`;
}

/** The "Needs you" card: one row per count above zero (count + one link), or the empty state. */
function needsCard(rows, lang) {
  const body = rows.length
    ? html`<ul class="ui-inbox">${rows.map((r) => {
        const row = ROWS[r.id];
        return html`<li data-need="${r.id}"><a href="${row.href}"><span>${L(lang, row.ar, row.en)}</span><b dir="ltr">${r.count}</b></a></li>`;
      })}</ul>`
    : html`<p class="ui-empty" data-owner-inbox-empty>${L(lang, "مفيش حاجة محتاجاك دلوقتي", "Nothing needs you")}</p>`;
  return UI.card({ title: L(lang, "محتاج منك", "Needs you"), id: "owner-inbox", body: html`<div data-owner-inbox>${body}</div>` });
}

module.exports = { trialTiles, needsCard, ROWS };
