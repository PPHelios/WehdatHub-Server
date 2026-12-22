// domain/assistantSuggestions.js — Pure follow-up chips for the in-app assistant. Rules only, no AI.
// Every `q` must be a question domain/assistantRouter already routes (tests/unit/assistant-suggestions.test.js proves it).
"use strict";

// id -> [labelAr, qAr, labelEn, qEn, flags]. flags: t = needs a team (manager/team lead, not solo), d = data entry may use it, m = owner/manager only (the query refuses others).
const POOL = {
  cheapest: ["الأرخص الأول", "شقق الأرخص الأول", "Cheapest first", "apartments cheapest first", "d"],
  units: ["شقق ٣ غرف في التجمع", "شقة ٣ غرف في التجمع", "3-bed in New Cairo", "3 bedroom apartment in New Cairo", "d"],
  villa: ["فيلا في الساحل", "فيلا في الساحل", "Villas on the coast", "villa in north coast", "d"],
  count: ["كام شقة متاحة؟", "كام شقة متاحة", "How many apartments?", "how many apartments", ""],
  projects: ["شوف مشاريع البرايمري", "مشاريع برايمري", "See primary projects", "primary projects", ""],
  projectsCairo: ["مشاريع برايمري في التجمع", "مشاريع برايمري في التجمع", "Primary projects in New Cairo", "primary projects in New Cairo", ""],
  brief: ["ملخص النهارده", "ملخص النهارده", "Today's summary", "today's summary", ""],
  waiting: ["ليدز مستنيين أكتر من ساعة", "ليدز مستنيين أكتر من ساعة", "Leads waiting 1h+", "leads waiting over 1h", ""],
  overdue: ["متابعات متأخرة", "متابعات متأخرة", "Overdue follow-ups", "overdue follow-ups", ""],
  unassigned: ["ليدز من غير بروكر", "ليدز من غير بروكر", "Unassigned leads", "unassigned leads", "t"],
  mystats: ["إحصائياتي الشهر ده", "إحصائياتي الشهر ده", "My stats this month", "my stats this month", "m"],
  viewings: ["معاينات النهارده", "معاينات النهارده", "Showings today", "showings today", ""],
  stuck: ["ليدز من غير خطوة جاية", "ليدز من غير خطوة جاية", "No next step", "leads with no next step", "t"],
  slowest: ["مين أبطأ بروكر؟", "مين أبطأ واحد بيرد", "Slowest broker?", "slowest response time", "t"],
  discipline: ["مين متأخر في التحديث؟", "مين متأخر في التحديث", "Who isn't updating?", "who is not updating", "t"],
  deals: ["صفقات الشهر ده", "صفقات الشهر ده", "Deals this month", "deals this month", ""],
  lastMonth: ["صفقات الشهر اللي فات", "صفقات الشهر اللي فات", "Deals last month", "deals last month", ""],
  responseLastMonth: ["وقت الرد الشهر اللي فات", "وقت الرد الشهر اللي فات", "Response time last month", "response time last month", "t"],
  sources: ["أحسن مصدر للليدز", "أحسن مصدر للليدز", "Best lead source", "best lead source", "m"],
  winloss: ["ليه بنخسر؟", "ليه بنخسر الصفقات", "Why do we lose?", "win rate", "m"],
  commissions: ["العمولات", "عمولات المطورين", "Commissions", "developer commissions", "m"],
  stale: ["وحدات محتاجة تحديث", "الوحدات اللي متحدثتش", "Stale units", "stale units", ""],
  whowants: ["مين عايز شقة في التجمع؟", "مين من الليدز عايز شقة في التجمع", "Who wants New Cairo apartments?", "which clients want an apartment in New Cairo", ""],
  leases: ["إيجارات هتخلص", "ايجارات هتخلص", "Leases ending", "leases ending soon", "m"]
};

// Next steps per answered intent, best first. Defaults per role fill the rest up to 3.
const NEXT = {
  unit_search: ["cheapest", "projects", "count"],
  inventory_count: ["units", "cheapest", "projects"],
  primary: ["projectsCairo", "projects"],
  crm_leads: ["overdue", "unassigned", "waiting"],
  crm_opened_no_followup: ["waiting", "overdue", "viewings"],
  crm_approaching_sla: ["waiting", "unassigned", "slowest"],
  crm_stuck_brokers: ["slowest", "discipline", "waiting"],
  crm_response_time: ["responseLastMonth", "stuck", "waiting"],
  crm_discipline: ["slowest", "stuck", "waiting"],
  crm_broker: ["lastMonth", "slowest", "deals"],
  crm_team: ["lastMonth", "slowest", "deals"],
  crm_brief: ["waiting", "stale", "deals"],
  crm_stale_units: ["units", "villa", "brief"],
  crm_deals: ["lastMonth", "commissions", "winloss"],
  crm_commissions: ["deals", "lastMonth", "winloss"],
  crm_win_loss: ["sources", "lastMonth", "deals"],
  crm_sources: ["winloss", "deals", "lastMonth"],
  crm_leases: ["brief", "deals", "viewings"],
  not_for_role: ["mystats", "waiting", "viewings"],
  crm_viewings: ["waiting", "overdue", "brief"],
  crm_client_matches: ["units", "waiting", "overdue"]
};
const DEFAULTS = {
  manager: ["brief", "waiting", "units", "deals"],
  team_lead: ["brief", "waiting", "units", "viewings"],
  broker: ["brief", "waiting", "units", "viewings"],
  data_entry: ["units", "villa", "cheapest"]
};
const ROLES = ["owner", "manager", "team_lead", "broker", "data_entry"];

/** kind "none" = a unit search with no results: offer wider paths first. */
function suggestionsFor({ intent, kind, role, lang, solo, context } = {}) {
  const en = lang === "en";
  const r = role === "owner" ? "manager" : DEFAULTS[role] ? role : "broker";
  const de = r === "data_entry";
  const base = kind === "none" ? ["projects", "count", "villa"] : NEXT[intent] || [];
  const out = [];
  // After a Primary answer no chip searches units: that would be the other market.
  const unitChips = intent === "primary" && !de ? ["units", "villa", "cheapest", "count"] : [];
  for (const id of [...base, ...DEFAULTS[r]]) {
    const [la, qa, le, qe, flags] = POOL[id];
    if (out.some((s) => s.id === id) || unitChips.includes(id) || (de && !flags.includes("d")) || (solo && flags.includes("t")) || (r !== "manager" && flags.includes("m"))) continue;
    let q = en ? qe : qa;
    const orig = String(context?.originalQuery || "").trim();
    if (id === "cheapest" && orig) q = `${orig} ${en ? "cheapest first" : "الأرخص الأول"}`;
    out.push({ id, label: en ? le : la, q });
    if (out.length === 3) break;
  }
  return out.map(({ label, q }) => ({ label, q }));
}

module.exports = { suggestionsFor, ROLES, NEXT, POOL };
