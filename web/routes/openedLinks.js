"use strict";

const Kit = require("../views/kit");

const OpenedLinks = require("../../services/openedLinks");
const Card = require("../../domain/leadCard");
const Authz = require("../../lib/authz");
const { html, raw } = require("../html");
const { emptyState } = require("../views/empty");
const { icon } = require("../icons");

const { L } = require("../../lib/copy");
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const STATUS_LABEL = {
  all: ["الكل", "All"],
  never: ["ما اتفتحتش", "Never opened"],
  opened: ["اتفتحت", "Opened"],
  repeat: ["اتفتحت أكتر من مرة", "Opened more than once"],
  recent: ["اتفتحت آخر ٤٨ ساعة", "Opened in the last 48 hours"],
  active: ["شغالة", "Active"],
  stopped: ["متوقفة", "Stopped"],
  expired: ["منتهية", "Expired"]
};
const CHANNEL_LABEL = { all: ["الكل", "All"], whatsapp: ["واتساب", "WhatsApp"], web: ["الموقع", "Website"] };
const SOURCE_LABEL = { bot: ["من البوت", "From the bot"], web: ["من الموقع", "From the website"], lead: ["من ليد", "From a lead"] };

const when = (d, lang) => (d ? new Date(d).toLocaleString(lang === "en" ? "en-GB" : "ar-EG-u-nu-latn", { timeZone: "Africa/Cairo", dateStyle: "medium", timeStyle: "short" }) : "—");

const KINDS = { all: ["الكل", "All"], unit: ["وحدات", "Units"], compare: ["مقارنات", "Comparisons"], offer: ["عروض سداد", "Payment offers"] };
const KIND_NAMES = { unit: ["وحدة", "Unit"], compare: ["مقارنة", "Comparison"], offer: ["عرض سداد", "Payment offer"] };
const has = (options, key) => typeof key === "string" && Object.hasOwn(options, key);
const unitHref = (code) => `/app/units/${encodeURIComponent(code)}`;

function sentHref(filters = {}) {
  const q = new URLSearchParams(Object.entries(filters).filter(([, value]) => value && value !== "all"));
  return `/app/links${q.size ? `?${q}` : ""}${filters.focus ? "#sent-link" : ""}`;
}

const focusHref = (r, scope) => sentHref({ ...scope, focus: `${r.kind}:${r.id}` });
const countText = (r, lang) => r.open_count > 0
  ? L(lang, `اتفتح ${r.open_count} مرة`, `Opened ${r.open_count} time(s)`)
  : L(lang, "لسه ما اتفتحش", "Never opened");

function filtersForm({ f, lang, brokers, teamLeads, manager }) {
  const sel = (name, value, options, label) =>
    html`<label>${label}<select name="${name}">${options.map(([v, text]) => html`<option value="${v}"${v === value ? html` selected` : ""}>${text}</option>`)}</select></label>`;
  const scope = { kind: f.kind, unit: f.unit, leadRef: f.leadRef };
  return html`<form method="get" action="/app/links" class="stack" data-links-filters>
  ${Object.entries(scope).filter(([, value]) => value && value !== "all").map(([key, value]) => html`<input type="hidden" name="${key}" value="${value}">`)}
  <div class="row wrap"><div class="searchbox">${icon("search", 20)}<input name="q" value="${f.q}" dir="auto" aria-label="${L(lang, "ابحث في اللينكات", "Search sent links")}" placeholder="${L(lang, "ليد، رقم، وحدة أو مشروع", "Lead, number, unit or project")}"></div>
  ${sel("sort", f.sort, [["activity", L(lang, "آخر نشاط", "Latest activity")], ["sent", L(lang, "آخر إرسال", "Latest sent")], ["opened", L(lang, "آخر فتح", "Latest opened")], ["most-opened", L(lang, "الأكتر فتح", "Most opened")]], L(lang, "الترتيب", "Sort by"))}
  ${Kit.button({ label: L(lang, "بحث", "Search") })}</div>
  <details class="ui-card sheet"${f.status !== "all" || f.channel !== "all" || f.source !== "all" || f.days || f.broker || f.team ? html` open` : ""}><summary>${L(lang, "الفلاتر", "Filters")}</summary>
    <div class="grid two">
      ${sel("status", f.status, Object.keys(STATUS_LABEL).map((k) => [k, L(lang, ...STATUS_LABEL[k])]), L(lang, "الحالة", "Status"))}
      ${sel("days", f.days, [["", L(lang, "كل الوقت", "All time")], ...["7", "30", "90"].map((days) => [days, L(lang, `آخر ${days} يوم`, `Last ${days} days`)])], L(lang, "وقت الإرسال", "Sent date"))}
      ${sel("channel", f.channel, Object.keys(CHANNEL_LABEL).map((k) => [k, L(lang, ...CHANNEL_LABEL[k])]), L(lang, "القناة", "Channel"))}
      ${sel("source", f.source, [["all", L(lang, "كل المصادر", "All sources")], ...Object.keys(SOURCE_LABEL).map((k) => [k, L(lang, ...SOURCE_LABEL[k])])], L(lang, "المصدر", "Source"))}
      ${manager ? sel("team", f.team || "", [["", L(lang, "كل الفرق", "All teams")], ...teamLeads.map((t) => [t.id, t.name])], L(lang, "الفريق", "Team")) : ""}
      ${manager ? sel("broker", f.broker || "", [["", L(lang, "كل البروكرز", "All brokers")], ...brokers.map((b) => [b.id, b.name])], L(lang, "البروكر", "Broker")) : ""}
    </div>
    <div class="row sheet-actions">${Kit.button({ label: L(lang, "تطبيق", "Apply") })}${Kit.button({ href: sentHref(scope), label: L(lang, "امسح الفلاتر", "Clear filters"), variant: "quiet" })}</div>
  </details>
</form>`;
}

function linkRow(r, lang, { focused, opens, returnTo, scope }) {
  const lead = r.lead?.hidden ? html`<span class="muted">${L(lang, "ليد مش ظاهر ليك", "Lead not visible to you")}</span>`
    : r.lead ? html`<a href="/app/leads/${Card.refLabel(r.lead.ref)}"><bdi>${r.lead.name || Card.refLabel(r.lead.ref)}</bdi></a>`
    : "";
  const kind = L(lang, ...KIND_NAMES[r.kind]);
  const title = r.kind === "unit"
    ? html`<a class="tracking-title" href="${unitHref(r.unit_code)}">${icon("link", 17)}<b dir="ltr">${r.unit_code}</b> <span class="muted">${r.property_type || ""}${r.compound ? ` · ${r.compound}` : ""}</span></a>`
    : html`<strong class="tracking-title">${icon(r.kind === "offer" ? "card" : "compare", 17)} <bdi>${r.offer_title || kind}</bdi></strong>`;
  const recent = r.last_opened_at && Date.now() - new Date(r.last_opened_at).getTime() < 48 * 3600 * 1000;
  const tag = r.state === "stopped" ? Kit.tag({ text: L(lang, "متوقف", "Stopped"), tone: "warn" })
    : r.state === "expired" ? Kit.tag({ text: L(lang, "منتهي", "Expired") })
    : recent ? Kit.tag({ text: L(lang, "اتفتح قريب", "Opened recently"), tone: "ok", data: { recent: true } }) : "";
  return html`<li class="ui-card result tracking-record${focused ? " is-highlight-pulse" : ""}"${focused ? html` id="sent-link" tabindex="-1"` : ""} data-kind="${r.kind}" data-opened-link data-opens="${r.open_count}">
  <div class="row between">${title}<div class="row wrap">${Kit.tag({ text: kind })}${tag}</div></div>
  ${r.kind !== "unit" && r.codes.length ? html`<div class="row wrap">${r.codes.map((code) => html`<a href="${unitHref(code)}"><bdi>${code}</bdi></a>`)}</div>` : ""}
  <p class="ui-small">${lead}${r.recipient_phone ? html`${lead ? " · " : ""}<bdi dir="ltr">${r.recipient_phone}</bdi>` : !lead ? html`<span class="muted">${L(lang, "من غير مستلم محدد", "No recipient recorded")}</span>` : ""}</p>
  <p class="muted ui-small">${L(lang, "اتبعت بواسطة", "Sent by")} <bdi>${r.sender || r.sent_by || "—"}</bdi> · ${when(r.created_at, lang)}${has(CHANNEL_LABEL, r.channel) ? ` · ${L(lang, ...CHANNEL_LABEL[r.channel])}` : ""}${has(SOURCE_LABEL, r.source) ? ` · ${L(lang, ...SOURCE_LABEL[r.source])}` : ""}</p>
  <p class="ui-small"><b>${countText(r, lang)}</b>${r.last_opened_at ? html` · ${L(lang, "آخر فتح", "Last opened")} <bdi>${when(r.last_opened_at, lang)}</bdi>` : ""}</p>
  ${focused && r.first_opened_at && String(r.first_opened_at) !== String(r.last_opened_at) ? html`<p class="muted ui-small">${L(lang, "أول فتح", "First opened")} · <bdi>${when(r.first_opened_at, lang)}</bdi></p>` : ""}
  ${r.devices > 1 ? html`<p class="ui-small" data-devices="${r.devices}">${icon("bell", 15)} ${L(lang, `اتفتح من ${r.devices} أجهزة، ممكن يكون اتبعت لحد تاني`, `opened from ${r.devices} devices and may have been forwarded`)}</p>` : ""}
  ${r.note ? html`<p class="muted ui-small" dir="auto">${icon("clipboard", 15)} ${r.note}</p>` : ""}
  ${r.kind === "offer" ? html`<p class="ui-small">${L(lang, `تنزيل PDF: ${r.pdf_count || 0} · طلبات معاينة: ${r.showing_count || 0}`, `PDF downloads: ${r.pdf_count || 0} · Showing requests: ${r.showing_count || 0}`)}</p>` : ""}
  ${r.revoked_at ? html`<p class="muted ui-small">${L(lang, "اتوقف", "Stopped")} · ${when(r.revoked_at, lang)}</p>` : ""}
  <div class="tracking-actions row wrap">
    ${r.kind === "offer" && r.can_view_offer ? Kit.button({ href: `/app/payment/offers/${r.id}`, label: L(lang, "افتح العرض", "Open offer"), variant: "quiet", size: "sm" }) : ""}
    ${!focused ? Kit.button({ href: focusHref(r, scope), label: L(lang, "عرض النشاط", "View activity"), variant: "quiet", size: "sm" }) : ""}
    ${r.can_stop && r.state === "active" && r.kind !== "offer" ? html`<form method="post" action="/app/links/${r.id}/revoke" class="inline" data-confirm="${L(lang, "توقف اللينك ده؟ الليد مش هيقدر يفتحه تاني.", "Stop this link? The client will not be able to open it again.")}"><input type="hidden" name="returnTo" value="${returnTo}">${Kit.button({ label: L(lang, "وقّف اللينك", "Stop this link"), variant: "quiet", cls: "tracking-danger", size: "sm", data: { "revoke-link": true } })}</form>` : ""}
  </div>
  ${r.kind === "unit" && r.open_count > 0 ? focused
    ? html`<details class="tracking-history" data-opens-detail open><summary>${L(lang, "سجل فتح اللينك", "Open history")}</summary>${opens ? opensList(opens, lang) : ""}</details>`
    : html`<details class="tracking-history" data-opens-detail hx-get="/app/links/${r.id}/opens${r.state === "active" ? "" : "?history=1"}" hx-trigger="toggle once" hx-target="this" hx-swap="beforeend"><summary>${L(lang, "سجل فتح اللينك", "Open history")}</summary></details>` : ""}
</li>`;
}

async function linkSummary(pool, actor, filters, lang, { leadId } = {}) {
  if (Authz.isDataEntry(actor)) return "";
  const { rows, summary } = await OpenedLinks.unified(pool, actor, { ...(leadId ? { leadId } : filters), sort: "sent" });
  return Kit.card({
    id: "sent-links",
    title: L(lang, "اللينكات المرسلة", "Sent links"),
    body: html`<p class="muted ui-small" data-sent-link-summary>${L(lang, `اتبعت ${summary.total} · اتفتح ${summary.opened} · متوقف ${summary.stopped}`, `${summary.total} sent · ${summary.opened} opened · ${summary.stopped} stopped`)}</p>
      ${rows.length ? html`<ul class="share-links">${rows.slice(0, 3).map((r) => html`<li><a href="${focusHref(r, filters)}"><bdi>${r.offer_title || r.codes.join(" · ") || L(lang, ...KIND_NAMES[r.kind])}</bdi></a>${filters.unit && r.lead?.name ? html` <bdi class="muted">${r.lead.name}</bdi>` : ""}<span class="muted ui-small">${countText(r, lang)} · ${when(r.created_at, lang)}</span></li>`)}</ul>`
      : html`<p class="muted ui-small">${L(lang, "لسه مفيش لينكات اتبعتت.", "No links sent yet.")}</p>`}
      ${Kit.button({ href: sentHref(filters), label: L(lang, "عرض الكل", "View all"), variant: "quiet", size: "sm" })}`
  });
}

function previousShare(r, lang) {
  return Kit.notice({
    tone: "info", data: { "previous-share": true },
    text: html`${L(lang, "الوحدة دي اتبعتت لليد ده قبل كده.", "This unit was already shared with this client.")} ${when(r.created_at, lang)} · ${countText(r, lang)}`,
    action: Kit.button({ href: focusHref(r), label: L(lang, "عرض النشاط", "View activity"), variant: "quiet", size: "sm", attrs: { target: "_blank", rel: "noopener" } })
  });
}

const DEVICE_LABEL = { iphone: ["آيفون", "iPhone"], android: ["أندرويد", "Android"], mac: ["ماك", "Mac"], windows: ["ويندوز", "Windows"], linux: ["لينكس", "Linux"], other: ["جهاز تاني", "Other device"] };

/** The list of opens for one link: time, device class, and which phone (1, 2, …) when more than one opened it. */
function opensList(out, lang) {
  if (!out.opens.length) return html`<p class="muted">${L(lang, "مفيش تفاصيل للمرات دي (اتبعت قبل ما نبدأ نسجّلها).", "No details for these opens (sent before they were recorded).")}</p>`;
  const many = new Set(out.opens.map((o) => o.visitor)).size > 1;
  return html`<ol class="link-open-list" data-opens-list>
  ${out.opens.map((o) => html`<li class="link-open-event" data-open>
    <span class="link-open-icon">${icon("pulse", 17)}</span>
    <div class="link-open-info">
      <strong>${L(lang, ...(DEVICE_LABEL[o.device] || DEVICE_LABEL.other))}</strong>
      <time datetime="${new Date(o.at).toISOString()}"${lang === "en" ? raw(' dir="ltr"') : ""}>${when(o.at, lang)}</time>
    </div>
    ${many ? html`<span class="ui-pill">${L(lang, `جهاز ${o.visitor}`, `Device ${o.visitor}`)}</span>` : ""}
  </li>`)}
</ol>`;
}

function register(web, { pool, page }) {
  web.get("/links/:hash/opens", async (req, res) => {
    const out = await OpenedLinks.opens(pool, req.session.broker, String(req.params.hash), { history: req.query.history === "1" });
    if (!out) return res.status(404).send("");
    return res.type("html").send(String(opensList(out, langOf(req))));
  });

  // Stop a link sent to a client (same scope as the list; a link out of scope answers 404).
  web.post("/links/:hash/revoke", async (req, res) => {
    const out = await OpenedLinks.revoke(pool, req.session.broker, String(req.params.hash));
    if (!out.ok) return res.status(404).send("");
    const returnTo = String(req.body.returnTo || "");
    if (/^\/app\/links(?:\?[^#\s]*)?(?:#sent-link)?$/.test(returnTo)) return res.redirect(303, returnTo);
    return res.redirect(303, out.kind === "compare" ? "/app/compare" : "/app/links");
  });

  web.get("/links", async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const manager = Authz.isManager(broker);
    const f = {
      q: String(req.query.q || "").slice(0, 80),
      kind: has(KINDS, req.query.kind) ? req.query.kind : "all",
      sort: ["sent", "opened", "most-opened"].includes(req.query.sort) ? req.query.sort : "activity",
      days: ["7", "30", "90"].includes(req.query.days) ? req.query.days : "",
      unit: String(req.query.unit || "").slice(0, 60),
      leadRef: String(req.query.leadRef || "").slice(0, 20),
      focus: String(req.query.focus || "").slice(0, 90),
      status: has(STATUS_LABEL, req.query.status) ? req.query.status : "all",
      channel: OpenedLinks.CHANNELS.includes(req.query.channel) ? req.query.channel : "all",
      source: OpenedLinks.SOURCES.includes(req.query.source) ? req.query.source : "all",
      broker: manager ? String(req.query.broker || "") : "",
      team: manager ? String(req.query.team || "") : "",
      page: req.query.page
    };
    const out = await OpenedLinks.unified(pool, broker, f);
    const brokers = manager ? (await pool.query("SELECT id, name, lower(role) = 'team_lead' AS is_team_lead FROM brokers WHERE agency_id = $1 AND is_active ORDER BY name", [broker.agency_id])).rows : [];
    const teamLeads = manager ? brokers.filter((b) => b.is_team_lead) : [];
    const focused = f.focus ? out.rows.find((r) => f.focus === `${r.kind}:${r.id}`) : null;
    const opens = focused?.kind === "unit" && focused.open_count > 0 ? await OpenedLinks.opens(pool, broker, focused.id, { history: true }) : null;
    const title = L(lang, "اللينكات المرسلة", "Sent links");
    const scope = { unit: f.unit, leadRef: f.leadRef };
    const listHref = sentHref(scope);
    const body = html`${Kit.pageHeading({ title, glyph: "link", back: f.focus ? { href: listHref, label: L(lang, "كل اللينكات", "All sent links") } : undefined })}
${f.focus ? "" : html`<nav class="row wrap chipbar" aria-label="${L(lang, "أنواع اللينكات", "Link types")}">
  ${Object.entries(KINDS).map(([kind, words]) => Kit.chip({ href: sentHref({ ...f, kind, page: null }), current: kind === f.kind, text: L(lang, ...words) }))}
</nav>
${f.unit || f.leadRef ? html`<p class="row wrap">${f.unit ? html`<a href="${unitHref(f.unit)}"><bdi>${f.unit}</bdi></a>` : ""} ${f.leadRef ? html`<bdi>${f.leadRef}</bdi>` : ""} ${Kit.button({ href: "/app/links", label: L(lang, "كل اللينكات", "All sent links"), variant: "quiet", size: "sm" })}</p>` : ""}
${filtersForm({ f, lang, brokers, teamLeads, manager })}`}
<p class="muted ui-small" data-total="${out.total}">${L(lang, `${out.total} رابط`, `${out.total} link(s)`)}${out.pages > 1 ? L(lang, ` · صفحة ${out.page + 1} من ${out.pages}`, ` · page ${out.page + 1} of ${out.pages}`) : ""}</p>
${out.rows.length
  ? html`<ol class="results">${out.rows.map((r) => linkRow(r, lang, { focused: r === focused, opens, scope, returnTo: sentHref(f) }))}</ol>
${Kit.pager({ page: out.page + 1, pages: out.pages, lang, link: (n) => sentHref({ ...f, page: n - 1 }) })}`
  : emptyState({ lang, retry: false, text: f.focus ? L(lang, "اللينك ده مش متاح.", "This link is unavailable.") : L(lang, "مفيش لينكات بالشروط دي.", "No links match.") })}`;
    return page(req, res, { title: L(lang, "اللينكات المرسلة", "Sent links"), nav: "links", body });
  });
}

module.exports = { register, linkSummary, previousShare, focusHref };
