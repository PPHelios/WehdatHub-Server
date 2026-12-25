// web/todayCards.js — The cards under the task list on Today (and the old units strip on a data entry person's Units page).
// They render the same result the app gets from /api/v1/today (services/today.js).
"use strict";

const { html } = require("./html");
const Kit = require("./views/kit");
const { icon } = require("./icons");
const { monthPeriods, seg } = require("./views/ui");
const { statusForm } = require("./views/units");

const Today = require("../services/today");
const Swallow = require("../lib/swallow");
const Authz = require("../lib/authz");
const Segments = require("../domain/segments");
const Intake = require("../services/leadIntake");
const { L } = require("../lib/copy");

/** Where a tile goes on the website: its exact list, in the Home's scope. */
function tileHref(open, scope) {
  if (!open) return "/app/";
  const suffix = scope === "team" ? "&team=members" : scope === "me" ? "&mine=1" : "";
  if (open.leads) return `/app/leads?${new URLSearchParams(open.leads)}${suffix}`;
  if (open.calendar) return `/app/calendar?homeQueue=${open.calendar}&scope=${scope}`;
  const SCREENS = { sources: "/app/sources", team: "/app/team?quiet=1", "access-requests": "/app/access-requests", owners: "/app/owners", commissions: "/app/commissions" };
  if (open.screen) return `${SCREENS[open.screen] || "/app/"}${open.anchor ? `#${open.anchor}` : ""}`;
  return "/app/";
}

const TILE_ICON = { intake: "link", intake_failed: "link", unassigned: "team", claimable: "team", waiting: "leads", new_leads: "leads", overdue_calls: "phone", calls_today: "phone", hot: "star", after_viewing: "calendar", stuck: "leads", no_next_step: "check", overdue_viewings: "calendar", viewings_today: "calendar", tomorrow: "calendar", quiet_brokers: "team", approvals: "lock", owner_names: "lock", commissions: "money", leases: "key" };

/**
 * "What needs attention": the server's tiles (services/today.js homeTiles), urgent first, drawn as they come. A list that could
 * not load says so; it never reads as all clear.
 */
async function priorities(pool, broker, now, asked, en, search = false) {
  if (Authz.isCrmOwner(broker)) return "";
  const scope = Today.homeScope(broker, asked);
  const tiles = await Today.homeTiles(pool, broker, now, scope).catch(Swallow.logged(pool, "home.priorities", null));
  const lang = en ? "en" : "ar";
  const entry = Authz.isDataEntry(broker);
  const oldest = (t) => (t.oldestAt ? html` <span class="ui-muted small-line">· ${en ? "Oldest: " : "الأقدم من "}${waitedFor((now.getTime() - new Date(t.oldestAt).getTime()) / 60000, en)}</span>` : "");
  const leaseRow = (t) => {
    const parts = [["expired", L(lang, "انتهت", "Expired"), "/app/leases?status=expired"], ["soon", L(lang, "قربت تنتهي", "Ending soon"), "/app/leases?status=soon"], ["unassigned", L(lang, "من غير مسؤول", "No one following"), "/app/leases?unassigned=1"]]
      .filter(([k]) => t.leases?.[k]);
    return html`<div class="home-tile" data-priority="leases">${icon("key", 18)}<span>${t.label}</span><span class="home-tile-links">${parts.map(([k, label, href]) => html`<a href="${href}${k === "unassigned" ? "" : `&scope=${scope}`}">${label} <b>${t.leases[k]}</b></a>`)}</span></div>`;
  };
  const row = (t) => (t.key === "leases" ? leaseRow(t) : html`<a href="${tileHref(t.open, scope)}" data-priority="${t.key}">${icon(TILE_ICON[t.key] || "leads", 18)}<span>${t.label} ${oldest(t)}</span><b>${t.count}</b></a>`);
  // Data entry keeps its own leases section on Home; the tile would show them twice.
  const keep = (list) => list.filter((t) => !(entry && t.key === "leases")).filter((t) => !search || !["no_next_step"].includes(t.key));
  const urgent = tiles ? keep(tiles.urgent) : [];
  const rest = tiles ? keep(tiles.rest) : [];
  const scopeName = Today.scopeName(scope, en), scopes = Today.homeScopes(broker);
  const path = search ? "/app/search" : "/app/";
  return html`<section class="ui-card home-priorities" data-home-priorities hx-get="/app/?priorities=1&search=${search ? 1 : 0}&scope=${scope}" hx-select="[data-home-priorities]" hx-trigger="refreshPriorities, homeChanged from:body" hx-swap="outerHTML" hx-sync="this:drop">
    <div class="ui-card-head"><h2 tabindex="-1">${en ? "What needs attention" : "محتاج متابعة"} · ${scopeName}</h2>
    ${search && scopes.length > 1 ? seg(en ? "Scope" : "النطاق", scopes.map((s) => [`${path}?scope=${s}`, Today.scopeName(s, en)]), `${path}?scope=${scope}`) : ""}</div>
    ${!tiles ? html`<p role="alert">${en ? "We can't show what needs attention right now." : "مش قادرين نعرض اللي محتاج متابعة دلوقتي."} ${Kit.button({ label: en ? "Try again" : "جرّب تاني", variant: "quiet", type: "button", data: { "retry": true } })}</p>`
      : urgent.length || rest.length ? html`${urgent.length ? html`<h3 class="home-urgent-head">${en ? "Urgent" : "عاجل"}</h3><div class="home-actions" data-tiles="urgent">${urgent.map(row)}</div>` : ""}${rest.length ? html`<div class="home-actions" data-tiles="rest">${rest.map(row)}</div>` : ""}`
      : html`<p class="ui-muted" data-all-clear>${en ? "Nothing needs attention right now." : "مفيش حاجة محتاجة متابعة دلوقتي."}</p>`}
  </section>`;
}

const url = (code) => `/app/units/${encodeURIComponent(code)}`;
const { arCount, waited: waitedFor } = require("../domain/arabicCount");

/** Old units: a row each opens the unit, with the unit's own Sold / Archive / Still available buttons there. */
function oldUnitsCard(c, en, csrf = "", back = "/app/") {
  if (!c?.oldUnits) return "";
  const o = c.oldUnits;
  // Folds like the app's card: the arrow is the summary's own (app.css: details.card > summary).
  return html`<details class="ui-card" data-today-card="old-units" open>
  <summary><h2>${en ? `Old units (${o.total})` : `وحدات قديمة (${o.total})`}</h2></summary>
  <div class="stack">
  <p class="muted">${en ? "Nobody has confirmed these for 21 days. Mark each one: still available, sold or archived." : "محدش أكدها بقالها 21 يوم. اختار لكل وحدة: لسه متاحة، اتباعت، أو أرشيف."}</p>
  <ul class="rows">${o.items.map((u) => html`<li><a class="listrow" href="${url(u.code)}"><span><b>${u.code}</b> · ${u.line}</span><span class="muted">${u.hidden ? (en ? "hidden" : "مخفية") : en ? `${u.days} days` : arCount(u.days, "يوم", "يومين", "أيام")}</span></a>${u.hidden ? "" : statusForm(u.code, en, csrf, back)}</li>`)}</ul>
  ${o.total > o.items.length ? html`${Kit.button({ href: "/app/units?status=active&old=1", label: en ? `${o.total - o.items.length} more` : `${o.total - o.items.length} كمان`, variant: "quiet", size: "sm" })}` : ""}
  </div>
</details>`;
}

/** "572750.00 EGP" -> "572,750 EGP": thousands commas, cents only when there are any (the app's fmtHomeMoney). */
function moneyText(raw) {
  return String(raw).replace(/(\d+(?:\.\d+)?)\s*([A-Z]{3})\b/g, (_, digits, currency) => {
    const n = Number(digits);
    if (!Number.isFinite(n)) return `${digits} ${currency}`;
    return `${Number.isInteger(n) ? n.toLocaleString("en-US") : n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;
  });
}

function infoCards(c, en, solo = false) {
  const rows = [];
  if (c.target) {
    const t = c.target;
    const parts = [];
    if (t.targetDeals) parts.push(en ? `${t.deals}/${t.targetDeals} deals` : `${t.deals}/${t.targetDeals} ${t.targetDeals === 1 ? "صفقة" : t.targetDeals === 2 ? "صفقتين" : t.targetDeals <= 10 ? "صفقات" : "صفقة"}`);
    if (t.targetCommission) parts.push(`${t.commission.toLocaleString("en-US")}/${t.targetCommission.toLocaleString("en-US")} ${en ? "EGP" : "جنيه"}`);
    rows.push(html`<li><a class="listrow" href="/app/deals"><span class="today-card-label">${icon("deal", 18)} ${en ? "This month" : "هدف الشهر"}: ${parts.join(" · ")}</span><span class="muted">${en ? `${t.daysLeft} days left` : `فاضل ${arCount(t.daysLeft, "يوم", "يومين", "أيام")}`}</span></a></li>`);
  }
  // Commissions, access requests and owner-name requests are tiles in "What needs attention" above, so they are not repeated here.
  if (c.money) {
    const figure = c.money.received ?? c.money.paid;
    const title = c.money.scope === "agency" ? (solo ? (en ? "Your collections this month" : "تحصيلك الشهر ده") : en ? "Agency collections this month" : "تحصيل الشركة الشهر ده") :
      (en ? "Paid to you this month" : "اتدفع لك الشهر ده");
    // Amounts with thousands commas; the EGP estimate only when another currency is in the total (as in the app).
    const estimate = figure.egp.missing.length ? (en ? "EGP estimate incomplete" : "تقدير الجنيه ناقص") : `≈ ${moneyText(figure.egp.display)}`;
    const amounts = figure.original.map(moneyText).join(" + ");
    const foreign = figure.original.some((amount) => !amount.endsWith(" EGP"));
    rows.push(html`<li><a class="listrow" href="/app/deals?money=1#money-overview"><span class="today-card-label">${icon("money", 18)} ${title}</span>
      <span class="muted" dir="ltr">${figure.original.length ? (foreign ? `${amounts} · ${estimate}` : amounts) : (en ? "No collections yet" : "لسه مفيش تحصيل")}</span></a></li>`);
  }
  for (const ref of c.moneyFollowUps || []) {
    rows.push(html`<li><a class="listrow" href="/app/deals/${encodeURIComponent(ref)}#deal-money">
      <span class="today-card-label">${icon("money", 18)} ${en ? "Collection follow-up" : "متابعة التحصيل"}</span><span dir="ltr">${ref}</span></a></li>`);
  }
  for (const ref of c.moneyHandovers || []) {
    rows.push(html`<li><a class="listrow" href="/app/deals/${encodeURIComponent(ref)}#deal-money">
      <span class="today-card-label">${icon("money", 18)} ${en ? "Confirm handover" : "أكد الاستلام"}</span><span dir="ltr">${ref}</span></a></li>`);
  }
  // More than two payouts read as one row (the same in the app), opening the money overview.
  const payouts = c.moneyPayouts || [];
  if (payouts.length > 2) {
    rows.push(html`<li><a class="listrow" href="/app/deals?money=1#money-overview" data-payouts="${payouts.length}">
      <span class="today-card-label">${icon("money", 18)} ${en ? `${payouts.length} commissions ready to pay` : arCount(payouts.length, "عمولة جاهزة للصرف", "عمولتين جاهزين للصرف", "عمولات جاهزة للصرف")}</span></a></li>`);
  } else for (const ref of payouts) {
    rows.push(html`<li><a class="listrow" href="/app/deals/${encodeURIComponent(ref)}#deal-money">
      <span class="today-card-label">${icon("money", 18)} ${en ? "Payout ready" : "عمولة جاهزة للصرف"}</span><span dir="ltr">${ref}</span></a></li>`);
  }
  return rows.length ? html`<section class="ui-card today-info" data-today-card="info"><ul class="rows">${rows}</ul></section>` : "";
}

/** The info cards of a person's Today (old units are data entry's, shown on their units page). */
function render(cards, en, solo = false) {
  return infoCards(cards, en, solo);
}

function performance({ broker, scope, window, agenda, figures, en, part }) {
  const link = (s, w) => `/app/?scope=${s}&window=${w}&agenda=${agenda}`;
  const primary = Today.homeScope(broker);
  const labels = en ? { agency: "Agency", team: "Team", me: "Me" } : { agency: "الشركة", team: "الفريق", me: "أنا" };
  const switcher = primary !== Today.homeScope(broker, "me")
    ? seg(en ? "Scope" : "نطاق العرض", [primary, "me"].map(s => [link(s, window), labels[s]]), link(scope, window))
    : html`<b>${labels[scope]}</b>`;
  // The scope switch sits at the top of Today (it sets every card's scope); the period switch stays with the figures at the bottom.
  if (part === "scope") return html`<div class="row between home-controls" data-home-scope>${switcher}</div>`;
  const controls = html`<div class="row between home-controls"><h2>${en ? "Performance" : "الأداء"}</h2>${monthPeriods(en, window, w => link(scope, w))}</div>`;
  if (!figures) return html`${controls}<p role="alert">${en ? "Could not load performance." : "معرفناش نحمّل الأرقام."} ${Kit.button({ label: en ? "Retry" : "جرّب تاني", variant: "quiet", data: { "retry": true } })}</p>`;
  const { from, to } = figures.leads;
  const range = new URLSearchParams({ from, to });
  const suffix = scope === "team" ? "&team=members" : scope === "me" ? "&mine=1" : "";
  const items = [
    ["leads", "leads", en ? "New leads" : "ليدز جديدة"],
    ["primary", "building", en ? "Primary sales" : "مبيعات برايمري"],
    ["resale", "deal", en ? "Resale sales" : "مبيعات ريسيل"],
    ["leases", "key", en ? "Leases signed" : "عقود إيجار"]
  ];
  return html`${controls}<div class="home-performance">${items.map(([key, glyph, label]) => {
    const href = key === "leads" ? `/app/leads?tab=all&${range}${suffix}` : `/app/deals?counted=1&home=${key}&scope=${scope}&${range}`;
    const { total, values } = figures[key];
    return html`<a href="${href}" data-performance="${key}"><span>${icon(glyph,16)} ${label}</span><strong>${total}</strong>${require("./views/charts").sparkline(values, label)}</a>`;
  })}</div>`;
}

/**
 * The live lead card on Today (services/liveLeads.js, the same data as the app's home): brokers and team leads see new
 * leads waiting for first contact with the working time left before they move; owners and managers see leads with no
 * broker and the broker to suggest. Refreshes itself every 30 seconds, and after a save on Home (the "homeChanged" event).
 * back: the Home address to come back to (scope, window, agenda filter and page); its buttons post in place where script
 * runs (the server answers with "homeChanged") and as plain forms that come back to `back` where it does not.
 */
function liveLeadsCard(live, en, csrf = "", scope = "", back = "") {
  const home = back || `/app/${scope ? `?scope=${encodeURIComponent(scope)}` : ""}`;
  const query = home.includes("?") ? home.slice(home.indexOf("?") + 1) : "";
  const shell = (inner) => html`<section class="ui-card live-leads" data-live-leads hx-get="/app/?live=1${query ? `&${query}` : ""}" hx-select="[data-live-leads]" hx-trigger="every 30s, homeChanged from:body" hx-swap="outerHTML">${inner}</section>`;
  if (!live?.items?.length) return shell("");
  const hidden = html`<input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="back_to" value="${home}"><input type="hidden" name="home" value="1">`;
  const lead = (ref) => `/app/leads/${encodeURIComponent(ref)}`;
  const mins = (n) => (en ? `${n} min` : arCount(n, "دقيقة", "دقيقتين", "دقايق"));
  const waited = (n) => (en ? `Waiting ${waitedFor(n, en)}` : `مستني من ${waitedFor(n, en)}`);
  const timerOf = (it) => {
    const t = it.timer;
    if (!t) return html`<p class="live-lead-time" data-tone="warn">${waited(it.waitingMinutes)}</p>`;
    if (!t.running) return html`<p class="live-lead-time">${en ? `Timer starts ${t.startsAt}` : `العداد هيبدأ ${t.startsAt}`}</p>`;
    const left = Math.ceil(t.secondsLeft / 60);
    const share = t.totalSeconds ? t.secondsLeft / t.totalSeconds : 0;
    const tone = share <= 0.1 ? "bad" : share <= 0.5 ? "warn" : "ok";
    return html`<div class="ui-prog live-lead-time" data-tone="${tone}"><span>${left > 0 ? (en ? `Moves to a colleague in ${mins(left)}` : `هيتحول لبروكر تاني بعد ${mins(left)}`) : (en ? "Moving now" : "بيتحول دلوقتي")}</span>
      <progress max="${t.totalSeconds}" value="${t.secondsLeft}" aria-label="${en ? "Time left" : "الوقت الباقي"}"></progress></div>`;
  };
  // Each write carries the version shown, so a change made meanwhile comes back as a conflict, not silently overwritten.
  const hid = (it) => html`${hidden}<input type="hidden" name="version" value="${it.version ?? ""}">`;
  const row = (it) => html`<li class="live-lead" data-live-lead="${it.ref}">
    <a class="live-lead-head" href="${lead(it.ref)}"><b>${it.name}</b>${it.broker && !it.broker.me ? html` · <span>${it.broker.name}</span>` : ""}</a>
    <p class="muted ui-small">${[it.source, it.want].filter(Boolean).join(" · ") || (en ? "New lead" : "ليد جديد")}</p>
    ${live.kind === "assign" ? html`<p class="live-lead-time" data-tone="warn">${waited(it.waitingMinutes)}</p>` : timerOf(it)}
    <div class="row actions">
      ${it.phone ? html`<a class="ui-iconbtn" href="tel:+${String(it.phone).replace(/\D/g, "")}" aria-label="${en ? "Call" : "اتصال"}" title="${en ? "Call" : "اتصال"}">${icon("phone", 16)}<span class="live-word">${en ? "Call" : "اتصل"}</span></a><a class="ui-iconbtn" href="https://wa.me/${String(it.phone).replace(/\D/g, "")}" target="_blank" rel="noopener" aria-label="${en ? "WhatsApp" : "واتساب"}" title="${en ? "WhatsApp" : "واتساب"}">${icon("chat", 16)}<span class="live-word">${en ? "WhatsApp" : "واتساب"}</span></a>` : ""}
      ${live.kind === "assign" ? html`
        ${live.suggested ? html`<form method="post" action="${lead(it.ref)}/assign" hx-post="${lead(it.ref)}/assign" hx-swap="none">${hid(it)}<input type="hidden" name="broker" value="${live.suggested.id}">${Kit.button({ label: en ? `Assign to ${live.suggested.name}` : `سلّمه لـ ${live.suggested.name}`, size: "sm" })}</form>` : ""}
        ${Kit.button({ href: `${lead(it.ref)}#assign`, label: en ? "Choose broker" : "اختار بروكر", variant: "quiet", size: "sm" })}
        <form method="post" action="${lead(it.ref)}/claim" hx-post="${lead(it.ref)}/claim" hx-swap="none">${hid(it)}${Kit.button({ label: en ? "Take it" : "استلمه", variant: "quiet", size: "sm" })}</form>`
      : html`
        <form method="post" action="${lead(it.ref)}/contacted" hx-post="${lead(it.ref)}/contacted" hx-swap="none">${hid(it)}${Kit.button({ label: en ? "I reached them" : "كلمته", size: "sm" })}</form>
        <form method="post" action="${lead(it.ref)}/contacted" hx-post="${lead(it.ref)}/contacted" hx-swap="none">${hid(it)}<input type="hidden" name="outcome" value="no_answer">${Kit.button({ label: en ? "No answer" : "مردش", variant: "quiet", size: "sm" })}</form>
        ${it.broker && !it.broker.me ? html`${Kit.button({ href: `${lead(it.ref)}#assign`, label: en ? "Reassign" : "حوّله", variant: "quiet", size: "sm" })}<form method="post" action="${lead(it.ref)}/claim" hx-post="${lead(it.ref)}/claim" hx-swap="none">${hid(it)}${Kit.button({ label: en ? "Take it" : "استلمه", variant: "quiet", size: "sm" })}</form>` : ""}`}
    </div>
  </li>`;
  const title = live.kind === "assign" ? (en ? "Leads waiting for a broker" : "ليدز مستنية بروكر") : (en ? "New leads to contact" : "ليدز جديدة تكلمها");
  return shell(html`<div class="ui-card-head"><h2 tabindex="-1">${title} · ${live.total}</h2>
    ${live.kind === "assign" && live.total >= 2 ? html`<form method="post" action="/app/leads/distribute-unassigned"><input type="hidden" name="_csrf" value="${csrf}">${Kit.button({ label: en ? "Distribute equally" : "وزّع بالتساوي", variant: "quiet", size: "sm" })}</form>` : ""}</div>
    <ul class="rows">${live.items.map(row)}</ul>
    ${live.more ? html`${Kit.button({ href: `/app/leads?queue=${live.kind === "assign" ? "unassigned" : "uncontacted"}${live.mineOnly ? "&mine=1" : ""}`, label: en ? `${live.more} more` : `${live.more} كمان`, variant: "quiet", size: "sm" })}` : ""}`);
}


/** Where a "Start here" row opens, and its button (services/dailyList.js). */
function startLinks(it) {
  if (it.kind === "broker") return { open: `/app/leads?tab=overdue_calls&broker=${it.broker}`, go: `/app/leads?tab=overdue_calls&broker=${it.broker}` };
  if (it.kind === "review") return { open: "/app/review", go: "/app/review" };
  if (it.kind === "unit") return { open: url(it.code), go: url(it.code) };
  const lead = `/app/leads/${encodeURIComponent(it.ref)}`;
  return { open: lead, go: it.action === "call" ? `tel:+${String(it.phone).replace(/\D/g, "")}` : it.action === "result" ? `${lead}#viewing` : it.action === "matches" ? `${lead}#requests` : lead };
}

/** One numbered row: who, why, one button. It opens to show what else is due, and the other steps. */
function startRow(it, n, { en, csrf, back }) {
  const { open, go } = startLinks(it);
  const lead = `/app/leads/${encodeURIComponent(it.ref || "")}`;
  const post = (path, label, extra = "") => html`<form method="post" action="${lead}/${path}" hx-post="${lead}/${path}" hx-swap="none"><input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="version" value="${it.version}"><input type="hidden" name="home" value="1"><input type="hidden" name="back_to" value="${back}">${extra}${Kit.button({ label, variant: "quiet", size: "sm" })}</form>`;
  const head = html`<span class="agenda-icon ${it.tone}" aria-hidden="true">${n}</span><span><b><bdi>${it.name}</bdi></b><span class="muted"><bdi>${it.reason}</bdi></span></span>`;
  const steps = it.ref ? [
    it.done === "contacted" ? html`${post("contacted", en ? "I reached them" : "كلمته")}${post("contacted", en ? "No answer" : "مردش", html`<input type="hidden" name="outcome" value="no_answer">`)}` : "",
    it.done === "follow_up" ? post("follow-up/done", en ? "Done" : "خلصت") : "",
    it.phone ? Kit.button({ href: `https://wa.me/${String(it.phone).replace(/\D/g, "")}`, label: en ? "WhatsApp" : "واتساب", icon: "chat", variant: "quiet", size: "sm", attrs: { target: "_blank", rel: "noopener" } }) : "",
    it.done ? Kit.button({ href: `${lead}#follow-up`, label: en ? "Set follow-up" : "حدد متابعة", variant: "quiet", size: "sm" }) : "",
    Kit.button({ href: open, label: en ? "Open lead" : "افتح الليد", variant: "quiet", size: "sm" })
  ] : null;
  return html`<article class="ui-card task start-row" data-start="${it.id}">
    ${steps ? html`<details class="grow" data-ease="start"><summary>${head}</summary><div class="stack">${(it.details || []).map((line) => html`<span class="muted">${line}</span>`)}<div class="ui-row">${steps}</div></div></details>` : html`<a class="grow" href="${open}">${head}</a>`}
    ${Kit.button({ href: go, label: it.actionLabel, size: "sm", data: { "start-action": it.action } })}
  </article>`;
}

const startRows = (start, o) => html`${start.summary ? html`<p class="ui-muted" data-start-summary>${start.summary}</p>` : ""}${start.items.map((it, i) => startRow(it, i + 1, o))}`;

/** "Start here" for those with no agenda of their own on screen: late leads by broker (managers, team leads), or data entry's work. */
function startHere(start, o) {
  if (!start || start.failed || !start.items.length) return "";
  const title = start.kind === "brokers" ? (o.en ? "Late calls by broker" : "المكالمات المتأخرة لكل بروكر") : o.en ? "Start here" : "ابدأ من هنا";
  return html`<section class="stack" id="start-here" data-start-here data-today hx-get="${o.back}" hx-select="[data-today]" hx-trigger="homeChanged from:body" hx-swap="outerHTML"><h2 tabindex="-1">${title}</h2>${startRows(start, o)}</section>`;
}

module.exports = { startHere, startRows, liveLeadsCard, moneyText, priorities, render, oldUnitsCard, performance };
