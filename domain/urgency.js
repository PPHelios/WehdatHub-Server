// domain/urgency.js — Role-dynamic urgency priority ranking for SearchHome. Pure: zero database or I/O.
// Zero-count items are omitted so Today stays concise; order reflects urgency per role.
"use strict";

const URGENCY = Object.freeze({ HIGH: "high", MEDIUM: "medium", LOW: "low" });

function roleGroup(role) {
  const r = String(role || "").toLowerCase();
  if (r === "data_entry") return "data_entry";
  if (r === "owner" || r === "manager" || r === "admin") return "manager";
  if (r === "team_lead") return "team_lead";
  return "broker";
}

const arForms = (n, one, two, few) => (n === 1 ? one : n === 2 ? two : n >= 3 && n <= 10 ? `${n} ${few}` : `${n} ${one}`);

// One short reason per item, built from counts (no AI). [ar(n) | string, en template]
const WHY = {
  unassigned: [(n) => arForms(n, "ليد جديد لسه ماتوزعش على أي بروكر", "ليدين جداد لسه ماتوزعوش على أي بروكر", "ليدز جداد لسه ماتوزعوش على أي بروكر"), "{n} new lead(s) not assigned to any broker yet"],
  "waiting-over-1h": [(n) => arForms(n, "ليد متوزع ولسه ماتسجلش أول تواصل من أكتر من ساعة", "ليدين متوزعين ولسه ماتسجلش أول تواصل من أكتر من ساعة", "ليدز متوزعين ولسه ماتسجلش أول تواصل من أكتر من ساعة"), "{n} assigned lead(s) with no first contact logged (>1h)"],
  "uncontacted-old": [(n) => arForms(n, "ليد متوزع ولسه ماتسجلش أول تواصل من أكتر من 24 ساعة", "ليدين متوزعين ولسه ماتسجلش أول تواصل من أكتر من 24 ساعة", "ليدز متوزعين ولسه ماتسجلش أول تواصل من أكتر من 24 ساعة"), "{n} assigned lead(s) with no first contact logged (>24h)"],
  overdue: [(n) => arForms(n, "متابعة معادها فات ولسه ماتسجّلش تحديث", "متابعتين معادهم فات ولسه ماتسجّلش تحديث", "متابعات معادهم فات ولسه ماتسجّلش تحديث"), "{n} follow-up(s) past due with no update logged"],
  intake: [(n) => arForms(n, "مشكلة في استقبال الليدز من القنوات", "مشكلتين في استقبال الليدز من القنوات", "مشاكل في استقبال الليدز من القنوات"), "{n} issue(s) receiving leads from channels"],
  approvals: [(n) => arForms(n, "طلب بيانات خاصة مستني موافقتك", "طلبين بيانات خاصة مستنيين موافقتك", "طلبات بيانات خاصة مستنية موافقتك"), "{n} owner-details access request(s) awaiting approval"],
  "owner-names": [(n) => arForms(n, "طلب تغيير اسم مالك مستني موافقة", "طلبين تغيير اسم مالك مستنيين موافقة", "طلبات تغيير اسم مالك مستنية موافقة"), "{n} owner name change(s) awaiting approval"],
  commissions: [(n) => arForms(n, "عمولة مطور مستحقة أو محتاجة متابعة", "عمولتين مطور مستحقين أو محتاجين متابعة", "عمولات مطور مستحقة أو محتاجة متابعة"), "{n} developer commission(s) needing follow-up"],
  "next-viewing": ["معاينة جاية قريب", "A showing is coming up"],
  calls: [(n) => arForms(n, "مكالمة مجدولة مطلوبة النهارده", "مكالمتين مجدولين مطلوبين النهارده", "مكالمات مجدولة مطلوبة النهارده"), "{n} scheduled call(s) due today"],
  "new-leads": [(n) => arForms(n, "ليد جديد لسه ماتسجلش أول تواصل", "ليدين جداد لسه ماتسجلش أول تواصل", "ليدز جداد لسه ماتسجلش أول تواصل"), "{n} new lead(s) with no first contact logged"],
  "leases-soon": [(n) => arForms(n, "عقد إيجار قرب ينتهي", "عقدين إيجار قربوا ينتهوا", "عقود إيجار قربت تنتهي"), "{n} lease(s) ending soon"],
  "tomorrow-viewings": [(n) => arForms(n, "معاينة مجدولة بكرة", "معاينتين مجدولين بكرة", "معاينات مجدولة بكرة"), "{n} showing(s) scheduled tomorrow"],
  "overdue-units": [(n) => arForms(n, "وحدة ماتأكدتش بقالها 21 يوم", "وحدتين ماتأكدوش بقالهم 21 يوم", "وحدات ماتأكدتش بقالها 21 يوم"), "{n} unit(s) unconfirmed for 21+ days"],
  "stuck-leads": [(n) => arForms(n, "ليد ماتحركش مرحلته من أكتر من 14 يوم", "ليدين ماتحركوش مراحلهم من أكتر من 14 يوم", "ليدز ماتحركوش مراحلهم من أكتر من 14 يوم"), "{n} lead(s) with no stage move for 14+ days"],
  "shared-unassigned": [(n) => arForms(n, "ليد من غير بروكر تقدر تاخده", "ليدين من غير بروكر تقدر تاخدهم", "ليدز من غير بروكر تقدر تاخدهم"), "{n} unassigned lead(s) you can take"]
};

function why(id, count, lang) {
  const t = WHY[id];
  if (!t) return "";
  if (lang === "en") return t[1].replace("{n}", count);
  return typeof t[0] === "function" ? t[0](Number(count)) : t[0];
}

function item(id, urgency, count, action, extra) {
  if (!Number(count)) return null;
  const out = { id, urgency, count: Number(count), action };
  if (extra && Object.keys(extra).length) out.extra = extra;
  return out;
}

function viewingItem(nextViewing) {
  return nextViewing?.at
    ? item("next-viewing", URGENCY.MEDIUM, 1, { kind: "lead", ref: nextViewing.ref }, {
      ref: nextViewing.ref,
      name: nextViewing.name || null,
      unitCode: nextViewing.unitCode || null,
      phone: nextViewing.phone || null,
      at: nextViewing.at
    })
    : null;
}

/**
 * Ranked non-zero urgency items for a viewer's home brief.
 * Deduplicates overlapping counts (e.g., waitingOver1h subsumes uncontactedOld when both exist;
 * for brokers/team leads, newLeads only shows when strictly above waitingOver1h).
 * Manager group: agency items only (newUnder1h = agency-wide new leads under 1h, assigned to a broker).
 */
function buildPriorities({
  role,
  ops = null,
  overdue = 0,
  calls = 0,
  newLeads = 0,
  tomorrowViewings = 0,
  nextViewing = null,
  waitingOver1h = 0,
  intake = null,
  approvals = null,
  commissions = null,
  leasesSoon = 0,
  overdueUnitsTotal = 0,
  stuckLeads = 0,
  newUnder1h = 0,
  sharedUnassigned = 0,
  solo = false,
  lang = "ar"
} = {}) {
  return rank({ role, ops, overdue, calls, newLeads, tomorrowViewings, nextViewing, waitingOver1h, intake, approvals, commissions, leasesSoon, overdueUnitsTotal, stuckLeads, newUnder1h, sharedUnassigned, solo })
    .map((p) => ({ ...p, why: why(p.id, p.count, lang) }));
}

/** The manager's own items (`mine`): their overdue follow-ups, calls due today, next viewing and uncontacted new leads. */
function mineItems({ overdue = 0, calls = 0, newLeads = 0, nextViewing = null, stuckLeads = 0, tomorrowViewings = 0, lang = "ar" } = {}) {
  return [
    item("overdue", URGENCY.HIGH, overdue, { kind: "leads_tab", tab: "overdue_calls" }),
    viewingItem(nextViewing),
    item("calls", URGENCY.MEDIUM, calls, { kind: "leads_tab", tab: "calls_today" }),
    item("new-leads", URGENCY.MEDIUM, newLeads, { kind: "queue", queue: "uncontacted" }),
    item("stuck-leads", URGENCY.MEDIUM, stuckLeads, { kind: "queue", queue: "stuck" }),
    item("tomorrow-viewings", URGENCY.LOW, tomorrowViewings, { kind: "queue", queue: "viewings-tomorrow" })
  // mine: the list a card opens is filtered to the viewer's own leads (a manager's tabs and queues are agency-wide).
  ].filter(Boolean).map((p) => ({ ...p, action: p.action && { ...p.action, mine: true }, why: why(p.id, p.count, lang) }));
}

function rank({
  role, ops, overdue, calls, newLeads, tomorrowViewings, nextViewing, waitingOver1h, intake, approvals, commissions, leasesSoon, overdueUnitsTotal, stuckLeads, newUnder1h, sharedUnassigned, solo
}) {
  const group = roleGroup(role);
  // Data entry decides owner name changes where the agency gives them the owners (services/unitOwners.js canDecide).
  if (group === "data_entry") return [item("overdue-units", URGENCY.HIGH, overdueUnitsTotal, { kind: "units_old" }), item("owner-names", URGENCY.MEDIUM, approvals?.names, { kind: "screen", screen: "Owners" })].filter(Boolean);

  const waitingCount = Number(waitingOver1h || 0);
  const overdueCount = Number(ops?.overdue ?? overdue ?? 0);
  const uncontactedOldCount = Number(ops?.uncontactedOld || 0);
  const viewingEntry = viewingItem(nextViewing);

  // The lone owner (lib/workspace.js mode "solo"): one list, no agency split, no unassigned leads (they are all theirs).
  if (solo) {
    const intakeCount = Number(intake?.disconnected || 0);
    const commissionsCount = Number(commissions?.overdue || 0) + Number(commissions?.registrations || 0);
    return [
      item("overdue", URGENCY.HIGH, overdueCount, { kind: "leads_tab", tab: "overdue_calls" }),
      waitingCount > 0
        ? item("waiting-over-1h", URGENCY.HIGH, waitingCount, { kind: "queue", queue: "waiting-over-1h" })
        : item("uncontacted-old", URGENCY.HIGH, uncontactedOldCount, { kind: "queue", queue: "delayed-first-contact" }),
      viewingEntry,
      item("calls", URGENCY.MEDIUM, calls, { kind: "leads_tab", tab: "calls_today" }),
      item("new-leads", URGENCY.MEDIUM, newUnder1h, { kind: "queue", queue: "new-under-1h" }),
      item("stuck-leads", URGENCY.MEDIUM, stuckLeads, { kind: "queue", queue: "stuck", mine: true }),
      item("intake", URGENCY.HIGH, intakeCount, { kind: "intake" }, { channels: JSON.stringify(intake?.channels || []) }),
      item("intake-failed", URGENCY.LOW, intake?.failed, { kind: "intake" }, { failedChannels: JSON.stringify(intake?.failedChannels || []) }),
      item("commissions", URGENCY.MEDIUM, commissionsCount, { kind: "screen", screen: "Commissions" }, { overdue: Number(commissions?.overdue || 0), registrations: Number(commissions?.registrations || 0) }),
      item("leases-soon", URGENCY.LOW, leasesSoon, { kind: "screen", screen: "Leases", soon: true }),
      item("tomorrow-viewings", URGENCY.LOW, tomorrowViewings, { kind: "queue", queue: "viewings-tomorrow" })
    ].filter(Boolean);
  }

  if (group === "manager") {
    const intakeCount = Number(intake?.disconnected || 0);
    const commissionsCount = Number(commissions?.overdue || 0) + Number(commissions?.registrations || 0);
    return [
      item("unassigned", URGENCY.HIGH, ops?.unassigned, { kind: "queue", queue: "unassigned" }),
      waitingCount > 0
        ? item("waiting-over-1h", URGENCY.HIGH, waitingCount, { kind: "queue", queue: "waiting-over-1h" }, uncontactedOldCount > 0 ? { over24h: uncontactedOldCount } : undefined)
        : item("uncontacted-old", URGENCY.HIGH, uncontactedOldCount, { kind: "queue", queue: "delayed-first-contact" }),
      item("overdue", URGENCY.HIGH, overdueCount, { kind: "leads_tab", tab: "overdue_calls" }),
      item("new-leads", URGENCY.MEDIUM, newUnder1h, { kind: "queue", queue: "new-under-1h" }),
      item("intake", URGENCY.HIGH, intakeCount, { kind: "intake" }, { channels: JSON.stringify(intake?.channels || []) }),
      item("intake-failed", URGENCY.LOW, intake?.failed, { kind: "intake" }, { failedChannels: JSON.stringify(intake?.failedChannels || []) }),
      item("approvals", URGENCY.MEDIUM, approvals?.access, { kind: "screen", screen: "Requests" }),
      item("owner-names", URGENCY.MEDIUM, approvals?.names, { kind: "screen", screen: "Owners" }),
      item("commissions", URGENCY.MEDIUM, commissionsCount, { kind: "screen", screen: "Commissions" }, { overdue: Number(commissions?.overdue || 0), registrations: Number(commissions?.registrations || 0) }),
      item("leases-soon", URGENCY.LOW, leasesSoon, { kind: "screen", screen: "Leases", soon: true }),
      item("tomorrow-viewings", URGENCY.LOW, tomorrowViewings, { kind: "queue", queue: "viewings-tomorrow" })
    ].filter(Boolean);
  }

  // team_lead and broker: personal/team operational order without duplicating waiting-over-1h and new-leads.
  // The number counts one scope (the viewer's leads, or the team members'), so the list a card opens must too.
  const scoped = (extra) => (p) => (p && p.action && (p.action.kind === "queue" || p.action.kind === "leads_tab") && p.action.queue !== "unassigned" ? { ...p, action: { ...extra, ...p.action } } : p);
  const freshRemainder = Math.max(0, Number(newLeads || 0) - waitingCount);
  const firstContactRow = waitingCount > 0
    ? item("waiting-over-1h", URGENCY.HIGH, waitingCount, { kind: "queue", queue: "waiting-over-1h" })
    : null;
  const freshRow = item("new-leads", URGENCY.MEDIUM, waitingCount > 0 ? freshRemainder : newLeads, { kind: "queue", queue: "new-under-1h" });

  // The team lead's team section: the members' leads only (their own are in mine).
  if (group === "team_lead") {
    return [
      firstContactRow,
      item("overdue", URGENCY.HIGH, overdueCount, { kind: "leads_tab", tab: "overdue_calls" }),
      freshRow,
      item("stuck-leads", URGENCY.MEDIUM, stuckLeads, { kind: "queue", queue: "stuck", team: "members" }),
      item("tomorrow-viewings", URGENCY.LOW, tomorrowViewings, { kind: "queue", queue: "viewings-tomorrow" })
    ].filter(Boolean).map(scoped({ team: "members" }));
  }

  // broker
  return [
    item("overdue", URGENCY.HIGH, overdueCount, { kind: "leads_tab", tab: "overdue_calls" }),
    firstContactRow,
    viewingEntry,
    item("calls", URGENCY.MEDIUM, calls, { kind: "leads_tab", tab: "calls_today" }),
    freshRow,
    // Unassigned leads the agency lets brokers take (POST /leads/:ref/claim).
    item("shared-unassigned", URGENCY.MEDIUM, sharedUnassigned, { kind: "queue", queue: "unassigned" }),
    item("stuck-leads", URGENCY.MEDIUM, stuckLeads, { kind: "queue", queue: "stuck", mine: true }),
    item("tomorrow-viewings", URGENCY.LOW, tomorrowViewings, { kind: "queue", queue: "viewings-tomorrow" })
  ].filter(Boolean).map(scoped({ mine: true }));
}

module.exports = { URGENCY, roleGroup, buildPriorities, mineItems };
