// web/routes/notifications.js — The website inbox (every notification, silently) and the managers' notification log
"use strict";

const Kit = require("../views/kit");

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
  policy_off: ["مقفولة من سياسة الشركة", "switched off by the office policy"],
  crm_owner: ["تنبيه المالك", "owner alert"],
  obsolete: ["الميعاد اتغيّر أو اتلغى", "appointment changed or cancelled"],
  dismissed: ["التنبيه اتمسح", "notification dismissed"]
};
const STATUS = {
  sent: ["اتبعت", "Sent"],
  failed: ["فشل الإرسال", "Failed"],
  held: ["مستنية", "Waiting"],
  queued: ["في الانتظار", "Queued"],
  pending: ["بيتبعت…", "Sending"],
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
    const unread = await Notifications.unreadCount(pool, broker);
    const manager = isManager(broker);
    const swap = (action) => html`hx-post="${action}" hx-target="#inbox-panel" hx-select="#inbox-panel" hx-select-oob="#inbox-bell" hx-swap="outerHTML" hx-sync="#inbox-panel:drop" data-no-lock`;
    const entry = (r) => {
      const read = `/app/notifications/${r.id}/read${pageQuery}`;
      const del = `/app/notifications/${r.id}/delete${pageQuery}`;
      const name = String(r.title || "").slice(0, 60);
      return html`<li class="ui-card notification-entry${r.read_at ? "" : " unread"}" data-notification="${r.id}">
  <div class="notification-entry-head"><strong>${r.title}</strong>${!r.read_at ? html`<span class="ui-pill warn">${L(lang, "جديد", "New")}</span>` : ""}</div>
  ${r.body ? html`<div class="pre">${r.body}</div>` : ""}
  <time class="ui-card-sub" datetime="${new Date(r.created_at).toISOString()}" title="${when(r.created_at)}">${Ui.friendlyTime(r.created_at, lang)}</time>
  <div class="notification-entry-actions">
  ${r.follow_up_ref && r.target_kind === "viewing"
    ? html`${r.target_phone ? Kit.button({ href: `tel:+${r.target_phone}`, label: L(lang, "اتصل بالعميل", "Call client"), size: "sm", icon: "phone" }) : ""}
    ${Kit.button({ href: `/app/leads/${refLabel(r.follow_up_ref)}#viewing`, label: L(lang, "غيّر الميعاد", "Reschedule"), variant: "quiet", size: "sm", icon: "calendar" })}`
    : r.follow_up_ref
      ? html`<form method="post" action="/app/leads/${refLabel(r.follow_up_ref)}/follow-up/done"><input type="hidden" name="expected_at" value="${r.target_at ? new Date(r.target_at).toISOString() : ""}"><input type="hidden" name="expected_kind" value="${r.target_kind || "call"}"><input type="hidden" name="expected_event_id" value="${r.target_event_id || ""}"><button type="submit" class="ui-btn sm">${icon("check", 16)} ${L(lang, "خلصت", "Done")}</button></form>
      <form method="post" action="/app/leads/${refLabel(r.follow_up_ref)}/follow-up/postpone"><input type="hidden" name="expected_at" value="${r.target_at ? new Date(r.target_at).toISOString() : ""}"><input type="hidden" name="expected_kind" value="${r.target_kind || "call"}"><input type="hidden" name="expected_event_id" value="${r.target_event_id || ""}"><button type="submit" class="ui-btn quiet sm">${icon("calendar", 16)} ${L(lang, "أجّل يوم", "Postpone a day")}</button></form>`
      : ""}
  ${r.url
    ? html`<form method="post" action="/app/notifications/${r.id}/open"><button type="submit" class="ui-btn sm${r.follow_up_ref ? " quiet" : ""}">${L(lang, "افتح", "Open")}</button></form>`
    : ""}
  ${!r.read_at
    ? html`<form method="post" action="${read}" ${swap(read)}><button type="submit" class="ui-btn quiet sm">${icon("check", 16)} ${L(lang, "علّم مقروء", "Mark read")}</button></form>`
    : ""}
  <form method="post" action="${del}" hx-confirm="${L(lang, "تمسح التنبيه؟", "Delete this notification?")}" ${swap(del)}><button type="submit" class="ui-btn quiet sm danger" data-delete-notification data-confirm="${L(lang, `تمسح التنبيه «${name}»؟`, `Delete the notification “${name}”?`)}" aria-label="${L(lang, `امسح «${name}»`, `Delete “${name}”`)}">${icon("trash", 16)} ${L(lang, "امسح", "Delete")}</button></form>
  </div>
</li>`;
    };
    const list = (items) => html`<ul class="ui-cards notifications-list">${items.map(entry)}</ul>`;
    // Managers see their own alerts first, then the team's, like the app's inbox.
    const mine = manager ? rows.filter((r) => Notifications.scopeOf(r, broker) === "mine") : rows;
    const team = manager ? rows.filter((r) => Notifications.scopeOf(r, broker) === "agency") : [];
    const sections = manager && team.length
      ? html`${mine.length ? html`<h2 class="sect-title">${L(lang, "تنبيهاتي", "My alerts")}</h2>${list(mine)}` : ""}
<h2 class="sect-title">${L(lang, "تنبيهات الفريق", "Team alerts")}</h2>${list(team)}`
      : list(rows);
    return page(req, res, {
      title: L(lang, "التنبيهات", "Notifications"),
      nav: "notifications",
      body: html`<section id="inbox-panel" class="notifications-page">
${Ui.pageHeading({
  title: html`${L(lang, "التنبيهات", "Notifications")}${unread ? html` <span class="ui-pill warn">${L(lang, `${unread} جديد`, `${unread} new`)}</span>` : ""}`,
  glyph: "bell",
  actions: html`<a class="ui-btn quiet sm" href="/app/settings#alert-preferences">${icon("settings", 16)} ${L(lang, "إعدادات التنبيهات", "Alert settings")}</a>`
})}
${rows.length
  ? html`<nav class="notifications-bulk" aria-label="${L(lang, "إجراءات التنبيهات", "Notification actions")}">
  ${unread ? html`<form method="post" action="/app/notifications/read-all"><button type="submit" class="ui-btn quiet sm">${icon("check", 16)} ${L(lang, "علّم الكل مقروء", "Mark all read")}</button></form>` : ""}
  <form method="post" action="/app/notifications/delete-all"><button type="submit" class="ui-btn quiet sm danger" data-delete-all data-confirm="${L(lang, "تمسح كل التنبيهات؟", "Delete all notifications?")}">${icon("trash", 16)} ${L(lang, "امسح الكل", "Delete all")}</button></form>
</nav>
${sections}
${n > 0 || more ? html`<nav class="notifications-pager" aria-label="${L(lang, "صفحات التنبيهات", "Notification pages")}">${n > 0 ? html`<a class="ui-btn quiet sm" href="${inboxPage(n - 1)}">${L(lang, "→ الأحدث", "← Newer")}</a>` : html`<span></span>`}${more ? html`<a class="ui-btn quiet sm" href="${inboxPage(n + 1)}">${L(lang, "الأقدم ←", "Older →")}</a>` : ""}</nav>` : ""}`
  : html`<div class="ui-card ui-empty">${icon("bell", 24)}<strong>${L(lang, "مفيش تنبيهات هنا", "No notifications here")}</strong><span>${L(lang, "التنبيهات الجديدة هتظهر هنا. تقدر تختار طريقة وصولها من إعدادات التنبيهات.", "New alerts will appear here. Choose how they reach you in Alert settings.")}</span></div>`}
${manager ? html`<section class="ui-card">
  ${Ui.shortcutList([
    { href: "/app/notifications/log", glyph: "clipboard", title: L(lang, "سجل التنبيهات", "Notification log") },
    { href: "/app/activity-log", glyph: "chart", title: L(lang, "سجل النشاط", "Activity log") }
  ])}
</section>` : ""}</section>`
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
  ${fromDay || toDay || person ? html`${Kit.button({ href: "/app/notifications/log", label: L(lang, "امسح الفلاتر", "Clear filters"), variant: "quiet" })}` : ""}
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
