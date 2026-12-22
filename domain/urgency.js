// domain/urgency.js — Home tiles: which show, in what order, with what words, and which are urgent. Pure: zero database or I/O.
"use strict";

function roleGroup(role) {
  const r = String(role || "").toLowerCase();
  if (r === "data_entry") return "data_entry";
  if (r === "owner" || r === "manager" || r === "admin") return "manager";
  if (r === "team_lead") return "team_lead";
  return "broker";
}

module.exports = { roleGroup };

/* ---------------------------------------------------------------------------------------------------------------------
 * Home tiles (plans/HOME_WORKFLOW_PLAN.md phase 2): the one ordered list both clients draw. The server decides which tiles
 * show, their order, their words and which are urgent; web and app only draw `urgent` then `rest`, top to bottom.
 * ------------------------------------------------------------------------------------------------------------------- */

/** Tile words (the app's current wording), [ar, en] title and hint. */
const TILE_COPY = {
  intake: [["مشاكل مصادر الليدز", "Lead source issues"], ["قناة وقفت عن استقبال الليدز", "A channel stopped receiving leads"]],
  unassigned: [["ليدز مستنية توزيع", "Leads to assign"], ["لسه متوزعتش على بروكر", "No broker assigned yet"]],
  waiting: [["أول تواصل متأخر", "First contact overdue"], ["عدّى على إضافتها أكتر من ساعة من غير تواصل متسجّل", "Assigned leads added over an hour ago with no contact logged"]],
  overdue_calls: [["مكالمات فات ميعادها", "Overdue calls"], ["لسه محتاجة متابعة", "Still need follow-up"]],
  overdue_viewings: [["معاينات من غير نتيجة", "Showings without a result"], ["ميعاد المعاينة عدى ولسه مفيش نتيجة متسجلة.", "The scheduled time has passed and the showing still has no recorded result."]],
  approvals: [["طلبات بيانات المالك", "Owner details requests"], ["بروكرز طالبين يشوفوا بيانات المالك", "Brokers are requesting access"]],
  owner_names: [["طلبات تعديل اسم المالك", "Owner name changes"], ["راجع التعديلات قبل الموافقة", "Review edits before approval"]],
  new_leads: [["ليدز جديدة مستنية أول تواصل", "New leads to contact"], ["جت في آخر ساعة", "Arrived in the last hour"]],
  claimable: [["ليدز من غير بروكر تقدر تاخدها", "Unassigned leads you can take"], ["محدش استلمها لسه", "Nobody has taken them yet"]],
  calls_today: [["مكالمات النهارده", "Calls due today"], ["لسه قدامها وقت النهارده", "Still ahead today"]],
  viewings_today: [["معاينات النهارده", "Showings today"], ["لسه قدامها وقت النهارده", "Still ahead today"]],
  hot: [["ليدز فتحوا العروض كذا مرة", "Repeat offer views"], ["3 مرات أو أكتر في 48 ساعة، ومفيش تواصل بعدها", "At least 3 opens in 48 hours with no contact logged since"]],
  after_viewing: [["متابعات متأخرة بعد المعاينة", "Overdue showing follow-ups"], ["ميعاد المتابعة فات", "The follow-up was due earlier"]],
  leases: [["العقود", "Leases"], ["انتهت أو قربت تنتهي أو من غير مسؤول", "Expired, ending soon or with no one following"]],
  stuck: [["ليدز متابعتها واقفة", "Stuck leads"], ["مرحلتها ماتحركتش من أكتر من 14 يوم", "No stage move for 14+ days"]],
  no_next_step: [["ليدز من غير متابعة", "Leads without follow-up"], ["مفيش ميعاد متابعة متحدد", "No follow-up scheduled"]],
  quiet_brokers: [["بروكرز من غير تحديثات", "Brokers without updates"], ["مفيش تحديثات على الليدز آخر 48 ساعة", "No lead updates in 48 hours"]],
  tomorrow: [["معاينات بكرة", "Showings tomorrow"], ["", ""]],
  commissions: [["عمولات مطورين للمتابعة", "Developer commissions due"], ["", ""]],
  intake_failed: [["طلبات ليدز فشلت", "Failed lead submissions"], ["آخر 24 ساعة", "In the last 24 hours"]]
};

/** Each audience's order: the urgent group first, then the rest (the owner picked the first four company tiles). */
const TILE_ORDER = {
  company: { urgent: ["intake", "unassigned", "waiting", "overdue_calls", "overdue_viewings", "approvals", "owner_names"], rest: ["viewings_today", "calls_today", "hot", "after_viewing", "leases", "no_next_step", "quiet_brokers", "tomorrow", "commissions", "intake_failed"] },
  team: { urgent: ["waiting", "overdue_calls", "overdue_viewings"], rest: ["calls_today", "viewings_today", "after_viewing", "hot", "leases", "stuck", "no_next_step", "quiet_brokers", "tomorrow"] },
  me: { urgent: ["overdue_calls", "overdue_viewings", "waiting", "new_leads", "claimable"], rest: ["after_viewing", "hot", "leases", "stuck", "no_next_step", "tomorrow"] },
  solo: { urgent: ["intake", "overdue_calls", "overdue_viewings", "waiting"], rest: ["after_viewing", "hot", "leases", "stuck", "no_next_step", "tomorrow", "commissions", "intake_failed"] },
  entry: { urgent: ["owner_names"], rest: ["leases"] }
};

/** Tiles that move up to urgent once their oldest has waited this long (days), keeping their place in the order. */
const AGES_INTO_URGENT = { hot: 1, after_viewing: 1, stuck: 21 };
const DAY_MS = 86_400_000;

/**
 * Which column a viewer's Home is: company (owner or manager on the agency), team (a team lead on their team), me (a
 * broker, or anyone on "Me"), solo (the lone owner), entry (data entry).
 */
function homeColumn({ role, scope, solo = false }) {
  const group = roleGroup(role);
  if (group === "data_entry") return "entry";
  if (solo) return "solo";
  if (scope === "agency" && group === "manager") return "company";
  if (scope === "team" && group === "team_lead") return "team";
  return "me";
}

/**
 * The finished Home list. Pure.
 * @param {Object} input
 * @param {string} input.column - homeColumn(...)
 * @param {Object<string, number>} input.counts - per tile key; zero or missing hides the tile
 * @param {Object<string, string>} [input.oldest] - per tile key, ISO time of its oldest item
 * @param {Object} [input.leases] - { expired, soon, unassigned, endingWithin7 }
 * @param {boolean} [input.waitingOverDay] - a lead has waited 24 h+ for first contact
 * @param {boolean} [input.canTake] - the agency lets this viewer take unassigned leads
 * @param {boolean} [input.evening] - 17:00 Cairo or later (tomorrow's showings appear)
 * @param {Object<string, Object>} [input.open] - per tile key, the exact list it opens
 * @param {Date} [input.now]
 * @param {"ar"|"en"} [input.lang]
 * @returns {{ urgent: Tile[], rest: Tile[] }}
 */
function homeTiles({ column, counts = {}, oldest = {}, leases = null, waitingOverDay = false, canTake = false, evening = false, open = {}, now = new Date(), lang = "ar" }) {
  const order = TILE_ORDER[column] || TILE_ORDER.me;
  const all = [...order.urgent, ...order.rest];
  const en = lang === "en";
  const shown = (key) => {
    if (key === "leases") return Boolean(leases && (leases.expired || leases.soon || leases.unassigned));
    if (key === "tomorrow" && !evening) return false;
    if (key === "claimable" && !canTake) return false;
    // On Me the live card right above already counts new leads, unless some are waiting too long.
    if (key === "new_leads" && column === "me" && !Number(counts.waiting || 0)) return false;
    return Number(counts[key] || 0) > 0;
  };
  const urgentFixed = new Set(["intake", "unassigned", "waiting", "overdue_calls", "overdue_viewings", "approvals", "owner_names", "new_leads", "claimable"]);
  const isUrgent = (key) => {
    if (urgentFixed.has(key)) return true;
    if (key === "leases") return Boolean(leases?.expired || leases?.endingWithin7);
    const days = AGES_INTO_URGENT[key];
    return Boolean(days && oldest[key] && now.getTime() - new Date(oldest[key]).getTime() > days * DAY_MS);
  };
  const tile = (key) => {
    const [title, hint] = TILE_COPY[key] || [["", ""], ["", ""]];
    const urgent = isUrgent(key);
    const out = { key, label: en ? title[1] : title[0], hint: en ? hint[1] : hint[0], count: key === "leases" ? null : Number(counts[key]), tone: urgent ? "urgent" : "normal", urgent };
    if (oldest[key]) out.oldestAt = new Date(oldest[key]).toISOString();
    if (open[key]) out.open = open[key];
    // The leases tile's three numbers are never added together on screen: each has its own list.
    if (key === "leases") out.leases = { expired: Number(leases.expired || 0), soon: Number(leases.soon || 0), unassigned: Number(leases.unassigned || 0) };
    return out;
  };
  const tiles = all.filter(shown).map(tile);
  // A lead waiting a full day jumps to the front (after a broken source) for team, Me and solo; the company keeps the owner's order.
  const rankOf = (t) => (t.key === "intake" ? -2 : t.key === "waiting" && waitingOverDay && column !== "company" ? -1 : all.indexOf(t.key));
  tiles.sort((a, b) => rankOf(a) - rankOf(b));
  const strip = ({ urgent, ...t }) => t;
  return { urgent: tiles.filter((t) => t.urgent).map(strip), rest: tiles.filter((t) => !t.urgent).map(strip) };
}

module.exports.homeTiles = homeTiles;
module.exports.homeColumn = homeColumn;
module.exports.TILE_ORDER = TILE_ORDER;
