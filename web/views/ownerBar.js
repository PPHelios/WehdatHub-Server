// web/views/ownerBar.js — The app owner's tab bar (shared by /app/owner and its sub-pages) and the small sub-tab rows of Money and
// Quality, whose board views read the nightly results (services/adminBoard.js).
"use strict";

const UI = require("./ui");
const { L } = require("../../lib/copy");

const TABS = [
  ["today", "النهارده", "Today", "/app/owner"],
  ["agencies", "الشركات", "Agencies", "/app/owner?tab=agencies"],
  ["money", "الفلوس", "Money", "/app/owner?tab=money"],
  ["problems", "الوارد", "Inbox", "/app/owner?tab=problems"],
  ["support", "الدعم", "Support", "/app/owner?tab=support"],
  ["growth", "النمو", "Growth", "/app/owner?tab=growth"],
  ["quality", "الجودة", "Quality", "/app/owner?tab=quality"], // under Growth: not on the bar
  ["more", "المزيد", "More", "/app/owner?tab=more"]
];
const tabTitle = (lang, tab) => { const [, ar, en] = TABS.find(([key]) => key === tab); return L(lang, ar, en); };
const boardLink = (tab, days, agency) => `/app/owner/board?tab=${tab}&days=${days}${agency ? `&agency=${agency}` : ""}`;
// [sub key, ar, en, board tab or null (null = the page's own panel)]
const SUBS = {
  money: [["now", "دلوقتي", "Now", null], ["costs", "التكاليف", "Costs", "money"], ["ai", "تكلفة الذكاء", "AI cost", "ai"]],
  quality: [
    ["now", "دلوقتي", "Now", null], ["use", "الاستخدام", "Use", "overview"], ["agencies", "كل شركة", "By agency", "agencies"], ["daily", "يوميًا والاستيراد", "Daily and import", "health"],
    ["performance", "الأداء", "Performance", "performance"], ["search", "جودة البحث", "Search quality", "search"], ["operations", "التشغيل", "Operations", "operations"], ["content", "المحتوى", "Content", "content"]
  ]
};

/** The bar with `active` highlighted. */
const ownerBar = (lang, active) => UI.tabBar(L(lang, "التبويبات", "Tabs"), TABS.filter(([key]) => key !== "quality").map(([key, ar, en, href]) => [href, L(lang, ar, en), key === (active === "quality" ? "growth" : active), { "owner-tab": key }]), { cls: "hub-tabs" });

/** Growth's two pages. */
const growthRow = (lang, tab) => UI.seg(L(lang, "الأقسام", "Sections"), ["growth", "quality"].map((key) => [`/app/owner?tab=${key}`, tabTitle(lang, key), key === tab, { "owner-tab": key }]));

/** Where a board tab sits: [owner tab, sub key]. */
const homeOf = (board) => Object.entries(SUBS).flatMap(([tab, subs]) => subs.filter((s) => s[3] === board).map((s) => [tab, s[0]]))[0];

/** Sub-tab row for Money or Quality; `sub` is the open one, `days` carries the board period. */
function subRow(lang, tab, sub, days = 7, agency = "") {
  return UI.subTabs(L(lang, "الأقسام", "Sections"), SUBS[tab].map(([key, ar, en, board]) => [board ? boardLink(board, days, agency) : `/app/owner?tab=${tab}`, L(lang, ar, en), key === sub, { sub: key }]));
}

module.exports = { TABS, SUBS, tabTitle, ownerBar, homeOf, growthRow, subRow, boardLink };
