// web/views/ownerOverview.js — The platform owner's Overview rows (P20 adoption, money, errors, jobs; P22 search summary).
// Built from services/ownerOverview.js load(). Overview shows every row; Leads & market shows the adoption and search rows.
// No second Search review link: the flat tab bar already has one, and a test pins exactly one on the page.
// Counts always show; a % only when the sample is big enough.
"use strict";

const { html } = require("../html");
const { L } = require("../../lib/copy");
const UI = require("./ui");
const Charts = require("./charts");

const notEnough = (lang) => L(lang, "البيانات لسه مش كفاية", "Not enough data yet");
const pctOrCount = (r, lang) => (r.enough && r.pct !== null ? { value: `${r.pct}%`, delta: "" } : { value: `${r.part} / ${r.whole}`, delta: notEnough(lang) });
const money = (n, lang) => `${Math.round(Number(n) || 0).toLocaleString("en-US")} ${L(lang, "جنيه", "EGP")}`;

function adoptionCard(lang, f) {
  const names = { unit: L(lang, "أول وحدة", "First unit"), lead: L(lang, "أول ليد", "First lead"), deal: L(lang, "أول صفقة", "First deal") };
  const kpis = f.steps.map((s) => {
    const r = pctOrCount(s, lang);
    return UI.kpi({ label: names[s.key], value: s.part, delta: s.enough && s.pct !== null ? r.value : "" });
  });
  const body = html`<div class="ui-kpis ui-kpis-wrap">${UI.kpi({ label: L(lang, "شركات اتوثقت", "Verified agencies"), value: f.verified })}${kpis}</div>
    <p class="muted ui-small">${f.enough ? L(lang, "نسبة كل خطوة من الشركات اللي اتوثقت.", "Each step as a share of the verified agencies.") : `${notEnough(lang)} (${f.verified} / ${f.min})`}</p>`;
  return UI.card({ title: L(lang, "التفعيل", "Activation"), sub: L(lang, "من التوثيق لأول وحدة وليد وصفقة", "From verification to first unit, lead and deal"), id: "owner-adoption", body });
}

const ACTIONS = {
  add_unit: ["إضافة وحدة", "Add a unit"], search: ["بحث", "Search"], open_unit: ["فتح وحدة", "Open a unit"], share_unit: ["مشاركة وحدة", "Share a unit"],
  add_lead: ["إضافة ليد", "Add a lead"], log_call: ["تسجيل مكالمة", "Log a call"], book_showing: ["حجز معاينة", "Book a showing"], showing_result: ["نتيجة معاينة", "Showing result"],
  send_shortlist: ["إرسال قايمة وحدات", "Send a shortlist"], record_deal: ["تسجيل صفقة", "Record a deal"], save_review: ["حفظ من قائمة المراجعة", "Save from To review"]
};

function actionsCard(lang, list = []) {
  const heads = [L(lang, "الخطوة", "Action"), L(lang, "الموقع", "Website"), L(lang, "التطبيق", "App"), L(lang, "أشخاص", "People"), L(lang, "أول مرة", "First time")];
  const cell = (n, i) => html`<td class="num" data-label="${heads[i]}">${n}</td>`;
  const body = html`${UI.table({ head: heads, body: list.map((a) => html`<tr data-action-count="${a.key}"><td class="primary">${L(lang, ...ACTIONS[a.key])}</td>${[a.web, a.app, a.people, a.first].map((n, i) => cell(n, i + 1))}</tr>`) })}
    <p class="ui-form-hint">${L(lang, "أعداد بس: من غير أسماء عملاء ولا رسايل. «أول مرة» = ناس عملوا الخطوة دي لأول مرة في المدة.", "Counts only: no client names or messages. “First time” = people who did it for the first time in this period.")}</p>`;
  return UI.card({ title: L(lang, "الناس بتستخدم إيه", "What people use"), sub: L(lang, "آخر 30 يوم، الموقع والتطبيق", "Last 30 days, website and app"), id: "owner-actions", body });
}

function dormantCard(lang, d) {
  const rows = d.agencies.slice(0, 10).map((a) => html`<tr><td class="primary">${a.name}</td></tr>`);
  const body = html`<div class="ui-kpis ui-kpis-wrap">${UI.kpi({ label: L(lang, "شركات خاملة", "Dormant agencies"), value: d.count, delta: d.fresh ? `${d.fresh} ${L(lang, "جديدة", "New")}` : "" })}</div>
    ${d.count ? UI.table({ head: [L(lang, "الشركة", "Agency")], body: rows }) : html`<p class="muted">${L(lang, "مفيش شركة خاملة دلوقتي.", "No dormant agency right now.")}</p>`}
    <p class="muted ui-small">${L(lang, "مدفوعة دلوقتي، أو تجربة بتخلص خلال 14 يوم، ومفيش نشاط من 7 أيام. الشركات الأحدث من 14 يوم ما بتتحسبش.", "Paid now, or on a trial ending within 14 days, with no activity for 7 days. Agencies under 14 days old are not counted.")}</p>`;
  return UI.card({ title: L(lang, "شركات خاملة", "Dormant agencies"), id: "owner-dormant", body });
}

function valueCard(lang, v) {
  const rows = v.byPlan.map((p) => html`<tr data-plan="${p.id}"><td class="primary">${p.name[lang === "en" ? 1 : 0]}</td><td class="num" data-label="${L(lang, "شركات", "Agencies")}">${p.count}</td><td class="num" dir="ltr" data-label="${L(lang, "في الشهر", "Per month")}">${money(p.egp, lang)}</td></tr>`);
  const body = html`<div class="ui-kpis ui-kpis-wrap">${UI.kpi({ label: L(lang, "قيمة شهرية متوقعة", "Estimated monthly value"), value: v.enough ? money(v.totalEgp, lang) : money(0, lang), delta: v.enough ? "" : notEnough(lang) })}</div>
    ${v.enough ? UI.table({ head: [L(lang, "الباقة", "Plan"), L(lang, "شركات", "Agencies"), L(lang, "في الشهر", "Per month")], body: rows }) : ""}
    <p class="muted ui-small">${L(lang, "تقدير مش فلوس فعلية: الشركات المدفوعة بس، وسعر الباقة اللي دفعت بيها آخر مرة مقسوم على الشهور. التجريبي مش داخل.", "An estimate, not revenue: paid agencies only, the last paid period's price divided by its months. Pilots are left out.")}</p>`;
  return UI.card({ title: L(lang, "الفلوس المتوقعة", "Money expected"), id: "owner-value", body });
}

function errorsCard(lang, e) {
  const body = html`<div class="ui-kpis ui-kpis-wrap">${UI.kpi({ label: L(lang, "أخطاء جديدة (24 ساعة)", "New errors (24 h)"), value: e.newFingerprints })}${UI.kpi({ label: L(lang, "أخطاء متكررة (7 أيام)", "Recurring errors (7 days)"), value: e.recurringFingerprints })}${UI.kpi({ label: L(lang, "مرات الخطأ (7 أيام)", "Error events (7 days)"), value: e.events })}</div>
    <p class="muted ui-small">${L(lang, "الجديد = أول مرة يظهر خلال 24 ساعة. العدد بس، مفيش نسب.", "New = first seen in the last 24 hours. Counts only, no percentages.")}</p>`;
  return UI.card({ title: L(lang, "أخطاء: جديدة ولا متكررة", "Errors: new or recurring"), id: "owner-errors", body });
}

function jobsCard(lang, j) {
  const late = j.count > 0;
  const body = html`<p>${late ? html`<span class="ui-dot bad">${L(lang, `${j.count} مهمة محتاجة تبص عليها`, `${j.count} job(s) need a look`)}</span>` : html`<span class="ui-dot ok">${L(lang, "كل المهام في وقتها", "All jobs on time")}</span>`}</p>
    ${late ? UI.table({ head: [L(lang, "المهمة", "Job"), L(lang, "الحالة", "State")], body: j.jobs.map((x) => html`<tr><td class="primary" dir="ltr">${x.name}</td><td>${x.failed ? L(lang, "فشلت", "Failed") : L(lang, "متأخرة", "Late")}</td></tr>`) }) : ""}`;
  return UI.card({ title: L(lang, "المهام", "Jobs"), id: "owner-jobs", body });
}

function searchCard(lang, s) {
  const words = s.topWords.map((w) => ({ label: w.word, value: w.n, text: String(w.n) }));
  const zero = s.zero.enough && s.zero.pct !== null ? `${s.zero.pct}%` : `${s.zero.part} / ${s.zero.whole}`;
  const body = html`<div class="ui-kpis ui-kpis-wrap">${UI.kpi({ label: L(lang, "كلمات جديدة مستنية", "New words waiting"), value: s.open.words })}${UI.kpi({ label: L(lang, "بلاغات «بحث غلط» مفتوحة", "Open wrong-search reports"), value: s.open.reports })}${UI.kpi({ label: L(lang, "ملاحظات فحص الليل", "Nightly findings"), value: s.open.audit })}${UI.kpi({ label: L(lang, "بدون نتايج", "Zero results"), value: zero, delta: s.zero.enough ? "" : notEnough(lang) })}</div>
    ${Charts.hbars(words, { title: L(lang, "كلمات البحث اللي المساعد سأل عنها", "Words the helper asked about"), name: "search-top-words", heads: [L(lang, "الكلمة", "Word"), L(lang, "مرات", "Times")], lang }) || (words.length ? html`<p dir="auto">${words[0].label}: <b dir="ltr">${words[0].text}</b></p>` : html`<p class="muted">${L(lang, "مفيش كلمات لسه.", "No words yet.")}</p>`)}
    <p class="muted ui-small">${L(lang, "آخر فحص ليلي", "Last nightly check")}: <span dir="ltr">${s.lastChecked ? s.lastChecked.slice(0, 16).replace("T", " ") : "—"}</span></p>
    <p class="muted ui-small">${L(lang, "التفاصيل في تبويب مراجعة البحث فوق.", "Details are in the Search review tab above.")}</p>`;
  return UI.card({ title: L(lang, "البحث", "Search"), sub: L(lang, "آخر 7 أيام", "Last 7 days"), id: "owner-search", body });
}

/** where = "overview" (every row, one Search review link) or "market" (adoption and search, no link). */
function rows(lang, ov, where = "overview") {
  const cards = where === "market"
    ? [adoptionCard(lang, ov.funnel), searchCard(lang, ov.search)]
    : [adoptionCard(lang, ov.funnel), actionsCard(lang, ov.actions), dormantCard(lang, ov.dormant), valueCard(lang, ov.value), errorsCard(lang, ov.errors), jobsCard(lang, ov.jobs), searchCard(lang, ov.search)];
  return html`<div class="ui-owner-overview" data-owner-overview="${where}">${cards}</div>`;
}

module.exports = { rows };
