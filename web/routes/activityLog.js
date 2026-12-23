// web/routes/activityLog.js — The activity log page for managers and the agency owner (services/activityLog.js).
// Filters: a date range (Cairo days, both ends inclusive) and the person who acted.
"use strict";

const ActivityLog = require("../../services/activityLog");
const LeadRules = require("../../services/leadRules");
const Dash = require("../../services/dashboards");
const { html } = require("../html");
const Kit = require("../views/kit");
const UI = require("../views/ui");

const { L } = require("../../lib/copy");
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const dayStart = (v) => (DAY.test(String(v || "")) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) ? LeadRules.cairoMidnight(String(v)) : null);
const dayEnd = (v) => (dayStart(v) ? new Date(dayStart(v).getTime() + 24 * 3600 * 1000) : null);

function register(web, { pool, page }) {
  web.get("/activity-log", async (req, res, next) => {
    const { broker } = req.session;
    const lang = broker.preferred_lang === "en" ? "en" : "ar";
    const n = Math.max(0, parseInt(req.query.page, 10) || 0);
    const fromDay = dayStart(req.query.from) ? String(req.query.from) : "";
    const toDay = dayEnd(req.query.to) ? String(req.query.to) : "";
    const person = UUID.test(String(req.query.person || "")) ? String(req.query.person) : "";
    const action = String(req.query.action || "").trim().slice(0, 40);
    const log = await ActivityLog.list(pool, broker, { offset: n * ActivityLog.PAGE, from: dayStart(fromDay), to: dayEnd(toDay), person: person || null, action: action || null });
    if (!log) return next();
    const people = await ActivityLog.people(pool, broker);
    const groups = ActivityLog.groupByDay(log.rows);
    const techOk = Dash.isOwner(broker);
    const dayLabel = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString(lang === "en" ? "en-GB" : "ar-EG-u-nu-latn", { timeZone: "Africa/Cairo", weekday: "long", day: "numeric", month: "long" });
    const timeOf = (iso) => new Date(iso).toLocaleTimeString(lang === "en" ? "en-GB" : "ar-EG-u-nu-latn", { timeZone: "Africa/Cairo", hour: "2-digit", minute: "2-digit" });
    const pageLink = (p) => {
      const q = new URLSearchParams({ ...(fromDay ? { from: fromDay } : {}), ...(toDay ? { to: toDay } : {}), ...(person ? { person } : {}), ...(action ? { action } : {}), page: String(p) });
      return `/app/activity-log?${q.toString()}`;
    };
    return page(req, res, {
      title: L(lang, "سجل النشاط", "Activity log"),
      nav: "activity",
      body: html`<div class="report-workspace">${Kit.pageHeading({ title: L(lang, "سجل النشاط", "Activity log"), glyph: "book", description: L(lang, `كل العمليات المهمة: مين عملها وإمتى ومن أي جهاز. بيتحفظ ${ActivityLog.KEEP_DAYS} يوم.`, `Every important action: who, when and from which device. Kept ${ActivityLog.KEEP_DAYS} days.`) })}
${UI.filterBar({ action: "/app/activity-log", data: { "activity-filter": "" }, submit: L(lang, "فلتر", "Filter"), fields: [
  UI.field(L(lang, "من تاريخ", "From"), html`<input type="date" name="from" value="${fromDay}">`),
  UI.field(L(lang, "لحد تاريخ", "To"), html`<input type="date" name="to" value="${toDay}">`),
  UI.field(L(lang, "مين", "Who"), html`<select name="person"><option value="">${L(lang, "الكل", "Everyone")}</option>${people.map((p) => html`<option value="${p.id}"${p.id === person ? html` selected` : ""}>${p.name}</option>`)}</select>`),
  UI.field(L(lang, "العملية", "Action"), html`<input type="search" name="action" value="${action}" maxlength="40">`)
] })}
<div class="stack" data-activity-log>${groups.length ? groups.map((g) => html`<section class="ui-card log-day" data-day="${g.day}"><h2>${dayLabel(g.day)}</h2><ul class="log-list">${g.rows.map((r) => html`<li data-log="${r.id}"><span class="log-ic" aria-hidden="true">${ActivityLog.iconOf(r.operation_type)}</span><span class="log-main"><span><b>${r.broker_name || ""}</b> ${ActivityLog.describe(r, lang)}</span><span class="muted ui-small">${timeOf(r.created_at)}</span>${techOk ? html`<details class="ui-small"><summary>${L(lang, "تفاصيل", "Details")}</summary><span dir="ltr" class="muted">${r.operation_type} · ${r.ip || ""} ${String(r.user_agent || "").slice(0, 60)}</span></details>` : ""}</span></li>`)}</ul></section>`) : html`<section class="ui-card ui-empty" role="status"><h2>${L(lang, "مفيش نشاط في الفترة دي", "No activity in this period")}</h2><p>${L(lang, "جرّب توسّع الفترة أو امسح الفلاتر، أو راجع الليدز والفريق.", "Try a wider date range or clear the filters, or review your leads and team.")}</p><p>${fromDay || toDay || person || action ? html`<a href="/app/activity-log">${L(lang, "امسح الفلاتر", "Clear filters")}</a> · ` : ""}${Kit.button({ href: "/app/leads", label: L(lang, "افتح الليدز", "Open leads"), variant: "quiet", size: "sm" })} ${Kit.button({ href: "/app/team", label: L(lang, "افتح الفريق", "Open team"), variant: "quiet", size: "sm" })}</p></section>`}</div>
<p class="row">${n > 0 ? Kit.button({ href: pageLink(n - 1), label: L(lang, "→ الأحدث", "← Newer"), variant: "quiet" }) : ""} ${log.more ? Kit.button({ href: pageLink(n + 1), label: L(lang, "الأقدم ←", "Older →"), variant: "quiet" }) : ""}</p></div>`,
    });
  });
}

module.exports = { register };
