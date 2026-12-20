// web/views/ownerBar.js — The CRM owner's one flat tab bar (shared by /app/owner and its sub-pages) and the small sub-tab rows
// that only Money and Health have. The numbers behind the board sub-views live in services/adminBoard.js.
"use strict";

const UI = require("./ui");
const { L } = require("../../lib/copy");

const TABS = [
  ["overview", "نظرة عامة", "Overview", "/app/owner?tab=overview"],
  ["agencies", "الشركات", "Agencies", "/app/owner?tab=agencies"],
  ["money", "الفلوس", "Money", "/app/owner?tab=money"],
  ["market", "الليدز والسوق", "Leads & market", "/app/owner?tab=market"],
  ["health", "الصحة", "Health", "/app/owner?tab=health"],
  ["search", "مراجعة البحث", "Search review", "/app/owner/searches"],
  ["admin", "الإدارة", "Admin", "/app/owner?tab=admin"]
];
const boardLink = (tab, days, agency) => `/app/owner/board?tab=${tab}&days=${days}${agency ? `&agency=${agency}` : ""}`;
// [sub key, ar, en, board tab or null (null = the page's own panel)]
const SUBS = {
  money: [["payments", "المدفوعات", "Payments", null], ["costs", "التكاليف", "Costs", "money"], ["ai", "تكلفة الذكاء", "AI cost", "ai"]],
  health: [["now", "دلوقتي", "Now", null], ["daily", "يوميًا والاستيراد", "Daily and import", "health"], ["performance", "الأداء", "Performance", "performance"], ["search", "جودة البحث", "Search quality", "search"]]
};

/** The flat bar with `active` highlighted (links, for pages other than the radio-tab owner page). */
function ownerBar(lang, active) {
  return UI.tabBar(L(lang, "التبويبات", "Tabs"), TABS.map(([key, ar, en, href]) => [href, L(lang, ar, en), key === active]));
}

/** Sub-tab row for Money or Health; `sub` is the open one, `days` carries the board period. */
function subRow(lang, tab, sub, days = 7, agency = "") {
  return UI.subTabs(L(lang, "الأقسام", "Sections"), SUBS[tab].map(([key, ar, en, board]) => [board ? boardLink(board, days, agency) : `/app/owner?tab=${tab}`, L(lang, ar, en), key === sub, { sub: key }]));
}

module.exports = { TABS, SUBS, ownerBar, subRow, boardLink };
