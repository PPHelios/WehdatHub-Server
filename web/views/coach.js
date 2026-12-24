// web/views/coach.js — First-time tips, mirroring the app's CoachMark (same ids and the same words). A tip is hidden markup; app.js
// shows at most one per browser session and never again once seen, remembered per broker under the app's key:
// wehdathub.coach:<id>:<brokerId> (the app keeps it on the phone, the server has no field for it).
"use strict";

const { html } = require("../html");
const { icon } = require("../icons");
const { button } = require("./kit/button");
const { L } = require("../../lib/copy");

const TIPS = {
  hubTabs: ["اتنقّل بين الأقسام من هنا.", "Switch between sections from here."],
  shortMenu: ["القايمة بقت أقصر: العمولات والعقود جوه «الصفقات»، والبحث المحفوظ جوه «طلبات الليدز»، والدليل والاستهلاك جوه «الإعدادات».", "The menu is shorter now: Commissions and leases are inside Deals, saved searches inside Client requests, and the guide and usage inside Settings."],
  leadSwipe: ["دوس على زرار الاتصال عشان تتصل، أو على ✓ عشان تسجّل مكالمة.", "Tap the call button to call, or ✓ to log a call."],
  mic: ["دوس على المايك، قول طلبك، ودوس تاني لما تخلص.", "Tap the mic, say what you need, then tap again to stop."]
};

function coachTip(id, broker, lang) {
  if (!TIPS[id] || !broker) return "";
  return html`<div class="coach" role="note" data-coach="${id}" data-coach-broker="${broker.id}" hidden><span>${icon("spark", 18)} ${L(lang, ...TIPS[id])}</span>${button({ label: L(lang, "تمام", "Got it"), type: "button", variant: "quiet", size: "sm", data: { "coach-dismiss": true } })}</div>`;
}

module.exports = { coachTip, TIPS };
