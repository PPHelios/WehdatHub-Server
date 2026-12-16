// web/routes/notifications.js — The website inbox (every notification, silently) and the managers' notification log
"use strict";

const Notifications = require("../../lib/notifications");
const { MANAGER_ROLES } = require("../../lib/authz");
const { html } = require("../html");
const { icon } = require("../icons");
const Ui = require("../views/ui");
const { refLabel } = require("../../domain/leadCard");

const { L } = require("../../lib/copy");
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const isManager = (b) => MANAGER_ROLES.includes(String(b.role || "").toLowerCase());
const inboxPage = (n) => n > 0 ? `/app/notifications?page=${n}` : "/app/notifications";
const pageNumber = (value) => Math.max(0, Math.min(10000, parseInt(value, 10) || 0));
const PAGE = 20;
// Shown in Cairo time (the server clock is UTC).
const when = (d) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Africa/Cairo", dateStyle: "short", timeStyle: "short" }).format(new Date(d));

const CHANNEL = {
  telegram: ["تيليجرام", "Telegram"],
  whatsapp: ["رسالة (قديم)", "Message (old)"], // rows from before WhatsApp stopped being a notification channel
  webpush: ["إشعار الموقع", "Web push"],
  apppush: ["إشعار التطبيق", "App push"],
  inbox: ["الصندوق بس", "Inbox only"]
};
const REASON = {
  chosen: ["اختيارك", "your choice"],
  fallback: ["تيليجرام فشل", "Telegram failed"],
  no_credits: ["الرصيد خلص", "no credits"],
  window_closed: ["نافذة الـ24 ساعة مقفولة", "24-hour window closed"],
  quiet_hours: ["ساعات الهدوء", "quiet hours"],
  merged: ["متجمعة مع غيرها", "merged"],
  no_push: ["الإشعارات مش مفعلة", "push not enabled"],
  not_linked: ["تيليجرام مش متوصل", "Telegram not linked"],
  switched_off: ["مقفولة من المدير", "switched off by a manager"],
  retry: ["هنحاول تاني", "will retry"],
  send_failed: ["فشل الإرسال", "send failed"],
  batched: ["متجمعة مع غيرها", "batched"],
  policy_off: ["مقفولة من سياسة المكتب", "switched off by the office policy"],
  crm_owner: ["تنبيه المالك", "owner alert"]
};
const STATUS = {
  sent: ["اتبعت", "Sent"],
  failed: ["فشل الإرسال", "Failed"],
  held: ["مستنية", "Waiting"],
  queued: ["في الانتظار", "Queued"],
  pending: ["جاري الإرسال", "Sending"],
  skipped: ["ما اتبعتش", "Not sent"]
};
const pick = (map, key, lang) => (map[key] ? map[key][lang === "en" ? 1 : 0] : key || "—");

function register(web, { pool, page }) {
  web.get("/notifications", async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const n = pageNumber(req.query.page);
    const pageQuery = n ? `?page=${n}` : "";
    const { rows, more } = await Notifications.listInbox(pool, broker, { limit: PAGE, offset: n * PAGE });
    if (n && !rows.length) return res.redirect(303, inboxPage(0));
    return page(req, res, {
      title: L(lang, "التنبيهات", "Notifications"),
      nav: "notifications",
      body: html`<section id="inbox-panel" class="notifications-page">
<header class="ui-card-head"><h1>${icon("bell", 22)} ${L(lang, "التنبيهات", "Notifications")}</h1></header>
<section class="ui-card">
  ${Ui.shortcutList([
    { href: "/app/settings#alert-preferences", glyph: "settings", title: L(lang, "إعدادات التنبيهات", "Notification settings") },
    isManager(broker) && { href: "/app/notifications/log", glyph: "clipboard", title: L(lang, "سجل التنبيهات", "Notification log") },
    isManager(broker) && { href: "/app/activity-log", glyph: "chart", title: L(lang, "سجل النشاط", "Activity log") }
  ])}
</section>
<nav class="ui-links" aria-label="${L(lang, "إجراءات التنبيهات", "Notification actions")}">
  ${rows.length ? html`<form method="post" action="/app/notifications/read-all"><button type="submit" class="ui-btn quiet">${icon("check", 16)} ${L(lang, "علّم الكل مقروء", "Mark all read")}</button></form>
  <form method="post" action="/app/notifications/delete-all"><button type="submit" class="ui-btn quiet danger" data-delete-all data-confirm="${L(lang, "تمسح كل التنبيهات؟", "Delete all notifications?")}">${icon("trash", 16)} ${L(lang, "امسح الكل", "Delete all")}</button></form>` : ""}
</nav>
${rows.length
  ? html`<ul class="ui-cards notifications-list">${rows.map(
      (r) => html`<li class="ui-card notification-entry${r.read_at ? "" : " unread"}" data-notification="${r.id}">
  <div class="notification-entry-head"><strong>${r.title}</strong>${!r.read_at ? html`<span class="ui-pill warn">${L(lang, "جديد", "Unread")}</span>` : ""}</div>
  ${r.body ? html`<div class="pre">${r.body}</div>` : ""}
  <div class="ui-card-sub"><time datetime="${new Date(r.created_at).toISOString()}" dir="ltr">${when(r.created_at)}</time> · ${pick(CHANNEL, r.channel || "inbox", lang)}</div>
  <div class="ui-links notification-entry-actions">
  ${r.follow_up_ref
    ? html`<form method="post" action="/app/leads/${refLabel(r.follow_up_ref)}/follow-up/done"><button type="submit" class="ui-btn sm">${icon("check", 16)} ${L(lang, "خلصت", "Done")}</button></form>
    <form method="post" action="/app/leads/${refLabel(r.follow_up_ref)}/follow-up/postpone"><button type="submit" class="ui-btn quiet sm">${icon("calendar", 16)} ${L(lang, "أجّل يوم", "Postpone a day")}</button></form>`
    : ""}
  ${r.url
    ? html`<form method="post" action="/app/notifications/${r.id}/open"><button type="submit" class="ui-btn quiet sm">${L(lang, "افتح", "Open")}</button></form>`
    : ""}
  ${!r.read_at
    ? html`<form method="post" action="/app/notifications/${r.id}/read${pageQuery}" hx-post="/app/notifications/${r.id}/read${pageQuery}" hx-target="#inbox-panel" hx-select="#inbox-panel" hx-select-oob="#inbox-bell" hx-swap="outerHTML" hx-sync="#inbox-panel:drop" data-no-lock><button type="submit" class="link">${L(lang, "تم", "Mark read")}</button></form>`
      : ""}
  <form method="post" action="/app/notifications/${r.id}/delete${pageQuery}" hx-confirm="${L(lang, "تمسح التنبيه؟", "Delete this notification?")}" hx-post="/app/notifications/${r.id}/delete${pageQuery}" hx-target="#inbox-panel" hx-select="#inbox-panel" hx-select-oob="#inbox-bell" hx-swap="outerHTML" hx-sync="#inbox-panel:drop" data-no-lock><button type="submit" class="quiet danger small" data-delete-notification data-confirm="${L(lang, `تمسح التنبيه «${String(r.title || "").slice(0, 60)}»؟`, `Delete the notification “${String(r.title || "").slice(0, 60)}”?`)}">${L(lang, "امسح", "Delete")}</button></form>
</div>
</li>`
    )}</ul>
<nav class="ui-table-foot" aria-label="${L(lang, "صفحات التنبيهات", "Notification pages")}">${n > 0 ? html`<a href="/app/notifications?page=${n - 1}">${L(lang, "→ الأحدث", "← Newer")}</a>` : html`<span></span>`} ${more ? html`<a href="/app/notifications?page=${n + 1}">${L(lang, "الأقدم ←", "Older →")}</a>` : ""}</nav>`
  : html`<div class="ui-card ui-empty">${icon("bell", 24)}<strong>${L(lang, "مفيش تنبيهات هنا", "No notifications here")}</strong><span>${L(lang, "التنبيهات الجديدة هتظهر هنا. تقدر تختار طريقة وصولها من إعدادات التنبيهات.", "New alerts will appear here. Choose how they reach you in Notification settings.")}</span></div>`}</section>`
    });
  });

  // Opening marks read and goes to the notification's page (always an /app/ path).
  web.post("/notifications/:id/open", async (req, res) => {
    const r = await Notifications.markRead(pool, req.session.broker, req.params.id);
    if (!r) return res.redirect(303, "/app/notifications");
    return res.redirect(303, r.url && r.url.startsWith("/app/") ? r.url : "/app/notifications");
  });

  web.post("/notifications/:id/read", async (req, res) => {
    await Notifications.markRead(pool, req.session.broker, req.params.id);
    return res.redirect(303, inboxPage(pageNumber(req.query.page)));
  });

  web.post("/notifications/delete-all", async (req, res) => {
    await Notifications.dismiss(pool, req.session.broker, "all");
    return res.redirect(303, "/app/notifications");
  });

  web.post("/notifications/:id/delete", async (req, res) => {
    await Notifications.dismiss(pool, req.session.broker, req.params.id);
    return res.redirect(303, inboxPage(pageNumber(req.query.page)));
  });

  web.post("/notifications/read-all", async (req, res) => {
    await Notifications.markRead(pool, req.session.broker, "all");
    return res.redirect(303, "/app/notifications");
  });

  web.get("/notifications/log", async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    if (!isManager(broker)) return res.status(403).send(L(lang, "للمديرين بس.", "Managers only."));
    const n = Math.max(0, parseInt(req.query.page, 10) || 0);
    const DAY = /^\d{4}-\d{2}-\d{2}$/;
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const { addCairoDaysYmd, cairoMidnight } = require("../../domain/assistantRouter");
    const validDay = (v) => DAY.test(String(v || "")) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
    const fromDay = validDay(req.query.from) ? String(req.query.from) : "";
    const toDay = validDay(req.query.to) ? String(req.query.to) : "";
    const person = UUID.test(String(req.query.person || "")) ? String(req.query.person) : "";
    const from = fromDay ? cairoMidnight(fromDay) : null;
    const to = toDay ? cairoMidnight(addCairoDaysYmd(toDay, 1)) : null;
    const log = await Notifications.agencyLog(pool, broker, { limit: 50, offset: n * 50, brokerId: person || null, from, to });
    const people = await Notifications.people(pool, broker);
    const pageLink = (p) => {
      const q = new URLSearchParams({ ...(fromDay ? { from: fromDay } : {}), ...(toDay ? { to: toDay } : {}), ...(person ? { person } : {}), page: String(p) });
      return `/app/notifications/log?${q.toString()}`;
    };
    return page(req, res, {
      title: L(lang, "سجل التنبيهات", "Notification log"),
      nav: "notifications",
      body: html`<section class="notifications-page notification-log">
<header class="ui-card-head"><h1>${icon("clipboard", 22)} ${L(lang, "سجل التنبيهات", "Notification log")}</h1><a class="ui-btn quiet" href="/app/notifications">${icon("bell", 16)} ${L(lang, "صندوق التنبيهات", "Notification inbox")}</a></header>
<form method="get" action="/app/notifications/log" class="ui-filter" data-notification-filter>
  <label class="ui-field">${L(lang, "من", "From")} <input type="date" name="from" value="${fromDay}"></label>
  <label class="ui-field">${L(lang, "لغاية", "To")} <input type="date" name="to" value="${toDay}"></label>
  <label class="ui-field">${L(lang, "مين", "Who")}
    <select name="person"><option value="">${L(lang, "الكل", "Everyone")}</option>${people.map((p) => html`<option value="${p.id}"${p.id === person ? html` selected` : ""}>${p.name}</option>`)}</select></label>
  <button type="submit" class="secondary">${L(lang, "فلتر", "Filter")}</button>
  ${fromDay || toDay || person ? html`<a class="btn secondary" href="/app/notifications/log">${L(lang, "امسح الفلاتر", "Clear filters")}</a>` : ""}
</form>
<div class="scroll"><table>
<thead><tr><th>${L(lang, "الوقت", "Time")}</th><th>${L(lang, "البروكر", "Broker")}</th><th>${L(lang, "التنبيه", "Alert")}</th><th>${L(lang, "القناة", "Channel")}</th><th>${L(lang, "السبب", "Why")}</th><th>${L(lang, "الحالة", "Status")}</th></tr></thead>
<tbody>${log.rows.map(
        (r) => html`<tr data-log="${r.id}"><td data-label="${L(lang, "الوقت", "Time")}" dir="ltr">${when(r.created_at)}</td><td data-label="${L(lang, "البروكر", "Broker")}">${r.broker_name}</td><td class="primary" data-label="${L(lang, "التنبيه", "Alert")}">${r.title}</td><td data-label="${L(lang, "القناة", "Channel")}">${pick(CHANNEL, r.channel || "inbox", lang)}</td><td data-label="${L(lang, "السبب", "Why")}">${pick(REASON, r.reason, lang)}</td><td data-label="${L(lang, "الحالة", "Status")}">${pick(STATUS, r.status, lang)}</td></tr>`
      )}</tbody>
</table></div>
${log.rows.length ? "" : html`<div class="ui-empty">${L(lang, "مفيش تنبيهات مطابقة للفلاتر دي.", "No notifications match these filters.")}</div>`}
<nav class="ui-table-foot" aria-label="${L(lang, "صفحات السجل", "Log pages")}">${n > 0 ? html`<a href="${pageLink(n - 1)}">${L(lang, "→ الأحدث", "← Newer")}</a>` : html`<span></span>`} ${log.more ? html`<a href="${pageLink(n + 1)}">${L(lang, "الأقدم ←", "Older →")}</a>` : ""}</nav></section>`
    });
  });
}

module.exports = { register };
