// web/views/ownerSupportDesk.js — Platform owner's Support Desk views: Today Home Widget, top KPI pills,
// Weekly/Monthly/Yearly trend charts (reusing OwnerCharts.pair / Charts.columns), htmx search autocomplete
// (ticket ID, phone, broker/agency name, text), status tabs, label filter & assignment, and split-view thread + context.
"use strict";

const { html } = require("../html");
const Kit = require("./kit");
const UI = require("./ui");
const OwnerCharts = require("./ownerCharts");
const Support = require("../../services/support");
const { fmtDate } = require("./support");
const { L } = require("../../lib/copy");

const STATUS_TONE = { open: "warn", waiting_user: "info", snoozed: "neutral", resolved: "ok" };

const ownerStatusTag = (status, lang) => Kit.tag({
  text: Support.labelText(lang, Support.STATUS_LABELS_OWNER, status),
  tone: STATUS_TONE[status] || "neutral",
  data: { "owner-support-status": status }
});

const overdueTag = (lang) => Kit.tag({
  text: L(lang, `متأخرة (+${Support.LATE_HOURS}س)`, `Late (> ${Support.LATE_HOURS}h)`),
  tone: "bad",
  icon: "warn",
  data: { overdue: "1" }
});

const labelChipText = (lang, lbl) => Support.labelText(lang, Support.LABEL_NAMES, lbl);

const fmtReplyTime = (mins, lang) => {
  if (mins === null || mins === undefined) return L(lang, "—", "—");
  if (mins < 60) return L(lang, `${mins} د`, `${mins}m`);
  const h = Math.round((mins / 60) * 10) / 10;
  return L(lang, `${h} س`, `${h}h`);
};

const ticketHref = (id, q = {}) => {
  const params = new URLSearchParams({ tab: "support" });
  if (q.status && q.status !== "open") params.set("status", q.status);
  if (q.label) params.set("label", q.label);
  if (q.q) params.set("q", q.q);
  if (q.overdue) params.set("overdue", "1");
  if (q.period && q.period !== "weekly") params.set("period", q.period);
  if (id) params.set("ticket", String(id));
  return `/app/owner?${params.toString()}`;
};

/** Compact Support widget for the Owner Today tab. */
function homeWidget(summary, lang) {
  const s = summary || { unanswered: 0, overdue: 0, recentOpen: [] };
  const tone = s.overdue > 0 ? "bad" : s.unanswered > 0 ? "warn" : "ok";
  return UI.card({
    title: L(lang, "الدعم الفني", "Support"),
    id: "owner-support-widget",
    actions: Kit.button({ href: "/app/owner?tab=support", label: L(lang, "افتح الدعم", "Open Support"), variant: "quiet", size: "sm" }),
    body: html`<div class="stack">
      <div class="ui-metrics cols-2">
        ${UI.metricTile({
          href: "/app/owner?tab=support&status=open",
          label: L(lang, "بدون رد", "Unanswered"),
          value: String(s.unanswered),
          tone: s.unanswered > 0 ? "warn" : "ok",
          data: { "support-kpi": "unanswered" }
        })}
        ${UI.metricTile({
          href: "/app/owner?tab=support&overdue=1",
          label: L(lang, `متأخرة (+${Support.LATE_HOURS}س)`, `Late (> ${Support.LATE_HOURS}h)`),
          value: String(s.overdue),
          tone,
          data: { "support-kpi": "overdue" }
        })}
      </div>
      ${s.recentOpen.length
        ? html`<ul class="ui-inbox">${s.recentOpen.map((t) => html`<li data-support-widget-ticket="${t.id}"><a href="${ticketHref(t.id)}">
            <span><small class="muted" dir="ltr">#${t.id}</small> ${t.subject} ${t.overdue ? overdueTag(lang) : ""}</span>
            <small class="muted">${t.agencyName || L(lang, "دخول", "Login")}</small>
          </a></li>`)}</ul>`
        : html`<p class="ui-empty">${L(lang, "مفيش تذاكر مفتوحة دلوقتي.", "No open tickets right now.")}</p>`}
    </div>`
  });
}

/** HTML fragment returned by GET /app/owner/support/autocomplete (htmx). */
function autocompleteList(items, lang) {
  if (!items || !items.length) return html`<div class="support-ac-empty muted ui-small">${L(lang, "مفيش نتائج مطابقة.", "No matching tickets.")}</div>`;
  return html`<ul class="support-ac-list" role="listbox">${items.map((it) => html`<li>
    <a href="${ticketHref(it.id, { status: "all" })}" class="support-ac-item">
      <div class="row support-row-top">
        <strong dir="ltr">#${it.id}</strong>
        <span>${it.subject}</span>
        ${it.overdue ? overdueTag(lang) : ownerStatusTag(it.status, lang)}
      </div>
      <div class="muted ui-small">${[it.brokerName, it.agencyName, it.phone].filter(Boolean).join(" · ") || L(lang, "زائر", "Visitor")}</div>
    </a>
  </li>`)}</ul>`;
}

/** Full Owner Support Desk tab view. */
function deskView({ list, selected, summary, trends, query, lang, csrf, notice = null }) {
  const status = query.status || "open";
  const label = query.label || "";
  const q = query.q || "";
  const overdue = Boolean(query.overdue);
  const period = ["weekly", "monthly", "yearly"].includes(query.period) ? query.period : "weekly";

  const statusTabs = ["open", "waiting_user", "snoozed", "resolved", "all"].map((st) => {
    const lbl = st === "all" ? L(lang, "الكل", "All") : Support.labelText(lang, Support.STATUS_LABELS_OWNER, st);
    return Kit.chip({
      text: lbl,
      count: String(list.counts?.[st] ?? 0),
      href: ticketHref(null, { status: st, label, q, period }),
      current: !overdue && status === st,
      data: { "support-tab": st }
    });
  });

  const periodTabs = [
    ["weekly", L(lang, "أسبوعي", "Weekly")],
    ["monthly", L(lang, "شهري", "Monthly")],
    ["yearly", L(lang, "سنوي", "Yearly")]
  ].map(([k, lbl]) => [ticketHref(selected?.ticket?.id || null, { status, label, q, overdue, period: k }), lbl, period === k, { "support-period": k }]);

  const chartBody = OwnerCharts.pair(
    (trends?.rows || []).map((r) => ({ ...r, bucket: r.label })),
    [
      ["opened", L(lang, "تذاكر مفتوحة", "Opened")],
      ["resolved", L(lang, "تذاكر محلولة", "Resolved")]
    ],
    {
      xKey: "bucket",
      head: period === "weekly" ? L(lang, "الأسبوع (سبت–جمعة)", "Week (Sat–Fri)") : period === "monthly" ? L(lang, "الشهر", "Month") : L(lang, "السنة", "Year"),
      lang
    }
  );

  return html`<div class="stack" data-owner-support-desk>
  ${notice || ""}
  <div class="ui-metrics cols-3" id="support-kpis">
    ${UI.metricTile({
      href: ticketHref(null, { status: "open", period }),
      label: L(lang, "بدون رد", "Unanswered"),
      value: String(summary.unanswered),
      tone: summary.unanswered > 0 ? "warn" : "ok"
    })}
    ${UI.metricTile({
      href: ticketHref(null, { overdue: true, period }),
      label: L(lang, `متأخرة (+${Support.LATE_HOURS}س)`, `Late (> ${Support.LATE_HOURS}h)`),
      value: String(summary.overdue),
      tone: summary.overdue > 0 ? "bad" : "ok"
    })}
    ${UI.metricTile({
      label: L(lang, "متوسط أول رد (الأسبوع)", "Avg. first reply (week)"),
      value: fmtReplyTime(summary.avgFirstReplyMinutes, lang),
      tone: summary.avgFirstReplyMinutes !== null && summary.avgFirstReplyMinutes > Support.LATE_HOURS * 60 ? "bad" : "info"
    })}
  </div>

  ${UI.card({
    title: L(lang, "حركة التذاكر", "Ticket trends"),
    id: "support-trends",
    actions: UI.seg(L(lang, "الفترة", "Period"), periodTabs),
    body: chartBody || html`<p class="muted ui-small">${L(lang, "مفيش بيانات كفاية للرسم البياني لسه.", "Not enough data to draw trends yet.")}</p>`
  })}

  <section class="ui-card stack">
    <form method="get" action="/app/owner" class="support-search-wrap" role="search">
      <input type="hidden" name="tab" value="support">
      <input type="hidden" name="status" value="${status}">
      <input type="hidden" name="period" value="${period}">
      ${label ? html`<input type="hidden" name="label" value="${label}">` : ""}
      <div class="support-search-bar">
        <input type="search" name="q" value="${q}" maxlength="80" autocomplete="off"
               placeholder="${L(lang, "ابحث برقم التذكرة، الموبايل، الاسم، الشركة، أو النص...", "Search ticket #, phone, broker, agency, or text...")}"
               hx-get="/app/owner/support/autocomplete"
               hx-trigger="keyup changed delay:200ms"
               hx-target="#support-ac"
               hx-swap="innerHTML">
        ${Kit.button({ type: "submit", label: L(lang, "ابحث", "Search"), variant: "quiet", icon: "search" })}
      </div>
      <div id="support-ac" class="support-ac-box" aria-live="polite"></div>
    </form>

    <nav class="chipbar" aria-label="${L(lang, "الحالة", "Status")}">
      ${statusTabs}
      ${Kit.chip({
        text: L(lang, `متأخرة (+${Support.LATE_HOURS}س)`, `Late (> ${Support.LATE_HOURS}h)`),
        count: String(summary.overdue),
        href: ticketHref(null, { status: "open", overdue: !overdue, label, q, period }),
        current: overdue,
        data: { "support-tab": "overdue" }
      })}
    </nav>

    <nav class="chipbar" aria-label="${L(lang, "الوسوم", "Labels")}">
      ${Kit.chip({ text: L(lang, "كل الوسوم", "All labels"), href: ticketHref(null, { status, q, overdue, period }), current: !label })}
      ${(list.labels || Support.STARTER_LABELS).map((lbl) => Kit.chip({
        text: labelChipText(lang, lbl),
        count: list.labelCounts?.[lbl] ? String(list.labelCounts[lbl]) : undefined,
        href: ticketHref(null, { status, label: label === lbl ? "" : lbl, q, overdue, period }),
        current: label === lbl,
        data: { "support-label": lbl }
      }))}
    </nav>
  </section>

  <div class="support-split">
    <section class="ui-card support-pane-list" aria-label="${L(lang, "قائمة التذاكر", "Ticket list")}">
      ${list.items.length
        ? html`<ul class="ui-inbox support-list">${list.items.map((t) => html`<li data-owner-ticket="${t.id}"${selected?.ticket?.id === t.id ? html` class="is-active"` : ""}>
            <a href="${ticketHref(t.id, { status, label, q, overdue, period })}" class="support-row">
              <div class="support-row-main">
                <div class="row support-row-top">
                  <span class="muted ui-small" dir="ltr">#${t.id}</span>
                  <strong>${t.subject}</strong>
                </div>
                <div class="muted ui-small">${[t.brokerName, t.agencyName, t.brokerPhone || t.contactPhone].filter(Boolean).join(" · ") || L(lang, "زائر", "Visitor")}</div>
                <div class="row support-row-meta">
                  ${t.overdue ? overdueTag(lang) : ownerStatusTag(t.status, lang)}
                  ${t.labels.slice(0, 3).map((l) => Kit.tag({ text: labelChipText(lang, l), tone: l === "urgent" ? "bad" : "neutral" }))}
                  <span class="muted ui-small">${fmtDate(t.lastMessageAt, lang)}</span>
                </div>
              </div>
            </a>
          </li>`)}</ul>`
        : Kit.emptyState({ lang, icon: "chat", text: L(lang, "مفيش تذاكر في الفلتر ده.", "No tickets match this filter."), retry: false })}
    </section>

    <section class="ui-card support-pane-detail" aria-label="${L(lang, "تفاصيل التذكرة", "Ticket detail")}">
      ${selected ? detailPane({ selected, lang, csrf, query }) : Kit.emptyState({ lang, icon: "chat", text: L(lang, "اختار تذكرة من القائمة عشان تقرأها وترد عليها.", "Select a ticket from the list to view and reply."), retry: false })}
    </section>
  </div>
</div>`;
}

function detailPane({ selected, lang, csrf, query }) {
  const { ticket: t, messages, pastTickets } = selected;
  return html`<div class="stack" data-owner-ticket-detail="${t.id}">
  <div class="support-detail-head">
    <div class="stack">
      <div class="row support-row-top">
        <span class="muted" dir="ltr">#${t.id}</span>
        <h3>${t.subject}</h3>
      </div>
      <div class="row support-row-meta">
        ${t.overdue ? overdueTag(lang) : ownerStatusTag(t.status, lang)}
        ${t.isMatchedAccount ? Kit.tag({ text: L(lang, "حساب مطابق بالرقم", "Matched account"), tone: "info" }) : ""}
        ${t.source === "login_page" ? Kit.tag({ text: L(lang, "صفحة الدخول", "Login page"), tone: "neutral" }) : ""}
      </div>
    </div>
  </div>

  <div class="support-context">
    <div><span class="muted ui-small">${L(lang, "الشركة", "Agency")}</span> <strong>${t.agencyName || "—"}</strong></div>
    <div><span class="muted ui-small">${L(lang, "الباقة", "Plan")}</span> <strong>${t.agencyPlan || "—"}</strong></div>
    <div><span class="muted ui-small">${L(lang, "المستخدم", "User")}</span> <strong>${t.brokerName || "—"} ${t.brokerRole ? `(${t.brokerRole})` : ""}</strong></div>
    <div><span class="muted ui-small">${L(lang, "الموبايل", "Phone")}</span> <strong dir="ltr">${t.brokerPhone || t.contactPhone || "—"}</strong></div>
    <div><span class="muted ui-small">${L(lang, "المنصة / الإصدار", "Platform / Ver")}</span> <strong dir="ltr">${[t.platform, t.appVersion].filter(Boolean).join(" · ") || "—"}</strong></div>
    ${t.contactEmail ? html`<div><span class="muted ui-small">${L(lang, "الإيميل", "Email")}</span> <strong dir="ltr">${t.contactEmail}</strong></div>` : ""}
  </div>

  <form method="post" action="/app/owner/support/${t.id}/update" class="support-meta-form">
    <input type="hidden" name="_csrf" value="${csrf}">
    <input type="hidden" name="back" value="${ticketHref(t.id, query)}">
    ${UI.field(L(lang, "الحالة", "Status"), html`<select name="status">${Support.STATUSES.map((s) => html`<option value="${s}"${t.status === s ? " selected" : ""}>${Support.labelText(lang, Support.STATUS_LABELS_OWNER, s)}</option>`)}</select>`)}
    ${UI.field(L(lang, "الوسوم (مفصولة بفاصلة)", "Labels (comma-separated)"), html`<input type="text" name="labels" value="${t.labels.join(", ")}" placeholder="bug, urgent, billing">`)}
    ${Kit.button({ type: "submit", label: L(lang, "حفظ", "Save"), variant: "quiet", size: "sm" })}
  </form>

  <div class="support-thread">
    ${messages.map((m) => html`<article class="support-msg ${m.senderRole === "owner" ? "from-owner" : "from-user"}">
      <div class="support-msg-head">
        <strong>${m.senderRole === "owner" ? L(lang, "أنت (الدعم)", "You (Support)") : (m.senderName || L(lang, "المستخدم", "User"))}</strong>
        <span class="muted ui-small">${fmtDate(m.createdAt, lang)}</span>
      </div>
      <p class="support-msg-body">${m.body}</p>
      ${m.hasAttachment && m.attachmentUrl ? html`<a class="support-att-link" href="${m.attachmentUrl}" target="_blank" rel="noopener"><img src="${m.attachmentUrl}" alt="${L(lang, "مرفق", "Attachment")}" class="support-att-img" loading="lazy"></a>` : ""}
    </article>`)}
  </div>

  <form method="post" action="/app/owner/support/${t.id}/reply" class="stack">
    <input type="hidden" name="_csrf" value="${csrf}">
    <input type="hidden" name="back" value="${ticketHref(t.id, query)}">
    ${UI.field(L(lang, "الرد (هيوصل إشعار للمستخدم لو مسجّل دخول)", "Reply (notifies the user if linked to an account)"), html`<textarea name="body" rows="3" maxlength="4000" required></textarea>`)}
    <div class="row support-reply-actions">
      <select name="next_status">
        <option value="waiting_user">${L(lang, "تحويل إلى: بانتظار العميل", "Set status: Waiting on user")}</option>
        <option value="resolved">${L(lang, "تحويل إلى: محلولة", "Set status: Resolved")}</option>
        <option value="open">${L(lang, "إبقاءها مفتوحة", "Keep open")}</option>
      </select>
      ${Kit.button({ type: "submit", label: L(lang, "ابعت الرد", "Send reply"), icon: "send" })}
    </div>
  </form>

  ${pastTickets && pastTickets.length
    ? html`<details><summary class="ui-small muted">${L(lang, `تذاكر سابقة لنفس المستخدم (${pastTickets.length})`, `Past tickets from this user (${pastTickets.length})`)}</summary>
        <ul class="ui-inbox">${pastTickets.map((p) => html`<li><a href="${ticketHref(p.id, { status: "all" })}"><span><small dir="ltr">#${p.id}</small> ${p.subject}</span>${ownerStatusTag(p.status, lang)}</a></li>`)}</ul>
      </details>`
    : ""}
</div>`;
}

module.exports = { homeWidget, autocompleteList, deskView, ownerStatusTag, overdueTag };
