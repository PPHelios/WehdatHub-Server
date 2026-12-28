// web/html.js — Server-side HTML: an escaping tagged template and the page layout (RTL by default)
"use strict";

const { BRAND } = require("../domain/brand");

class SafeHtml {
  constructor(text) {
    this.text = text;
  }
  toString() {
    return this.text;
  }
}

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "`": "&#96;" };

/** Escapes text for HTML content and quoted attributes. */
function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"'`]/g, (c) => ESC[c]);
}

function render(value) {
  if (value === null || value === undefined || value === false) return "";
  if (value instanceof SafeHtml) return value.text;
  if (Array.isArray(value)) return value.map(render).join("");
  return escapeHtml(value);
}

/** html`<p>${text}</p>`: every interpolated value is escaped unless it is already SafeHtml (or an array of it). */
function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += render(values[i]) + strings[i + 1];
  return new SafeHtml(out);
}

/** Marks trusted markup (never use on user input). */
const raw = (text) => new SafeHtml(String(text ?? ""));

/** A phone number kept left-to-right inside RTL text (the "+" and digits would otherwise render reversed). */
const phoneLtr = (value) => html`<bdi dir="ltr">${value}</bdi>`;
const phoneOrText = (value) => /^(?=.*\p{Nd})[+\p{Nd}\s().-]+$/u.test(value ?? "") ? phoneLtr(value) : value;

/** JSON text for an attribute; html`` escapes it once when interpolated. */
const jsonAttr = (obj) => JSON.stringify(obj);

const HTMX_CONFIG = { includeIndicatorStyles: false, allowEval: false, allowScriptTags: false, selfRequestsOnly: true, historyCacheSize: 0 };

/**
 * Full page. lang "ar" renders RTL; assets(name) gives the versioned static path.
 * @param {Object} p - { title, lang, body, assets, csrf, broker, nav, help, head, robots, unread }; help = the "?" tip's key when it is not nav
 */
function layout({ title, lang = "ar", body, assets, csrf = null, broker = null, nav = null, help = undefined, head = null, robots = "noindex, nofollow", scripts = true, manifest = true, theme = false, unread = 0, langSwitch = false, path = "", aiOff = [], planBanner = null, fromApp = false }) {
  const en = lang === "en";
  const crm = Boolean(broker) && require("../lib/authz").isCrmOwner(broker);
  const tab = broker ? (crm ? crmTabOf(path) : tabOf(path, nav)) : null;
  return html`<!doctype html>
<html lang="${en ? "en" : "ar"}" dir="${en ? "ltr" : "rtl"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="${robots}">
<meta name="theme-color" content="${BRAND.colors.brand}">
<meta name="htmx-config" content="${jsonAttr(HTMX_CONFIG)}">
${csrf ? html`<meta name="csrf-token" content="${csrf}">` : ""}
<title>${title ? `${title} · ${BRAND.name}` : BRAND.name}</title>
${manifest ? html`<link rel="manifest" href="/app/manifest.webmanifest">` : ""}
<link rel="icon" href="${assets(BRAND.logo)}" type="image/svg+xml">
<link rel="apple-touch-icon" href="${assets("icons/icon-192.png")}">
${scripts || theme ? html`<script src="${assets("theme.js")}"></script>
` : ""}<link rel="preload" href="${assets("fonts/readex-arabic.woff2")}" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="${assets("fonts/readex-latin.woff2")}" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${assets("app.css")}">
<link rel="stylesheet" href="${assets("ui.css")}">
${head || ""}
${scripts ? html`<script src="${assets("htmx.min.js")}" defer></script>
<script src="${assets("carousel.js")}" defer></script>
<script src="${assets("app.js")}" defer></script>
<script src="${assets("slots.js")}" defer></script>
<script src="${assets("busy.js")}" defer></script>
<script src="${assets("charts.js")}" defer></script>
<script src="${assets("ui.js")}" defer></script>
<script src="${assets("board.js")}" defer></script>
<script src="${assets("saveBar.js")}" defer></script>
<script src="${assets("voice.js")}" defer></script>
${require("../lib/staging").isStaging() ? html`<script src="${assets("staging.js")}" defer></script>` : ""}` : ""}
</head>
<body${broker ? raw(' class="has-tabbar"') : ""}${broker?.sample_of ? raw(` data-sample="${require("../services/sampleOffice").viewOnly(lang)}" data-sample-exit="${en ? "My account" : "حسابي"}"`) : ""}${aiOff.length ? raw(` data-ai-off="${aiOff.join(",")}" data-ai-off-hint="${lang === "en" ? "Switched off by your agency owner" : "مقفول من مالك الشركة"}"`) : ""}>
${broker ? html`<a class="skip-main" href="#main">${en ? "Skip to content" : "روح للمحتوى"}</a>` : ""}
${stagingBar(lang)}
${broker || nav || langSwitch ? topBar({ broker, nav, help, lang, unread, tab, path, fromApp }) : ""}
${broker && planBanner ? html`<div class="plan-banner plan-${planBanner.phase}" role="alert" data-plan-banner="${planBanner.phase}">${planBanner.text}${planBanner.url ? html` <a href="${planBanner.url}">${planBanner.cta}</a>` : ""}</div>` : ""}
${broker?.sample_of ? require("./views/tourCard").tourCard(broker, lang, path) : ""}
<main id="main"${["leads", "requests"].includes(nav) || path.split("?")[0] === "/app/compare" ? raw(' class="clients-workspace"') : ""}${broker ? raw(' tabindex="-1"') : ""}>${broker ? html`${pageBar({ nav, lang, tab, path, crm, hubTab: !crm && onHubTab(broker, path) })}${crm ? "" : hubTabs(broker, lang, path)}` : ""}${body}</main>
${broker ? footer(broker, lang) : ""}
${broker ? (crm ? crmTabBar(tab, lang) : tabBar(broker, tab, lang)) : ""}
${broker ? sideMenu(broker, tab, lang, { crm, path }) : ""}
<div class="toast" data-toast-box role="status" aria-live="polite" hidden></div>
</body>
</html>`;
}

// Where ← Back goes without history: a sub-page returns to its list, the rest to the home page.
// A figure with nothing in it ("0", "0 EGP", "—") is not shown. A "0%" rate is a real result and stays.
const isBlankFigure = (v) => !/[1-9١-٩%]/.test(String(v ?? ""));

const BACK = { search: "/app/search", units: "/app/units", leads: "/app/leads", deals: "/app/deals", catalogue: "/app/catalogue" };

/** Onboarding: the "?" of the top bar on a main screen (3-4 steps, domain/onboarding.js). */
function screenTip(nav, lang) {
  const en = lang === "en";
  const { tip, GUIDES } = require("../domain/onboarding");
  const { icon } = require("./icons");
  const steps = (nav && tip(nav, lang)) || [];
  return html`<details class="tip"${steps.length ? html` data-tip="${nav}"` : ""}><summary class="iconbtn" title="${en ? "Help" : "مساعدة"}" aria-label="${steps.length ? (en ? "How this page works" : "إزاي الصفحة دي بتشتغل") : en ? "Help" : "مساعدة"}">${icon("help", 22)}</summary><div class="tip-body">${steps.length ? html`<b>${en ? "How it works" : "إزاي تستخدمها"}</b><ol>${steps.map((s) => html`<li>${s}</li>`)}</ol>` : ""}${GUIDES[nav] ? html`<span class="tip-more"><a href="/app/guide?page=${GUIDES[nav]}">${icon("book", 18)} ${en ? "The guide, with pictures" : "الشرح بالصور"}</a></span>` : ""}<a href="/app/report">${icon("bug", 18)} ${en ? "Report a problem" : "بلّغ عن مشكلة"}</a></div></details>`;
}

/** One slim row above the page: Back, on pages below a bottom-bar place. The screen's "?" tip is in the top bar. */
function pageBar({ nav, lang, tab, path, crm = false, hubTab = false }) {
  const en = lang === "en";
  // A bottom-bar place has no Back, except search results (Back returns to the search form).
  const [bare, query = ""] = String(path || "").split("?");
  const root = (crm ? CRM_ROOTS : TAB_ROOTS).has(bare.replace(/\/+$/, "") || "/app") && !(nav === "search" && /(^|&)(q|f)=/.test(query));
  const results = nav === "search" && /(^|&)(q|f)=/.test(query);
  // A page that is one of its section's tabs needs no Back (the tabs lead back), except search results.
  const back = nav && !root && (!hubTab || results) ? html`<a class="backlink" data-back href="${BACK[nav] || "/app/"}">${require("./icons").icon("back", 18)} ${en ? "Back" : "رجوع"}</a>` : "";
  return back ? html`<div class="pagebar">${back}</div>` : "";
}

function footer(broker, lang) {
  const en = lang === "en";
  const support = require("../services/onboarding").supportUrl();
  // "Report a problem" is under the "?" of the top bar, so pages end with their own content.
  return support ? html`<footer class="foot muted"><a href="${support}" target="_blank" rel="noopener" data-support>${en ? "Talk to a person" : "كلّم حد من فريقنا"}</a></footer>` : "";
}

// The menu of every role comes from lib/navSpec.js (the app reads the same data on /me): this file only draws it.
const NavSpec = require("../lib/navSpec");
// Pages that need a laptop-sized screen (the import tools): marked so the phone's More list can hide them.
const DESKTOP_ONLY = new Set(["import", "leadimport"]);
// The session's rights (data entry only) and workspace (lib/workspace.js) travel on the broker, so the website's menu matches the app's /me nav.
const forBroker = (broker) => NavSpec.forBroker(broker, { rights: broker?.rights || null, workspace: broker?.workspace || null });
const webTab = (t) => ({ key: t.key, href: t.web, ar: t.label.ar, en: t.label.en, icon: t.icon, fab: Boolean(t.fab) });

const TAB_ITEM_KEY = { leads: "leads", units: "units", team: "team", search: "search", owners: "owners", settings: "settings", dashboard: "dashboard", calendar: "calendar", owner: "owner", alerts: "notifications" };

/** The side menu's sections: navSpec's groups as they are, without the Add row (the side menu draws Add as its own button). */
const webItem = (i) => ({ key: i.key, href: i.web, en: i.label.en, ar: i.label.ar, icon: i.icon, desktop: DESKTOP_ONLY.has(i.key), onBar: i.onBar, inside: i.inside, family: i.family, row: i.row });
/** An item as its menu row shows it (the reports row carries the section's name). */
const menuRow = (i) => (i.row ? { ...i, en: i.row.en, ar: i.row.ar } : i);
function webSections(nav) {
  return nav.groups.map((g) => ({ key: g.key, label: g.label, items: g.items.filter((i) => i.web && i.key !== "add").map(webItem) })).filter((section) => section.items.length);
}

function currentWebItem(sections, path) {
  const [bare, query = ""] = String(path || "").split("?");
  const current = bare.replace(/\/+$/, "");
  const items = sections.flatMap((section) => section.items);
  // An item whose link names a tab (?tab=portal) is current only on that tab.
  const withQuery = items.find((item) => item.href.includes("?") && item.href === `${current}?${query}`);
  if (withQuery) return withQuery;
  return items.filter((item) => !item.href.includes("?") && (current === item.href || current.startsWith(item.href + "/")))
    .sort((a, b) => b.href.length - a.href.length)[0];
}

function moreGroups(broker) {
  return forBroker(broker)
    .groups.map((g) => ({
      key: g.key,
      label: g.label,
      items: g.items.filter((i) => i.web && !i.onBar && !i.inside).map((i) => menuRow(webItem(i)))
    }))
    .filter((g) => g.items.length);
}

const navFor = (broker) => moreGroups(broker).flatMap((g) => g.items.map((i) => ({ ...i, group: g.key })));

/** The tabs of the page's family (Deals: Deals, Commissions, Leases), or none. */
function hubTabItems(broker, path) {
  const nav = forBroker(broker);
  const sections = webSections(nav);
  const current = currentWebItem(sections, path);
  const group = sections.find((section) => section.items.includes(current));
  // Settings and its subpages provide their own navigation.
  if (group?.key === "settings") return null;
  // Lead rules lives in a panel on Team. The menu can still link directly to that panel.
  const family = current && sections.flatMap((section) => section.items).filter((item) => item.family === current.family);
  const tabs = (family || []).filter((item) => item.key !== "leadrules");
  // The section's extra tabs from navSpec (the Projects hub: prices and the assistant on projects).
  for (const x of (group && current.family === "projects" && nav.hubExtras?.[group.key]) || []) if (x.web) tabs.push(webItem(x));
  return tabs.length < 2 ? null : { tabs, group, current };
}

/** True on a page that is itself one of its hub's tabs: the tabs already lead back, so it needs no Back link. */
function onHubTab(broker, path) {
  const hub = broker ? hubTabItems(broker, path) : null;
  const bare = String(path || "").split("?")[0].replace(/\/+$/, "");
  return Boolean(hub && hub.tabs.some((item) => item.href.split("?")[0] === bare));
}

function hubTabs(broker, lang, path) {
  const hub = hubTabItems(broker, path);
  if (!hub) return "";
  const { tabs, group, current } = hub;
  return require("./views/ui").tabBar(lang === "en" ? "Related pages" : "صفحات مرتبطة",
    tabs.map((item) => [item.href, item[lang], item === current]),
    { cls: "hub-tabs", data: { hub: group.key } });
}

// The bottom bar: five places per role (lib/navSpec.js), the centre one is the role's main shortcut.

const TAB_ROOTS = new Set(["/app", "/app/search", "/app/add", "/app/leads", "/app/units", "/app/team", "/app/dashboard", "/app/more"]);

/** Which bottom-bar place a page belongs to (by its path, else its nav key). */
function tabOf(path, nav) {
  const p = String(path || "").split("?")[0].replace(/\/+$/, "") || "/app";
  if (p === "/app") return "home";
  if (/^\/app\/calendar(\/|$)/.test(p)) return "calendar";
  if (/^\/app\/(units\/new|leads\/new|deals\/new|add|import|leads\/import)(\/|$)/.test(p)) return "add";
  if (/^\/app\/(search|searches|ask|compare|map)(\/|$)/.test(p)) return "search";
  if (/^\/app\/leads(\/|$)/.test(p)) return "leads";
  if (/^\/app\/units(\/|$)/.test(p)) return "units";
  if (/^\/app\/team(\/|$)/.test(p)) return "team";
  if (/^\/app\/dashboard(\/|$)/.test(p)) return "dashboard";
  if (/^\/app\/owners(\/|$)/.test(p)) return "owners";
  if (/^\/app\/settings(\/|$)/.test(p)) return "settings";
  return nav === "search" ? "search" : nav === "leads" ? "leads" : nav === "units" ? "units" : "more";
}

function tabBar(broker, at, lang) {
  const en = lang === "en";
  const { icon } = require("./icons");
  const dataEntry = require("../lib/authz").isDataEntry(broker);
  const tabs = tabsFor(broker);
  // Today is the Search place; a page with no place of its own is under More.
  const place = at === "home" ? "search" : at;
  const tab = tabs.some((t) => t.key === place) ? place : "more";
  return html`<nav class="tabbar${dataEntry ? " de" : ""}" aria-label="${en ? "Main" : "القائمة الرئيسية"}">${tabs.map((t) =>
    t.fab
      ? html`<a class="fab" href="${t.href}" aria-label="${en ? t.en : t.ar}"${t.key === tab ? raw(' aria-current="page"') : ""}>${icon(t.icon, 28)}<span class="fab-label">${en ? t.en : t.ar}</span></a>`
      : html`<a href="${t.href}" data-tab="${t.key}"${t.key === tab ? raw(' aria-current="page"') : ""}>${icon(t.icon)}<span>${en ? t.en : t.ar}</span></a>`
  )}</nav>`;
}


/** The bottom-bar places this role sees (lib/navSpec.js): the same places as the app's tabs. */
const tabsFor = (broker) => forBroker(broker).tabs.filter((t) => t.web).map(webTab);

function sideMenu(broker, tab, lang, { crm = false, path = "" } = {}) {
  const en = lang === "en";
  const { icon } = require("./icons");
  const Authz = require("../lib/authz");
  const dataEntry = Boolean(broker) && Authz.isDataEntry(broker);
  const canAddUnits = !crm && broker?.rights?.addUnits !== false;
  const nav = forBroker(broker);
  const cleanPath = String(path || "").split("?")[0].replace(/\/+$/, "") || "/app";
  const onAddUnit = cleanPath === "/app/units/new";
  const link = (n, current) => html`<a href="${n.href}"${current ? raw(' aria-current="page"') : ""}>${icon(n.icon, 20)}<span>${en ? n.en : n.ar}</span></a>`;

  // Follow the app's primary destination order. Keep creation shortcuts together.
  const addUnitShortcut = canAddUnits && !dataEntry
    ? { key: "addunit", itemKey: "addunit", href: "/app/units/new", icon: "building", en: "Add a unit", ar: "إضافة وحدة" }
    : null;
  const roleShortcuts = nav.tabs
    .filter((t) => t.web && t.key !== "add" && t.key !== "more")
    .map((t) => ({ ...webTab(t), itemKey: TAB_ITEM_KEY[t.key] || t.key }));
  const shortcuts = addUnitShortcut ? [...roleShortcuts, addUnitShortcut] : roleShortcuts;

  // Exclude shortcut targets from the menus below so no link is duplicated.
  const shortcutKeys = new Set(shortcuts.map((s) => s.itemKey).filter(Boolean));
  const sections = webSections(nav);
  const sectionItem = currentWebItem(sections, path);
  // A folded page marks the row it is folded under.
  const rowKey = sectionItem && (sectionItem.inside || sectionItem.key);
  const menus = sections
    .map((s) => ({ ...s, items: s.items.filter((i) => !shortcutKeys.has(i.key) && !i.inside).map(menuRow) }))
    .filter((s) => s.items.length);

  // The CRM owner's shortcuts are tabs of one page, so their bar says which is open, not the path.
  const activeShortcut = crm
    ? shortcuts.find((s) => s.key === tab)
    : onAddUnit && addUnitShortcut
    ? addUnitShortcut
    : sectionItem
      ? shortcuts.find((s) => s.itemKey === rowKey)
      : shortcuts.find((s) => (s.key === "search" && cleanPath === "/app") || cleanPath === s.href || cleanPath.startsWith(s.href + "/") || (s.key === tab && !onAddUnit));
  const currentMenu = activeShortcut || onAddUnit
    ? null
    : menus.flatMap((s) => s.items).find((i) => i.key === (rowKey || tab));

  return html`<nav class="sidemenu" aria-label="${en ? "Menu" : "القائمة"}">
  ${crm ? "" : html`<a class="side-add" href="${dataEntry ? "/app/units/new" : "/app/add"}"${dataEntry && onAddUnit ? raw(' aria-current="page"') : ""}>${icon("plus", 20)}<span>${dataEntry ? (en ? "Add a unit" : "إضافة وحدة") : (en ? "Add" : "إضافة")}</span></a>`}
  ${shortcuts.map((s) => link(s, s === activeShortcut))}
  ${menus.length ? raw('<hr class="side-sep">') : ""}
  ${menus.map((m) => {
    if (m.items.length === 1) {
      const only = m.items[0];
      return link(only, only === currentMenu);
    }
    const open = m.items.includes(currentMenu);
    return html`<details class="side-group" data-group="${m.key}"${open ? raw(" open") : ""}><summary aria-expanded="${open ? "true" : "false"}">${icon(m.items[0].icon, 18)}<span>${m.label[en ? "en" : "ar"]}</span></summary>${m.items.map((n) => link(n, n === currentMenu))}</details>`;
  })}
</nav>`;
}

// The CRM owner's own bottom bar: Today · Agencies · Money · Inbox · Growth · More.
const CRM_BAR = (() => {
  const base = NavSpec.TABS.crm.map(webTab);
  const moreIdx = base.findIndex((t) => t.key === "more");
  const growth = { key: "growth", ar: "النمو", en: "Growth", icon: "trend", href: "/app/owner?tab=growth" };
  if (moreIdx >= 0) base.splice(moreIdx, 0, growth);
  else base.push(growth);
  return base;
})();
const CRM_ROOTS = new Set(["/app", "/app/owner", "/app/owner/board", "/app/owner/searches", "/app/failures", "/app/notifications", "/app/settings", "/app/more"]);
const CRM_OWNER_TABS = { today: "owner", agencies: "agencies", money: "money", problems: "problems", growth: "growth", quality: "growth" };

/** Which place of the CRM owner's bar a page belongs to ("" on their home, which the logo opens). */
function crmTabOf(path) {
  const [bare, query = ""] = String(path || "").split("?");
  const p = bare.replace(/\/+$/, "") || "/app";
  if (p === "/app") return "";
  if (p === "/app/owner") { const at = new URLSearchParams(query).get("tab") || "today"; return Object.hasOwn(CRM_OWNER_TABS, at) ? CRM_OWNER_TABS[at] : "more"; }
  if (/^\/app\/owner\/agencies\//.test(p)) return "agencies";
  return "more";
}

function crmTabBar(tab, lang) {
  const en = lang === "en";
  const { icon } = require("./icons");
  return html`<nav class="tabbar crm" aria-label="${en ? "Main" : "القائمة الرئيسية"}">${CRM_BAR.map(
    (t) => html`<a href="${t.href}" data-tab="${t.key}"${t.key === tab ? raw(' aria-current="page"') : ""}>${icon(t.icon)}<span>${en ? t.en : t.ar}</span></a>`
  )}</nav>`;
}

function testRoleForm(broker, lang) {
  const en = lang === "en";
  const TestRole = require("../lib/testRole");
  const names = { owner: en ? "Owner" : "مالك", manager: en ? "Manager" : "مدير", team_lead: en ? "Team lead" : "تيم ليد", broker: en ? "Broker" : "بروكر", data_entry: en ? "Data entry" : "مدخل بيانات" };
  return html`<form method="post" action="/app/test-role" class="test-role" data-test-role><label><span class="sr-only">${en ? "Test role" : "دور التجربة"}</span><select name="role" data-autosubmit>${TestRole.ROLES.map((r) => html`<option value="${r}"${r === ((broker.test_real || broker).home_role || (broker.test_real || broker).role) ? raw(" selected") : ""}>${names[r]}</option>`)}</select></label><noscript><button type="submit">✓</button></noscript></form>`;
}

/** The user picker (replaces the agency picker): the people of the test agency with the chosen role; picking one acts as them. */
function testActForm(broker, lang) {
  const en = lang === "en";
  const real = broker.test_real || broker;
  const acting = broker.test_real ? broker.id : "me";
  const people = (real.test_people || []).filter((p) => p.id !== real.id);
  return html`<form method="post" action="/app/test-act" class="test-role" data-test-role><label><span class="sr-only">${en ? "Act as" : "اشتغل كـ"}</span><select name="user" data-autosubmit><option value="me"${acting === "me" ? raw(" selected") : ""}>${en ? "Me" : "أنا"} · ${real.name}</option>${people.map((p) => html`<option value="${p.id}"${acting === p.id ? raw(" selected") : ""}>${p.name}</option>`)}</select></label><noscript><button type="submit">✓</button></noscript></form>`;
}

/** The brand name and mark that link home (translate="no": the product name is never machine-translated). */
/** Test accounts: the way to the staging site (live), or the fresh-data button (staging; the way back is in the bar). */
function stagingControls(lang) {
  const en = lang === "en";
  const Staging = require("../lib/staging");
  const url = require("../lib/links").otherSiteUrl();
  if (!Staging.isStaging()) return url ? html`<a class="staging-switch" href="${url}/app/" data-staging-switch>${en ? "Staging" : "التجربة"}</a>` : "";
  return html`<form method="post" action="/app/test-refresh" class="test-role" data-confirm="${en ? "Delete the sample data and load it again around today? What you added here is lost." : "تمسح البيانات التجريبية وتحمّلها من جديد على تاريخ النهارده؟ أي حاجة ضفتها هنا هتتمسح."}"><button type="submit" class="staging-switch">${en ? "Refresh sample data" : "جدّد البيانات"}</button></form>`;
}

/** The coloured bar of the staging site, signed in or not. */
function stagingBar(lang) {
  const Staging = require("../lib/staging");
  if (!Staging.isStaging()) return "";
  const en = lang === "en";
  const url = require("../lib/links").otherSiteUrl();
  return html`<div class="staging-bar" data-staging-bar><span>${en ? "Staging: sample data" : "نسخة التجربة: بيانات للعرض"}</span>${url ? html`<a href="${url}/app/">${en ? "Back to main" : "ارجع للأساسي"}</a>` : ""}</div>`;
}

function brandLink(href, lang, { label = false } = {}) {
  const en = lang === "en";
  const { MARK } = require("./icons");
  return html`<a class="brand" translate="no" href="${href}"${label ? html` aria-label="${en ? "Wehdat Hub" : "وحدات هب"}"` : ""}>${MARK}${en ? html`<span dir="ltr">Wehdat <b>Hub</b></span>` : html`<span>وحدات <b>هب</b></span>`}</a>`;
}

/** The light/dark switch of the top bar (web/static/theme.js drives it). */
function themeToggle(lang) {
  const en = lang === "en";
  const { icon } = require("./icons");
  return html`<button type="button" class="iconbtn theme-toggle" data-theme-toggle aria-label="${en ? "Switch theme" : "تبديل المظهر"}"><span class="ico-sun">${icon("sun", 20)}</span><span class="ico-moon">${icon("moon", 20)}</span></button>`;
}

function switchLangHref(path, lang, fromApp) {
  const next = lang === "en" ? "ar" : "en";
  if (!fromApp) return `?lang=${next}`;
  const query = String(path || "").includes("?") ? String(path).split("?")[1].split("#")[0] : "";
  const cur = new URLSearchParams(query);
  const out = new URLSearchParams();
  for (const key of ["tab", "page"]) {
    const val = cur.get(key);
    if (val && !(key === "page" && val === "subscription")) out.set(key, val);
  }
  out.set("lang", next);
  out.set("app", "1");
  return `?${out.toString()}`;
}

function brandStatic(lang) {
  const en = lang === "en";
  const { MARK } = require("./icons");
  return html`<span class="brand" translate="no" aria-label="${en ? "Wehdat Hub" : "وحدات هب"}">${MARK}${en ? html`<span dir="ltr">Wehdat <b>Hub</b></span>` : html`<span>وحدات <b>هب</b></span>`}</span>`;
}

function topBar({ broker, nav, help = nav, lang, unread = 0, tab = null, path = "", fromApp = false }) {
  const en = lang === "en";
  const { icon } = require("./icons");
  const TestRole = require("../lib/testRole");
  return html`<header class="top">
  ${fromApp ? brandStatic(lang) : brandLink(broker ? "/app/" : "/", lang, { label: true })}
  ${broker && nav === "dashboard" ? html`<form class="desk-search" action="/app/search" role="search">${icon("search", 17)}<input name="q" type="search" aria-label="${en ? "Search inventory" : "بحث في الوحدات"}" placeholder="${en ? "Search inventory" : "بحث في الوحدات"}"></form>
  <a class="desk-profile" href="/app/settings"><span>${Array.from(broker.name || "")[0]}</span>${broker.name}</a>` : ""}
  ${broker && TestRole.canSwitch(broker) ? testRoleForm(broker, lang) : ""}
  ${broker && TestRole.canSwitch(broker) ? testActForm(broker, lang) : ""}
  ${broker && TestRole.canSwitch(broker) ? stagingControls(lang) : ""}
  ${broker ? screenTip(help, lang) : ""}
  ${themeToggle(lang)}
  ${broker
    ? html`<a class="iconbtn bell" id="inbox-bell" href="/app/notifications" aria-label="${en ? "Notifications" : "التنبيهات"}${unread ? ` (${unread > 99 ? "99+" : unread})` : ""}"${nav === "notifications" ? raw(' aria-current="page"') : ""}>${icon("bell")}${unread ? html`<span class="badge" data-unread="${unread}">${unread > 99 ? "99+" : unread}</span>` : ""}</a>
  <a class="iconbtn" href="${tab === "more" ? "/app/" : "/app/more"}" aria-label="${tab === "more" ? (en ? "Close menu" : "اقفل القائمة") : (en ? "More" : "المزيد")}"${tab === "more" ? raw(' aria-current="page" data-menu-close') : ""}>${icon("more")}</a>`
    : html`<a class="lang" data-lang-switch href="${switchLangHref(path, lang, fromApp)}" hreflang="${en ? "ar" : "en"}" lang="${en ? "ar" : "en"}">${en ? "عربي" : "English"}</a>`}
</header>`;
}

/**
 * Gives every POST form of a signed-in page the session's CSRF field (unless it already has one), so a plain
 * form submit passes verifyCsrf like htmx requests do. One field per form: a second would make `_csrf` an array.
 */
function withCsrf(pageHtml, csrf) {
  if (!csrf) return String(pageHtml);
  const field = `<input type="hidden" name="_csrf" value="${escapeHtml(csrf)}">`;
  return String(pageHtml).replace(/<form\b[^>]*\bmethod="post"[^>]*>[\s\S]*?<\/form>/gi, (form) =>
    form.includes('name="_csrf"') ? form : form.replace(">", `>${field}`)
  );
}

module.exports = { isBlankFigure, sideMenu, tabsFor, moreGroups, SafeHtml, html, raw, phoneLtr, phoneOrText, escapeHtml, jsonAttr, layout, themeToggle, brandLink, brandStatic, withCsrf, navFor, tabOf, HTMX_CONFIG };
