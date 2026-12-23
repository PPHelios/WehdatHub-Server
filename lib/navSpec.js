// lib/navSpec.js — The one definition of every role's menu (spec-server.md section 1). The website's side menu and bottom
// bar and the app's tabs and More list are all built from forBroker(); neither decides a menu on its own any more.
// It only says which role SEES an item. Rights stay in lib/authz.js: the server still refuses what a role may not use.
//
// Shape (also sent on /me as `nav`): { role, tabs: [{ key, label: {ar,en}, icon, web, app, fab? }],
//   groups: [{ key, label: {ar,en}, items: [{ key, label, icon, web, app, onBar }] }] }
//   web = the page path (null when the website has no such page); app = the app's screen name (null when the app has none).
// Groups in order (SECTIONS): Clients, Inventory, Projects, Search, Tracking, Deals, Team, Agency reports, Notifications,
// Settings, Platform. `hubExtras` lists the extra in-page tabs a section's hub shows (the Projects hub's prices and assistant).
"use strict";

const Authz = require("./authz");
const Segments = require("../domain/segments");

const ROLES = ["broker", "team_lead", "manager", "owner", "data_entry", "crm"];
// The sections, in order, and the items of each in order: the website's side menu and in-page tabs, the app's More list and
// its hubs all follow this one list (Haytham, Dec 17: one menu for both; Compare under Units).
const SECTIONS = [
  ["clients", "الليدز", "Clients", ["add", "leads", "calendar", "pipeline", "coldcalls", "requests", "review", "portal", "inbox", "leadimport"]],
  ["inventory", "الوحدات والملاك", "Inventory", ["units", "owners", "ads", "compare", "import", "waimport"]],
  ["projects", "المشاريع", "Projects", ["catalogue", "projects", "library"]],
  ["search", "البحث", "Search", ["search", "map", "insights", "ask"]],
  ["tracking", "المتابعة", "Tracking", ["links", "leases", "searches"]],
  ["deals", "الصفقات", "Deals", ["deals", "commissions"]],
  ["team", "الفريق", "Team", ["team", "leadrules", "access", "addteammate"]],
  ["reports", "تقارير الشركة", "Agency reports", ["dashboard", "winloss", "campaigns", "sources", "activity", "market"]],
  ["notifications", "التنبيهات", "Notifications", ["notifications"]],
  ["settings", "الإعدادات", "Settings", ["settings", "usage", "plan", "guide", "report"]],
  ["platform", "المنصة", "Platform", ["owner", "ownermap", "ownerqueue", "ownerlibrary", "searchreview"]]
];
const GROUPS = SECTIONS.map(([key, ar, en]) => Object.freeze({ key, label: Object.freeze({ ar, en }) }));
const SECTION_OF = Object.fromEntries(SECTIONS.flatMap(([key, , , keys]) => keys.map((k) => [k, key])));
const ORDER = Object.fromEntries(SECTIONS.flatMap(([, , , keys]) => keys).map((k, n) => [k, n]));
// A section's in-page tabs that live in another section too (the Projects hub also opens prices and the assistant on projects).
const HUB_EXTRAS = {
  projects: [{ key: "insights" }, { key: "ask", web: "/app/ask?mode=primary", label: { ar: "اسأل عن المشاريع", en: "Ask about projects" } }]
};

// Role sets. "Work" roles use leads and deals; data entry works on units only (Haytham, 2026-11-15: no Leases, Projects or Inbox).
const WORK = ["broker", "team_lead", "manager", "owner"];
const MGR = ["manager", "owner"];
const LEAD_UP = ["team_lead", "manager", "owner"];

// [key, ar, en, icon, group, roles, web path, app screen, extra]
// extra (optional): feature = the domain/segments.js FEATURES key the workspace must allow (else hidden); only / not = the workspace
// modes (solo|team|agency) that show / hide it. No workspace given (or agency mode) → nothing is hidden, so agency menus never change.
const SOLO_ONLY = { only: ["solo"] };
const NOT_SOLO = { not: ["solo"] };
const ITEMS = [
  // First row of More and of the website's phone menu: the Add chooser. Data entry has Add on its bar instead.
  ["add", "إضافة", "Add", "plus", "clients", WORK, "/app/add", "AddUnit"],
  // What the broker shared in and has not saved yet (services/reviewList.js).
  ["review", "مستني المراجعة", "To review", "inbox", "clients", [...WORK, "data_entry"], "/app/review", "ReviewList"],
  ["leads", "الليدز", "Leads", "leads", "clients", WORK, "/app/leads", "LeadsList"],
  ["coldcalls", "قوائم المكالمات", "Cold calls", "phone", "clients", [...WORK, "data_entry"], "/app/cold-calls", "ColdCalls"],
  ["requests", "طلبات الليدز", "Client requests", "clipboard", "clients", WORK, "/app/requests", "ClientRequests"],
  ["owners", "المُلّاك", "Owners", "key-people", "clients", [...WORK, "data_entry"], "/app/owners", "Owners"],
  ["deals", "الصفقات", "Deals", "deal", "clients", WORK, "/app/deals", "Deals"],
  ["commissions", "العمولات", "Commissions", "money", "clients", WORK, "/app/commissions", "Commissions"],
  ["calendar", "التقويم والمعاينات", "Calendar & showings", "calendar", "clients", WORK, "/app/calendar", "Calendar"],
  ["pipeline", "مراحل الليدز", "Client pipeline", "funnel", "clients", LEAD_UP, "/app/leads/board", "Pipeline"],
  ["leases", "عقود الإيجار", "Rental leases", "key", "clients", WORK, "/app/leases", "Leases"],
  ["inbox", "الرسايل", "Inbox", "inbox", "clients", WORK, null, "Inbox"],

  ["units", "الوحدات", "Units", "units", "listings", [...WORK, "data_entry"], "/app/units", "UnitsList"],
  ["catalogue", "كتالوج المطورين", "Developer catalogue", "catalogue", "listings", WORK, "/app/catalogue", null],
  ["map", "الخريطة", "Map", "pin", "listings", WORK, "/app/map", "MapList"],
  ["projects", "المشاريع", "Projects", "building", "listings", WORK, null, "Projects"],
  ["library", "مكتبة المشاريع", "Project library", "folder", "listings", MGR, "/app/library", "Library"],
  // Ad Studio settings (web/routes/adsPage.js, api/ads.js): the agency owner and managers only.
  ["ads", "الإعلانات", "Ads", "send", "listings", MGR, "/app/ads", "Ads"],
  ["import", "استيراد وحدات", "Import units", "import", "listings", [...WORK, "data_entry"], "/app/import", null],
  ["waimport", "استيراد من واتساب", "Import from WhatsApp", "import", "listings", [...MGR, "data_entry"], null, "WhatsAppImport"],
  ["leadimport", "استيراد ليدز", "Import leads", "user-plus", "listings", WORK, "/app/leads/import", null],

  ["search", "بحث", "Search", "search", "find", [...WORK, "data_entry"], "/app/search", "Search"],
  ["searches", "البحث المحفوظ", "Saved searches", "star", "find", WORK, "/app/searches", "SavedSearches"],
  ["ask", "اسأل المساعد", "Ask the assistant", "chat", "find", WORK, "/app/ask", "Ask"],
  ["links", "الروابط اللي اتبعتت", "Shared links", "link", "find", WORK, "/app/links", "SentLinks"],
  ["compare", "مقارنة وحدات", "Compare units", "compare", "find", WORK, "/app/compare", "Compare"],
  ["insights", "أسعار المتر", "Price insights", "tag", "find", [...WORK, "data_entry"], "/app/insights", "Prices"],

  ["team", "الفريق", "Team", "team", "agency", LEAD_UP, "/app/team", "Team", { feature: "teamPage" }],
  // A lone owner's single way to grow: opens the upgrade card (web/routes/team.js). Not on the app yet (Phase 4).
  ["addteammate", "ضيف بروكر", "Add a teammate", "user-plus", "agency", ["owner"], "/app/add-teammate", null, SOLO_ONLY],
  ["dashboard", "ملخص الشركة", "Dashboard", "chart", "agency", MGR, "/app/dashboard", "Dashboard", NOT_SOLO],
  ["sources", "مصادر الليدز وتكلفتها", "Lead sources and cost", "funnel", "agency", MGR, "/app/sources", "Sources", { feature: "sources" }],
  ["campaigns", "الحملات", "Campaigns", "funnel", "agency", MGR, "/app/campaigns", "Campaigns", { feature: "sources" }],
  ["winloss", "المكسب والخسارة", "Win and loss", "trend", "agency", MGR, "/app/winloss", "WinLoss", { feature: "winLoss" }],
  // Shown only while the product owner has switched market analytics on for the agency (broker.analytics_enabled, set per page load).
  ["market", "السوق", "Market", "trend", "agency", MGR, "/app/market", null],
  ["access", "طلبات البيانات الخاصة", "Private data requests", "lock", "agency", MGR, "/app/access-requests", "Requests", { feature: "accessRequests" }],
  ["portal", "استفسارات المواقع", "Incoming", "inbox", "agency", MGR, "/app/leads?tab=portal", "Portal"],
  ["leadrules", "توزيع الليدز", "Lead sharing", "settings", "team", MGR, "/app/team#rules", "LeadRules", { feature: "leadRouting" }],
  ["activity", "سجل الحركات", "Activity log", "book", "agency", MGR, "/app/activity-log", "ActivityLog", NOT_SOLO],

  // Paying is on the website only (no payment screens in the store apps): managers and the owner get a clear row for it.
  ["plan", "الباقة والدفع", "Plan & payment", "card", "account", MGR, "/app/billing", null],
  ["usage", "استخدامي والحدود", "My usage and limits", "gauge", "account", WORK, "/app/usage", "Usage"],
  ["settings", "الإعدادات", "Settings", "settings", "account", [...WORK, "data_entry", "crm"], "/app/settings", "Settings"],
  ["notifications", "التنبيهات", "Notifications", "bell", "account", [...WORK, "data_entry", "crm"], "/app/notifications", "Notifications"],
  ["guide", "الدليل", "Guide", "book", "account", [...WORK, "data_entry", "crm"], "/app/guide", null],
  ["report", "بلّغ عن مشكلة", "Report a problem", "bug", "account", WORK, "/app/report", "Report"],

  // The product owner (OWNER_BROKER_IDS): the app-tracking pages only.
  ["owner", "متابعة التطبيق", "App tracking", "pulse", "platform", ["crm"], "/app/owner", "Platform"],
  ["ownermap", "أماكن الخريطة", "Map places", "pin", "platform", ["crm"], "/app/owner/map", null],
  ["ownerqueue", "طلبات مستنية موافقة", "Approval queue", "check", "platform", ["crm"], "/app/owner/queue", null],
  ["ownerlibrary", "مكتبة المشاريع", "Project library", "folder", "platform", ["crm"], "/app/owner/library", null],
  ["searchreview", "مراجعة البحث", "Search review", "search-check", "platform", ["crm"], "/app/owner/searches", null]
].map(([key, ar, en, icon, _old, roles, web, app, extra = {}]) => Object.freeze({ key, label: Object.freeze({ ar, en }), icon, group: SECTION_OF[key], roles, web, app, ...extra }))
  .sort((a, b) => ORDER[a.key] - ORDER[b.key]);

// The bottom bar per role, left to right in English (Arabic flips it). `fab` is the centre + button.
const tab = (key, ar, en, icon, web, app, extra = {}) => Object.freeze({ key, label: Object.freeze({ ar, en }), icon, web, app, ...extra });
const HOME = tab("home", "اليوم", "Today", "home", "/app/", "Today");
const SEARCH = tab("search", "بحث", "Search", "search", "/app/search", "Search");
const LEADS = tab("leads", "الليدز", "Leads", "leads", "/app/leads", "Leads");
const UNITS = tab("units", "الوحدات", "Units", "units", "/app/units", "Units");
const TEAM = tab("team", "الفريق", "Team", "team", "/app/team", "Team", { feature: "teamPage" });
const MORE = tab("more", "المزيد", "More", "more", "/app/more", "More");
const DASH = tab("dashboard", "ملخص الشركة", "Dashboard", "chart", "/app/dashboard", "Dashboard", { fab: true });
// The centre slot is the role's main shortcut (fab): Search for brokers and team leads, Leads for managers, Dashboard for the agency owner,
// Add unit for data entry, Board for the product owner. Add for everyone else is the first row of More.
const centre = (t) => ({ ...t, fab: true });
const TABS = {
  broker: [HOME, LEADS, centre(SEARCH), UNITS, MORE],
  team_lead: [HOME, TEAM, centre(SEARCH), LEADS, MORE],
  manager: [HOME, TEAM, centre(LEADS), SEARCH, MORE],
  owner: [HOME, TEAM, DASH, LEADS, MORE],
  // Team tier only (menus only; the agency owner's bar above never changes): Search takes the centre from the Dashboard.
  owner_team: [HOME, LEADS, centre(SEARCH), TEAM, MORE],
  data_entry: [
    SEARCH,
    UNITS,
    tab("add", "إضافة", "Add", "plus", "/app/units/new", "AddUnit", { fab: true }),
    tab("owners", "المُلّاك", "Owners", "key-people", "/app/owners", "Owners"),
    tab("settings", "الإعدادات", "Settings", "settings", "/app/settings", "Settings")
  ],
  crm: [
    tab("home", "الرئيسية", "Home", "home", "/app", "Today"),
    tab("owner", "المتابعة", "Tracking", "pulse", "/app/owner", "Platform"),
    tab("board", "المؤشرات", "Board", "gauge", "/app/owner/board", null, { fab: true }),
    tab("alerts", "التنبيهات", "Alerts", "bell", "/app/notifications", "Notifications"),
    tab("settings", "الإعدادات", "Settings", "settings", "/app/settings", "Settings")
  ]
};

/** The bar for a role in a workspace. Agency mode (and no workspace) is the plain per-role bar; below it a lone owner, or a role whose Team page is not in the plan, gets the broker bar. */
function barFor(role, ws) {
  if (!ws || ws.mode === "agency" || !["owner", "manager", "team_lead"].includes(role)) return TABS[role];
  if (ws.mode === "solo" || !Segments.allows(ws, "teamPage")) return TABS.broker;
  return role === "owner" ? TABS.owner_team : TABS[role];
}

// A lone owner has no use page to read: the row is simply their plan.
const soloLabel = (i, mode) => (i.key === "usage" && mode === "solo" ? { ar: "باقتي", en: "My plan" } : i.label);

/** The role key a person's menu follows: crm (product owner), data_entry, owner (agency owner), manager (manager or admin), team_lead, broker. */
function roleOf(broker) {
  if (Authz.isCrmOwner(broker)) return "crm";
  if (Authz.isDataEntry(broker)) return "data_entry";
  const r = String(broker?.role || "").toLowerCase();
  if (r === "owner") return "owner";
  if (r === "admin" || r === "manager") return "manager";
  if (r === "team_lead") return "team_lead";
  return "broker";
}

// Tab key -> the menu item it is also (so the menu can say the item is on the bar and More can leave it out).
const TAB_ITEM = { leads: "leads", units: "units", team: "team", search: "search", owners: "owners", settings: "settings", dashboard: "dashboard" };

/**
 * The menu for one person.
 * @param {Object} broker
 * @param {Object} [opts] - { rights } from services/unitRights.rights: data entry sees Owners only while the agency allows it;
 *   { workspace } from lib/workspace.js (default broker.workspace): hides what the workspace does not get. It only hides, never grants.
 */
function forBroker(broker, { rights = null, workspace = null } = {}) {
  const role = roleOf(broker);
  const ws = workspace || broker?.workspace || null;
  const mode = ws?.mode || "agency";
  const visible = (x) => (!x.feature || !ws || Segments.allows(ws, x.feature)) && !(x.only && !x.only.includes(mode)) && !(x.not && x.not.includes(mode));
  const dataEntryOwners = rights ? Boolean(rights.owners) : true;
  const show = (key) => !(role === "data_entry" && key === "owners" && !dataEntryOwners) && !(key === "market" && !(broker && broker.analytics_enabled === true));
  const tabs = barFor(role, ws).filter((t) => show(t.key) && visible(t));
  const onBar = new Set(tabs.map((t) => TAB_ITEM[t.key]).filter(Boolean));
  const groups = GROUPS.map((g) => ({
    key: g.key,
    label: g.label,
    items: ITEMS.filter((i) => i.group === g.key && i.roles.includes(role) && show(i.key) && visible(i)).map((i) => ({ key: i.key, label: soloLabel(i, mode), icon: i.icon, web: i.web, app: i.app, onBar: onBar.has(i.key) }))
  })).filter((g) => g.items.length);
  // A hub's extra tabs (the same page as an item of another section), only where the person sees that item.
  const seen = new Map(groups.flatMap((g) => g.items).map((i) => [i.key, i]));
  const hubs = Object.fromEntries(Object.entries(HUB_EXTRAS).map(([g, extras]) => [g, extras.filter((x) => seen.has(x.key)).map((x) => ({ ...seen.get(x.key), ...x, onBar: false }))]).filter(([g, list]) => list.length && groups.some((x) => x.key === g)));
  return { role, tabs: tabs.map((t) => ({ ...t })), groups, hubExtras: hubs };
}

/** Every icon name the menu uses (tests check each exists on the website and in the app). */
const iconNames = () => [...new Set([...ITEMS.map((i) => i.icon), ...Object.values(TABS).flat().map((t) => t.icon)])].sort();

module.exports = { ROLES, GROUPS, SECTIONS, ITEMS, TABS, roleOf, forBroker, iconNames };
