// services/assistantQuery/router.js — part of services/assistantQuery.js (moved unchanged; use services/assistantQuery.js from outside).
"use strict";

const Router = require("../../domain/assistantRouter");
const HelperQuestions = require("../../domain/helperQuestions");
const HelperAnswers = require("../helperAnswers");
const { cairoDay, cairoMidnight, stageLabel, toCairoLocal } = require("../../domain/leadStages");
const Stages = require("../../domain/leadStages");
const Authz = require("../../lib/authz");
const Vis = require("../../lib/visibility");
const Leads = require("../leads");
const Search = require("../search");
const Assistant = require("../assistant");
const ProjectSearch = require("../projectSearch");
const AnswerLine = require("../../domain/projectAnswerLine");
const Storage = require("../../lib/supabase");
const SearchLink = require("../../domain/searchLink");
const ViewGuard = require("../../lib/viewGuard");
const { formatInterpretation } = require("../../lib/search");
const Charts = require("../../domain/assistantCharts");
const Q = require("../../domain/searchQuery");
const Franco = require("../../domain/franco");
const { langOf, isManagerOrOwner, isTeamLead } = require("./shared");
const { guideWording, readMoneyQuestion, buildUnitAppliedFilters, structuredUnitFilters, answerDates, didYouMean, buildDisambiguateResponse, withSummaries, unitDto } = require("./common");
const { clientLookupAnswer, runClientMatches } = require("./clients");
const { runExecutiveReport } = require("./executive");
const { runCrmLeads } = require("./leadsList");
const { runOwnerPerformance } = require("./owners");
const { runOpenedNoFollowup, runApproachingSla, runStuckBrokers } = require("./attention");
const { runDisciplineOrBroker } = require("./team");
const { runPrices, runCompare } = require("./prices");

const PERIOD_ROUTES = new Set(["crm_team", "crm_broker", "crm_response_time", "crm_deals", "crm_win_loss", "crm_sources"]);

async function queryInner(pool, { AI, actor, agency = null, text, mode = "auto", previousContext = null, homeContext = null, now = new Date(), voicePaid = false, freeAi = false, noAi = false, selection = null, actionId = null }) {
  // No credits or read-only: the fixed answers still run, the AI never does (every AI call throws and the quick reader answers).
  if (noAi) AI = { generateWithCascade: async () => { throw Object.assign(new Error("no credits"), { code: "PLAN_QUOTA_EXCEEDED" }); } };
  const en = langOf(actor) === "en";
  const lang = en ? "en" : "ar";
  const safeMode = Router.MODES.includes(mode) ? mode : "auto";
  const originalText = await guideWording(pool, actor, String(text || "").trim().slice(0, 500));
  const askedText = selection === "unit:find" ? `وحدات: ${originalText}` : selection === "unit:clients" ? `ليدز: ${originalText}` : originalText;
  const cleanText = Router.splitForcePrefix(askedText).text; // "وحدات:" / "ليدز:" prefix cut off
  const selectedBroker = freeAi && typeof selection === "string" && selection.startsWith("broker:") ? selection.slice(7) : null;
  if (!cleanText) return { error: "empty" };
  if (freeAi && /^(?:delete|erase|merge|امسح|احذف|ادمج)(?:\s|$)/.test(Router.normalize(cleanText))) {
    return { intent: "clarify", modeUsed: safeMode, headline: en ? "Search cannot delete or merge records." : "الحذف والدمج مش متاحين من البحث.", cards: [], aiUsed: false };
  }
  // "Add lead": no write here. The app opens its own new-client form from this link (screen NewLead, see the app contract note).
  const newLead = /^(?:add (?:a )?(?:new )?(?:lead|client)|(?:ضيف|أضف|اضف|ضيفلي) (?:ليد|عميل)(?: جديد)?)(?:\s+(?:named|اسمه|اسمها)\s+([\p{L}][\p{L}\p{M} '\-]{0,79}))?[.!؟?]*$/iu.exec(cleanText);
  if (freeAi && safeMode === "auto" && !ViewGuard.active() && !Authz.isDataEntry(actor) && newLead) {
    return {
      intent: "open_form", modeUsed: safeMode, aiUsed: false, cards: [],
      headline: en ? "Open the new client form." : "افتح فورم الليد الجديد.",
      links: [{ screen: "NewLead", label: en ? "New lead" : "ليد جديد", params: newLead[1] ? { name: newLead[1].trim() } : {} }]
    };
  }
  if (freeAi && !ViewGuard.active() && safeMode === "auto" && !Authz.isDataEntry(actor)) {
    const preview =(await require("../helperCommands").preview(pool, actor, cleanText, { en, selection })) ||
      (await require("../leadCommand").fixedPreview(pool, actor, cleanText, { en, selection }));
    if (preview) return { ...preview, modeUsed: safeMode };
    const openLead = /^(?:(?:open|show)(?: me)?(?: the)? (?:lead|client)(?: card(?: for)?)?|(?:افتح|وريني) (?:ملف(?: (?:العميل|الليد))?|العميل|الليد))\s+(.+)$/i.exec(cleanText);
    // "show the lead pipeline" is a fixed question, not a client named "pipeline".
    if (openLead && !HelperQuestions.read(Router.normalize(cleanText))) {
      const q = openLead[1].trim().replace(/[؟?]+$/, "");
      const rows = /\p{L}/u.test(q) && !/^L-\d+$/i.test(q)
        ? await Leads.findByName(pool, actor, q)
        : (await Leads.listLeads(pool, actor, { q, limit: 10, nameLookup: true }, { now })).rows;
      return clientLookupAnswer(rows, selection, safeMode, lang);
    }
    // "هات/فين/العميل/ليد <name>" or a bare L-ref. Falls through when nobody matches: "فين" may mean something else.
    const asked = /^(?:(?:(?:هات|فين)\s+)?(?:العميل|الليد|ليد)|هات|فين)\s+(.+?)[؟?]*$|^(L-\d+)$/i.exec(cleanText);
    if (asked && !HelperQuestions.read(Router.normalize(cleanText))) {
      const q = (asked[1] || asked[2]).trim();
      const rows = /^L-\d+$/i.test(q)
        ? (await Leads.listLeads(pool, actor, { q, limit: 10, nameLookup: true }, { now })).rows
        : await Leads.findByName(pool, actor, q);
      if (rows.length) return clientLookupAnswer(rows, selection, safeMode, lang);
    }
    if (/^(?:assign|reassign|remind me|nudge|log (?:a |the )?call|cancel (?:the |a )?(?:viewing|showing)|schedule (?:a |the )?(?:viewing|showing|follow[ -]?up)|عين|فكرني|حدد معاينه|الغي معاينه|خلصت متابعه|كلمت(?!\s+كام))(?:\s|$)/.test(Router.normalize(cleanText))) {
      return {
        intent: "clarify", modeUsed: safeMode, aiUsed: false, cards: [],
        headline: en ? "Open the lead to make this update." : "افتح الليد عشان تعمل التعديل ده.",
        links: [{ screen: "LeadsList", label: en ? "More details" : "تفاصيل أكتر", params: {} }]
      };
    }
  }

  const dashboardQuestion = Router.normalize(cleanText);
  if (safeMode !== "unit" && Authz.isDataEntry(actor) && HelperQuestions.readWithSpelling(dashboardQuestion)) {
    return { intent: "clarify", modeUsed: safeMode, notForRole: true,
      headline: en ? "Your role does not see lead reports." : "دورك مش بيشوف تقارير الليدز.", cards: [], actions: [], links: [], aiUsed: false };
  }
  const fallbackChoices = [
    { id: "question:funnel", label: en ? "Open lead funnel" : "الفانل بتاع الليدز المفتوحة", key: "funnel" },
    { id: "question:day", label: en ? "My day" : "ورايا إيه النهارده؟", key: "day" },
    { id: "question:followups_late", label: en ? "Overdue follow-ups" : "المتابعات المتأخرة", key: "followups_late" }
  ];
  const newLeadChoices = [
    { id: "question:new_stage", label: en ? "Currently in New" : "لسه في مرحلة جديد", key: "stage", stage: "new" },
    { id: "question:new_today", label: en ? "Added today" : "اتضافوا النهارده", key: "new_leads", window: "today" },
    { id: "question:new_week", label: en ? "Added in the last 7 days" : "اتضافوا آخر 7 أيام", key: "new_leads", window: "custom", when: "last 7 days" }
  ];
  const mine = /(?:^|\s)(?:my|عندي|بتوعي|عليا)(?:\s|$)/.test(dashboardQuestion);
  const chosen = freeAi && !Authz.isDataEntry(actor) && [...fallbackChoices, ...newLeadChoices].find((choice) => choice.id === selection);
  const respond = async (question) => ({ ...(await HelperAnswers.answer(pool, actor, { ...question, mine: question.mine || homeContext?.scope === "me" }, { en, now, stageLabel: (stage) => stageLabel(stage, lang) })), modeUsed: safeMode });
  if (chosen) return respond({ ...chosen, mine });
  const dateOnly = dashboardQuestion.replace(/^(?:طب|طيب|what about)\s+/, "").replace(/[؟?]$/, "");
  if (freeAi && !Authz.isDataEntry(actor) && previousContext?.job === "helper_arrivals" &&
      Date.parse(previousContext.expiresAt) > now.getTime() && /^(?:الاسبوع اللي فات|last week|الاسبوع ده|this week|امبارح|yesterday|النهارده|today)$/.test(dateOnly)) {
    const question = HelperQuestions.read(`جالنا كام ليد ${dateOnly}`);
    if (question?.window) return respond({ ...question, mine: previousContext.mine === true });
  }
  const explicitDates = Router.extractTimeWindow(dashboardQuestion, now);
  const queueText = dashboardQuestion.replace(/^(?:show|what are|which are)\s+/, "").replace(/[؟?]$/, "");
  const liveTabs = {
    "today's calls": "calls_today", "today’s calls": "calls_today", "calls due today": "calls_today",
    "overdue calls": "overdue_calls", "what calls are overdue": "overdue_calls",
    "showings left today": "viewings_today", "معاينات باقي النهارده": "viewings_today", "overdue viewings": "overdue_viewings", "overdue showings": "overdue_viewings", "مكالمات النهارده": "calls_today",
    "مكالمات متاخره": "overdue_calls", "مكالمات متأخرة": "overdue_calls"
  };
  if (safeMode !== "unit" && !Authz.isDataEntry(actor) && Object.hasOwn(liveTabs, queueText)) {
    const tab = liveTabs[queueText];
    const scope = homeContext?.scope;
    const member = Authz.isTeamLead(actor) && scope !== "me";
    const own = scope === "me" || (!Authz.isManager(actor) && !member);
    const filter = member ? { teamLeadId: "members" } : own ? { brokerId: actor.id } : {};
    const service = require("../leads");
    const count = await service.listLeads(pool, actor, { ...filter, ...service.HOME_CALL_TABS[tab], countOnly: true }, { now });
    const names = {
      calls_today: ["Today’s calls", "مكالمات النهارده"], overdue_calls: ["Overdue calls", "مكالمات متأخرة"],
      viewings_today: ["Today’s showings", "معاينات النهارده"], overdue_viewings: ["Overdue showings", "معاينات متأخرة"]
    };
    return {
      intent: "crm_leads", modeUsed: safeMode, headline: names[tab][en ? 0 : 1] + ": " + count.total,
      cards: [
        ...(own ? [] : await HelperAnswers.byBroker(pool, actor, { ...filter, ...service.HOME_CALL_TABS[tab] }, { tab, title: names[tab][en ? 0 : 1], en, now })),
        ...(tab === "overdue_viewings" ? await HelperAnswers.lateShowings(pool, actor, filter, { en, now }) : [])
      ],
      actions: [], aiUsed: false,
      links: count.total > 0 ? [{ label: `${names[tab][en ? 0 : 1]} · ${count.total}`,
        // Overdue showings open the calendar's own list, which has each showing's date.
        ...(tab === "overdue_viewings"
          ? HelperAnswers.lateCalendar(actor, names[tab][en ? 0 : 1], { own })
          : { screen: "LeadsList", params: { tab, label: names[tab][en ? 0 : 1], ...(member ? { team: "members" } : own ? { broker: actor.id } : {}) } }) }] : []
    };
  }
  if (safeMode !== "unit" && Authz.isTeamLead(actor) &&
      /\bteam\b|(?:فريقي|الفريق)/.test(dashboardQuestion) &&
      /commission|financial|revenue|money|target|عمول|فلوس|تارجت/.test(dashboardQuestion)) {
    return {
      intent: "clarify", modeUsed: safeMode, notForRole: true,
      headline: en ? "Your personal finances and targets are available in Me." : "فلوسك وأهدافك الشخصية موجودة في أنا.",
      cards: [], actions: [], links: [], aiUsed: false
    };
  }
  if (safeMode !== "unit" &&
      /^(?:show )?(?:(?:my|team|agency) )?cold[- ]call (?:outputs?|leads|units)(?:\s+(?:in|for|over|last|past).*)?[؟?]?$/.test(dashboardQuestion)) {
    const asked = /^team /.test(dashboardQuestion) ? "team" : /^(?:show )?my /.test(dashboardQuestion) ? "me" : homeContext?.scope;
    const scope = asked === "team" && Authz.isTeamLead(actor) ? "team"
      : asked !== "me" && Authz.isManager(actor) ? "agency" : "me";
    const dates = explicitDates || homeContext;
    const range = Router.resolveInterval({ from: dates?.from, to: dates?.to, now, days: 7 });
    if (range.error) return { error: range.error };
    const filters = { scope, from: range.from.toISOString(), to: range.to.toISOString() };
    const summary = await require("../homePerformance").coldOutputs(pool, actor, scope, filters);
    return {
      intent: "crm_cold_calls", modeUsed: safeMode, headline: en ? "Cold-call outputs" : "نتائج قوائم المكالمات",
      windowLabel: answerDates(range, en),
      cards: [{ kind: "bar_breakdown", title: en ? "Cold-call outputs" : "نتائج قوائم المكالمات", rows: [["lead_created", en ? "Leads" : "ليدز", summary.leads], ["unit_created", en ? "Units" : "وحدات", summary.units]]
        .map(([kind, label, count]) => ({ key: kind, label, count, link: { screen: "ColdCallOutputs", params: { ...filters, kind } } })) }],
      actions: [], aiUsed: false,
      links: [
        { label: (en ? "Leads: " : "ليدز: ") + summary.leads, screen: "ColdCallOutputs", params: { ...filters, kind: "lead_created" } },
        { label: (en ? "Units: " : "وحدات: ") + summary.units, screen: "ColdCallOutputs", params: { ...filters, kind: "unit_created" } }
      ]
    };
  }
  const cashQuestion = /^(?:show )?(?:agency )?money (received|paid)(?:\s+(?:in|for|over|last|past).*)?[؟?]?$/.exec(dashboardQuestion);
  const commissionQuestion = /^(?:show )?(?:(agency) booked commission|(my) deal commission share|booked commission)(?:\s+(?:in|for|over|last|past).*)?[؟?]?$/.exec(dashboardQuestion);
  if (safeMode !== "unit" && (cashQuestion || commissionQuestion) && !Authz.isDataEntry(actor)) {
    const dates = explicitDates || homeContext;
    const resolved = Router.resolveInterval({ from: dates?.from, to: dates?.to, now, days: 7 });
    if (resolved.error) return { error: resolved.error };
    const range = { from: resolved.from.toISOString(), to: resolved.to.toISOString() };
    const Performance = require("../homePerformance");
    const agency = Authz.isAgencyOwner(actor) && (Boolean(cashQuestion || commissionQuestion?.[1]) ||
      (homeContext?.scope !== "me" && !commissionQuestion?.[2]));
    const allowed = cashQuestion || commissionQuestion?.[1] ? agency
      : homeContext?.scope !== "team" || Boolean(commissionQuestion?.[2]);
    if (!allowed) return { intent: "clarify", modeUsed: safeMode, notForRole: true,
      headline: en ? "This report is available to the agency owner." : "التقرير ده متاح لمالك الشركة.",
      cards: [], actions: [], links: [], aiUsed: false };
    const metric = cashQuestion?.[1];
    const figure = metric ? (await Performance.cashActivity(pool, actor, range))[metric] :
      await (agency ? Performance.bookedCommission(pool, actor, range) : Performance.personalCommission(pool, actor, range));
    const title = metric === "received" ? (en ? "Money received" : "فلوس اتحصلت")
      : metric === "paid" ? (en ? "Money paid" : "فلوس اتدفعت")
      : agency ? (en ? "Booked commission · Resale & leases" : "عمولة الريسيل والإيجارات")
      : (en ? "My deal commission share" : "حصتي في عمولة الصفقات");
    const value = figure.missing.length
      ? [figure.original.join(" + "), en ? "EGP estimate incomplete" : "تحويل الجنيه ناقص"].filter(Boolean).join(" · ")
      : figure.display;
    return {
      intent: "crm_commissions", modeUsed: safeMode, headline: title + ": " + value,
      windowLabel: answerDates(resolved, en),
      cards: [{ kind: "metric_row", items: [{ label: title, value }] }], actions: [], aiUsed: false,
      links: [{ label: en ? "View matching records" : "شوف السجلات", screen: metric ? "CashActivity" : "Deals",
        params: metric ? { ...range, metric } : { ...range, closedOnly: true, bookedOnly: agency, shareOnly: !agency } }]
    };
  }
  const closingQuestion = /^(?:how many )?(?:sales (?:did )?(?:(?:my team|i|we) )?close|leases (?:did )?(?:(?:my team|i|we) )?sign|(?:my team|i|we) closed (?:deals|sales)|(?:sales|deals) closed|leases signed)(?:\s+(?:in|for|over)\s+.*)?[؟?]?$/.test(dashboardQuestion);
  if (safeMode !== "unit" && !Authz.isDataEntry(actor) && closingQuestion) {
    const asked = /\bmy team\b/.test(dashboardQuestion) ? "team" : /\bi\b/.test(dashboardQuestion) ? "me" : homeContext?.scope;
    const scope = asked === "team" && Authz.isTeamLead(actor) ? "team"
      : asked !== "me" && Authz.isManager(actor) ? "agency" : "me";
    const dates = explicitDates || homeContext;
    const resolved = Router.resolveInterval({ from: dates?.from, to: dates?.to, now, days: 7 });
    if (resolved.error) return { error: resolved.error };
    const range = { from: resolved.from.toISOString(), to: resolved.to.toISOString() };
    const metric = /\bleases\b/.test(dashboardQuestion) ? "leases" : "sales";
    const series = await require("../homePerformance").closingSeries(pool, actor, scope, range);
    const caption = metric === "leases" ? (en ? "Leases signed" : "عقود الإيجار الموقعة") : (en ? "Sales closed" : "المبيعات المقفولة");
    return {
      intent: "crm_deals", modeUsed: safeMode, headline: caption + ": " + series[metric].total,
      windowLabel: answerDates(resolved, en),
      cards: [Charts.trendCard({ title: caption, en, points: series[metric].values.map((value, i) => ({ label: Router.addCairoDaysYmd(Stages.cairoDay(resolved.from), i), value })) })].filter(Boolean),
      actions: [], aiUsed: false,
      links: [{ label: en ? "View matching deals" : "شوف الصفقات", screen: "Deals",
        params: { ...range, closedOnly: true, closingScope: scope, dealType: metric === "leases" ? "rent" : "sale" } }]
    };
  }
  if (safeMode !== "unit" && Authz.isManager(actor) &&
      /^(?:show )?(?:agency )?(?:(?:new )?leads by stage|lead pipeline|(?:ليدز|الليدز) حسب المرحل[هة])/.test(dashboardQuestion)) {
    const dates = explicitDates || (/new leads|ليدز جديد/.test(dashboardQuestion) && homeContext?.scope === "agency" ? homeContext : null);
    const created = dates?.from && dates?.to ? Router.resolveInterval({ from: dates.from, to: dates.to, now }) : null;
    if (created?.error) return { error: created.error };
    const counts = await HelperAnswers.countPipeline(pool, actor, { created, now });
    const stages = (created ? Stages.STAGES : Stages.STAGES.filter((s) => !Stages.isClosed(s))).map((stage) => ({ stage, count: counts[stage] }));
    const total = stages.reduce((sum, r) => sum + r.count, 0);
    return {
      intent: "crm_leads",
      modeUsed: safeMode,
      headline: `${created ? (en ? "New agency leads by stage" : "ليدز الشركة الجديدة حسب المرحلة") : (en ? "Open agency leads by stage" : "ليدز الشركة المفتوحة حسب المرحلة")} · ${total}`,
      windowLabel: created ? answerDates(created, en) : HelperAnswers.closedSummary(counts, en),
      cards: [{ kind: "bar_breakdown", layout: "stages", title: en ? "Leads by stage" : "الليدز حسب المرحلة", rows: stages.map(({ stage, count }) => ({
        key: stage, label: stageLabel(stage, lang), count,
        link: { screen: "LeadsList", params: { tab: stage, ...(created ? { period: { days: "custom", from: created.since.toISOString(), to: created.until.toISOString() } } : {}) } }
      })) }],
      actions: [],
      links: created ? [] : HelperAnswers.bottleneckLinks(counts, { en }),
      ...(created ? {} : { suggestions: HelperAnswers.allStagesSuggestion({ en, own: false }) }),
      aiUsed: false
    };
  }

  // Personal questions must keep the viewer's scope even when a legacy queue also matches.
  const fixedQuestion = safeMode !== "unit" && !Authz.isDataEntry(actor) && HelperQuestions.readWithSpelling(dashboardQuestion);
  const helper = fixedQuestion && (fixedQuestion.mine || Router.classifyAssistantQuery({ text: cleanText, now }).route !== "crm_leads") && fixedQuestion;
  if (helper && helper.key === "showings") {
    const route = { route: "crm_viewings", next: helper.next, windowInfo: Router.extractTimeWindow(helper.when || "today", now) };
    if (helper.mine) route.brokerId = actor.id;
    if (helper.person) {
      if (!Authz.isManager(actor) && !Authz.isTeamLead(actor)) return { intent: "clarify", modeUsed: safeMode, notForRole: true, headline: en ? "You can see your own showings only." : "تقدر تشوف معايناتك انت بس.", cards: [], actions: [], links: [], aiUsed: false };
      const { rows: team } = await pool.query("SELECT id, name FROM brokers WHERE agency_id = $1 AND is_active AND ($2::uuid IS NULL OR id = $2 OR team_lead_id = $2)", [actor.agency_id, Authz.isManager(actor) ? null : actor.id]);
      const matches = Router.pickBrokers(team, helper.person, selectedBroker);
      const near = !matches.length && didYouMean({ people: team, raw: helper.person, queryText: cleanText, en, sameAction: freeAi });
      if (near) return { ...near, modeUsed: safeMode };
      if (matches.length !== 1) {
        return matches.length
          ? { ...buildDisambiguateResponse({ queryText: cleanText, rawBroker: helper.person, matches, en, sameAction: freeAi }), modeUsed: safeMode }
          : { intent: "clarify", modeUsed: safeMode, headline: en ? `No one called "${helper.person}" in the team.` : `مفيش حد في الفريق بالاسم "${helper.person}".`, cards: [], actions: [], links: [], aiUsed: false };
      }
      route.brokerId = matches[0].id;
      route.brokerName = matches[0].name;
    }
    return { ...(await runExecutiveReport(pool, actor, route, now, en, cleanText)), modeUsed: safeMode };
  }
  // "How many calls did Mona make today": one person's calls, named like a showings question (a manager or team lead only).
  if (helper && helper.key === "calls_made" && helper.person) {
    if (!Authz.isManager(actor) && !Authz.isTeamLead(actor)) return { intent: "clarify", modeUsed: safeMode, notForRole: true, headline: en ? "You can see your own calls only." : "تقدر تشوف مكالماتك انت بس.", cards: [], actions: [], links: [], aiUsed: false };
    const { rows: team } = await pool.query("SELECT id, name FROM brokers WHERE agency_id = $1 AND is_active AND ($2::uuid IS NULL OR id = $2 OR team_lead_id = $2)", [actor.agency_id, Authz.isManager(actor) ? null : actor.id]);
    const matches = Router.pickBrokers(team, helper.person, selectedBroker);
    const near = !matches.length && didYouMean({ people: team, raw: helper.person, queryText: cleanText, en, sameAction: freeAi });
    if (near) return { ...near, modeUsed: safeMode };
    if (matches.length !== 1) {
      return matches.length
        ? { ...buildDisambiguateResponse({ queryText: cleanText, rawBroker: helper.person, matches, en, sameAction: freeAi }), modeUsed: safeMode }
        : { intent: "clarify", modeUsed: safeMode, headline: en ? `No one called "${helper.person}" in the team.` : `مفيش حد في الفريق بالاسم "${helper.person}".`, cards: [], actions: [], links: [], aiUsed: false };
    }
    return { ...(await HelperAnswers.answer(pool, actor, { ...helper, person: undefined, brokerId: matches[0].id, personName: matches[0].name }, { en, now, stageLabel: (s) => stageLabel(s, lang) })), modeUsed: safeMode };
  }
  if (helper) {
    if (freeAi && helper.key === "new_leads" && !helper.window) {
      return { intent: "clarify", modeUsed: safeMode, headline: en ? "Do you mean leads in New, or leads added recently?" : "تقصد الليدز اللي لسه في مرحلة جديد ولا اللي اتضافوا قريب؟", cards: [], awaitingSelection: true, choices: newLeadChoices.map(({ id, label }) => ({ id, label })), aiUsed: false };
    }
    const found = await HelperAnswers.answer(pool, actor, { ...helper, mine: helper.mine || homeContext?.scope === "me" }, { en, now, stageLabel: (s) => stageLabel(s, lang) });
    return { ...found, modeUsed: safeMode };
  }

  if (safeMode !== "unit" && !Authz.isDataEntry(actor) &&
      /^(?:(?:which|what) leases (?:have )?expired|(?:show )?expired leases|عقود الايجار المنتهيه)[؟?]?$/.test(Router.normalize(cleanText))) {
    const leases = await require("../leases").list(pool, actor, { expired: true, now });
    return {
      intent: "crm_leases", modeUsed: safeMode,
      headline: !leases.length
        ? (en ? "No expired leases to review" : "مفيش عقود إيجار منتهية محتاجة مراجعة")
        : en ? "Expired leases to review: " + leases.length : "عقود إيجار منتهية للمراجعة: " + leases.length,
      windowLabel: en ? "Now" : "دلوقتي",
      cards: [{ kind: "metric_row", items: [{ label: en ? "Expired leases" : "عقود منتهية", value: leases.length, tone: leases.length ? "warn" : "ok" }] }], actions: [],
      links: [{ label: en ? "View expired leases" : "شوف العقود المنتهية", screen: "Leases", params: { expired: true } }],
      aiUsed: false
    };
  }

  const francoWords = cleanText.toLowerCase().match(/[a-z0-9']+/g) || [];
  if (freeAi && francoWords.some((word) => /\d/.test(word) && Object.hasOwn(Franco.LEXICON, word))) {
    return { intent: "clarify", modeUsed: safeMode, headline: en ? "Write your question in Arabic or English." : "اكتب سؤالك بالعربي أو بالإنجليزي.", cards: [], actions: [], links: [], aiUsed: false };
  }
  // A follow-up never crosses markets: a locked mode drops the other market's result, and Auto drops a Primary-locked one.
  const before = ["resale", "primary"].includes(previousContext?.mode) ? previousContext.mode : previousContext?.market;
  if ((["resale", "primary"].includes(safeMode) && before && before !== safeMode) || (safeMode === "auto" && previousContext?.mode === "primary")) previousContext = null;
  const routeInfo = Router.classifyAssistantQuery({ text: askedText, mode: safeMode, now, previousContext, allowFranco: !freeAi });
  routeInfo.selectedBroker = selectedBroker;
  routeInfo.sameAction = freeAi;
  let homePeriod = null;
  // No date in the words: period answers follow the period picked on Home. Snapshots (open, late, roster) stay "now".
  if (!explicitDates && homeContext?.from && homeContext?.to) {
    const picked = Router.resolveInterval({ from: homeContext.from, to: homeContext.to, now });
    if (!picked.error) {
      const label = answerDates({ since: picked.from, until: picked.to }, en);
      const period = { from: picked.from, to: picked.to, since: picked.from, until: picked.to, labelEn: label, labelAr: label };
      if (PERIOD_ROUTES.has(routeInfo.route) && !routeInfo.windowInfo && !routeInfo.leadsOf) routeInfo.windowInfo = period;
      if (routeInfo.leadActivity === "assigned") routeInfo.windows = [period];
      homePeriod = period;
    }
  }
  const nameOnly = /^[\p{L}\p{M}'-]+(?:\s+[\p{L}\p{M}'-]+){1,5}$/u.test(cleanText);
  const canLookupName = freeAi && safeMode === "auto" && !ViewGuard.active() && !Authz.isDataEntry(actor) && nameOnly
    && !HelperQuestions.safeSignals(dashboardQuestion).length;
  if (canLookupName && routeInfo.route === "clarify" && routeInfo.clarifyKind === "unknown_question") {
    const rows = await Leads.findByName(pool, actor, cleanText);
    if (rows.length) return clientLookupAnswer(rows, selection, safeMode, lang);
  }
  if (Authz.isDataEntry(actor) && routeInfo.route !== "unit_search" && routeInfo.route !== "crm_stale_units") {
    return {
      intent: "clarify",
      modeUsed: safeMode,
      headline: en ? "Try searching units by code or compound." : "جرّب تدور بكود الوحدة أو الكمبوند.",
      windowLabel: "",
      cards: [],
      actions: [],
      links: [{ label: en ? "Units list" : "قائمة الوحدات", screen: "UnitsList", params: {} }],
      aiUsed: false
    };
  }

  const moneyAsk = safeMode !== "unit" && !Authz.isDataEntry(actor) ? readMoneyQuestion(Router.normalize(cleanText)) : null;
  if (moneyAsk) {
    const Money = require("../dealMoney");
    // Follows Home's period, else this month. Cash still with brokers is a balance, so no period applies to it.
    const range = homePeriod;
    const summary = await Money.monthlySummary(pool, actor, now, range);
    const agencyScope = summary.scope === "agency";
    if (!agencyScope && (moneyAsk === "company" || moneyAsk === "brokers")) {
      return { intent: "clarify", modeUsed: safeMode, notForRole: true,
        headline: en ? "Company money is limited to managers." : "فلوس الشركة للمديرين وصاحب الشركة بس.",
        cards: [], actions: [], links: [], aiUsed: false };
    }
    // "284000.00 EGP" reads as "284,000 ج.م".
    const pretty = (text) => String(text).replace(/(\d+)(\.\d+)? (EGP|USD|EUR)/g, (_, whole, cents = "", code) =>
      `${Number(whole).toLocaleString("en-US")}${/^\.0*$/.test(cents) ? "" : cents} ${!en && code === "EGP" ? "ج.م" : code}`);
    const show = (figure) => {
      const amount = figure.original.join(" + ") || "0 EGP";
      if (figure.egp.missing.length) return `${pretty(amount)} · ${en ? "EGP estimate incomplete" : "تقدير الجنيه ناقص"}`;
      return pretty(!figure.original.length || amount === figure.egp.display ? amount : `${amount} ≈ ${figure.egp.display}`);
    };
    const month = now.toISOString();
    const when = moneyAsk === "cash" ? (en ? "Now" : "دلوقتي") : range ? range.labelAr : (en ? "This month" : "الشهر ده");
    // The owner's totals open the entries behind them, over the same days.
    const days = range ? { from: new Date(range.from).toISOString(), to: new Date(range.to).toISOString() }
      : (({ start }) => ({ from: start.toISOString(), to: month }))(require("../targets").monthOf(now));
    const cashLink = (metric, label) => Authz.isAgencyOwner(actor) && summary[metric].original.length
      ? [{ label, screen: "CashActivity", params: { metric, ...days } }] : [];
    const overview = [{ label: en ? "Open money" : "افتح الفلوس", screen: "Deals", params: { showMoneyOverview: true } }];
    const answer = (headline, items, links, charts = []) => ({ intent: "crm_commissions", modeUsed: safeMode, headline,
      windowLabel: when, cards: [...(items.length ? [{ kind: "metric_row", items }] : []), ...charts], actions: [], links, aiUsed: false });

    if (moneyAsk === "brokers") {
      const people = await Money.byBroker(pool, actor, "paid", now, range);
      if (!people.length) return answer(en ? "Nothing paid to brokers in this period" : "لسه مفيش فلوس اتدفعت للبروكرز في الفترة دي", [], overview);
      const ids = new Set(people.map((p) => p.id)).size;
      return answer(en ? `Paid to ${ids} broker(s)` : `اتدفع لـ ${ids} بروكر`,
        people.map((p) => ({ label: p.name, value: pretty(p.total) })), cashLink("paid", en ? "Payout entries" : "تفاصيل المدفوعات"));
    }
    if (moneyAsk === "cash") {
      const people = agencyScope ? await Money.byBroker(pool, actor, "with_brokers", now, range) : [];
      const held = summary.with_brokers;
      if (!held.original.length) return answer(en ? "No client money is waiting to be handed over" : "مفيش فلوس عملاء لسه متسلمتش للشركة", [], []);
      return answer(`${agencyScope ? (en ? "Still with brokers" : "لسه مع البروكرز") : (en ? "Still with you" : "لسه معاك")}: ${show(held)}`,
        people.map((p) => ({ label: p.name, value: pretty(p.total) })), overview);
    }
    if (moneyAsk === "company") {
      const left = !summary.received.egp.missing.length && !summary.paid.egp.missing.length
        ? BigInt(summary.received.egp.totalMinor) - BigInt(summary.paid.egp.totalMinor) : null;
      const net = left === null ? null : pretty(`${Number(left) / 100} EGP`);
      return answer(net === null ? (en ? "Company money" : "فلوس الشركة") : (en ? `Left for the company: ${net}` : `الباقي للشركة: ${net}`), [
        { label: en ? "Collected" : "اتحصل", value: show(summary.received) },
        { label: en ? "Paid to brokers and partners" : "اتدفع للبروكرز والشركا", value: show(summary.paid) }
      ], [...cashLink("received", en ? "Collection entries" : "تفاصيل التحصيل"), ...cashLink("paid", en ? "Payout entries" : "تفاصيل المدفوعات")]);
    }
    const items = [];
    const charts = [];
    for (const [key, label] of [
      ["received", en ? "Agency collections" : "تحصيل الشركة"],
      ["paid", summary.scope === "personal" ? (en ? "Paid to you" : "اتدفع لك") : (en ? "Agency payouts" : "مدفوعات الشركة")]
    ]) {
      const figure = summary[key];
      if (!figure) continue;
      items.push({ label, value: show(figure), tone: "neutral" });
      for (const currency of Object.keys(figure.amounts).slice(0, 3)) {
        const weeks = figure.weekly.filter((row) => row.currency === currency);
        // Week-of-month bars only make sense for a calendar month with more than one week of entries.
        if (range || weeks.length < 2 || weeks.some((row) => Number(row.amount) > Number.MAX_SAFE_INTEGER)) continue;
        const monthName = new Intl.DateTimeFormat(en ? "en-EG" : "ar-EG-u-nu-latn", { month: "long", timeZone: "UTC" }).format(new Date(summary.from));
        const lastDay = new Date(Date.parse(summary.to) - 86400000).getUTCDate();
        charts.push({
          kind: "bar_breakdown", title: `${label} · ${currency}`,
          rows: weeks.map((row) => ({ key: `${currency}-${row.week}`,
            label: `\u200e${row.week * 7 + 1}–${Math.min(row.week * 7 + 7, lastDay)}\u200e ${monthName}`,
            count: Number(row.amount), valueLabel: pretty(`${row.amount} ${currency}`) }))
        });
      }
    }
    const held = summary.with_brokers;
    if (held.original.length) {
      items.push({ label: agencyScope ? (en ? "Collections still with brokers" : "تحصيل لسه مع البروكرز") :
        (en ? "Collections still with you" : "تحصيل لسه معاك"), value: show(held) });
    }
    const main = agencyScope ? summary.received : summary.paid;
    return answer(`${agencyScope ? (en ? "Collected" : "حصّلنا") : (en ? "Paid to you" : "اتدفع لك")}: ${show(main)}`, items,
      agencyScope && cashLink("received", "x").length ? [...cashLink("received", en ? "Collection entries" : "تفاصيل التحصيل"), ...cashLink("paid", en ? "Payout entries" : "تفاصيل المدفوعات")] : overview, charts);
  }

  if (safeMode === "auto" && !Authz.isDataEntry(actor) &&
      /^(?:when (?:will i get paid|is my next payout)|عمولتي هتنزل امتي|هاقبض امتي)[؟?]?$/.test(Router.normalize(cleanText))) {
    const payouts = await require("../dealMoney").upcomingPayouts(pool, actor);
    const headline = payouts.length ? (en ? "Your upcoming payouts" : "عمولاتك اللي جاية") :
      (en ? "You have no open payouts" : "مفيش عمولات مفتوحة ليك");
    const items = payouts.map((row) => ({
      label: row.ref,
      value: `${en ? "Eligible" : "جاهز للصرف"} ${row.eligible} · ${row.scheduledOn || (en ? "No payout date set" : "ميعاد الصرف لسه متحددش")}`
    }));
    return { intent: "crm_commissions", modeUsed: safeMode, headline, windowLabel: "", cards: items.length ? [{ kind: "metric_row", items }] : [],
      actions: [], links: [{ label: en ? "Open deals" : "افتح الصفقات", screen: "Deals", params: {} }], aiUsed: false };
  }

  const targetQuestion = /^(?:how far (?:am i|are we) from (?:my|our) (?:monthly )?target|(?:my|team|agency) target progress|فاضل(?:ل?ي|نا) كام علي التارجت)[؟?]?$/.exec(Router.normalize(cleanText));
  if (safeMode === "auto" && targetQuestion && !Authz.isDataEntry(actor)) {
    if (Authz.isTeamLead(actor) && /team|agency|are we|فاضلنا/.test(targetQuestion[0])) {
      return { intent: "clarify", modeUsed: safeMode, notForRole: true,
        headline: en ? "You can view your personal target in Me." : "تقدر تشوف هدفك الشخصي في أنا.",
        cards: [], actions: [], links: [], aiUsed: false };
    }
    const group = /team|agency|are we|فاضلنا/.test(targetQuestion[0]);
    const Targets = require("../targets");
    const goal = await Targets.summary(pool, actor, { group, now });
    const { start } = Targets.monthOf(now);
    const whose = goal.scope === "agency" ? (en ? "Agency targets" : "أهداف الشركة")
      : goal.scope === "team" ? (en ? "Team targets" : "أهداف الفريق") : (en ? "Your targets" : "أهدافك");
    const noTarget = group && !goal.target_deals && !goal.target_commission;
    const short = [
      ...(goal.target_deals > goal.deals ? [`${goal.target_deals - goal.deals} ${en ? "deal(s)" : "صفقة"}`] : []),
      ...(goal.target_commission > goal.commission ? [`${(goal.target_commission - goal.commission).toLocaleString("en-US")} ${en ? "EGP" : "ج.م"}`] : [])
    ].join(en ? " and " : " و");
    const title = !group ? whose : noTarget ? (en ? "No company target set yet" : "لسه مفيش تارجت للشركة")
      : short ? (en ? `${short} to go` : `فاضل ${short}`) : (en ? "Target reached" : "التارجت اتحقق");
    return { intent: "crm_commissions", modeUsed: safeMode, headline: title,
      windowLabel: en ? "This month" : "الشهر ده", aiUsed: false, actions: [],
      cards: [{ kind: "metric_row", items: [
        { label: en ? "Deals signed" : "الصفقات الموقعة", value: goal.target_deals ? `${goal.deals} / ${goal.target_deals}` : goal.deals },
        { label: group ? (en ? "Deal commission" : "عمولة الصفقات") : (en ? "Commission brought" : "العمولة اللي جبتها"), value: goal.target_commission ? `${goal.commission.toLocaleString("en-US")} / ${goal.target_commission.toLocaleString("en-US")}` : goal.commission, unit: "EGP" },
        { label: en ? "Days left" : "الأيام المتبقية", value: goal.daysLeft }
      ] },
      ...[["deals", en ? "Deals" : "الصفقات", goal.deals, goal.target_deals], ["commission", en ? "Commission" : "العمولة", goal.commission, goal.target_commission]]
        .filter(([, , , target]) => target > 0)
        .map(([key, label, count, target]) => ({ kind: "bar_breakdown", title: label, rows: [{ key, label, count, goal: target, valueLabel: `${count.toLocaleString("en-US")} / ${target.toLocaleString("en-US")}` }] }))], links: [...(noTarget ? [{ label: en ? "Set targets" : "حدد التارجت", screen: "Team", params: {} }] : []), { label: en ? "Open deals" : "افتح الصفقات", screen: "Deals",
        params: { from: start.toISOString(), to: now.toISOString(), closedOnly: true,
          ...(goal.scope === "personal" && Authz.isManager(actor) ? { brokerId: actor.id, brokerRole: "participant" } : {}) } }] };
  }

  if (freeAi && routeInfo.route === "unit_search" && !routeInfo.budgetBump) {
    const { filters } = Q.fallbackParse(cleanText, { allowFranco: false });
    const hasUnitClue = filters.code || filters.listing_type || filters.area_scope || filters.property_types?.length || filters.places?.length ||
      [filters.price_min, filters.price_max, filters.area_min, filters.area_max, filters.bedrooms_min, filters.bedrooms_max].some((value) => value != null);
    const place = filters.place_terms?.[0];
    const knownPlace = !hasUnitClue && place && (await pool.query(
      `SELECT 1 FROM listings l WHERE l.agency_id = $1 AND ${Vis.units("l")}
        AND (lower(l.compound) = lower($2) OR lower(l.district) = lower($2) OR lower(l.city) = lower($2)) LIMIT 1`,
      [actor.agency_id, place]
    )).rows.length;
    if (!hasUnitClue && !knownPlace) {
      if (canLookupName) {
        const rows = await Leads.findByName(pool, actor, cleanText);
        if (rows.length) return clientLookupAnswer(rows, selection, safeMode, lang);
      }
      const languageHint = Franco.toArabic(cleanText) !== cleanText;
      const headline = languageHint
        ? (en ? "Write your question in Arabic or English." : "اكتب سؤالك بالعربي أو بالإنجليزي.")
        : (en ? "What would you like to look up? For units, mention an area, type, or budget." : "تحب تدور على إيه؟ لو بتدور على وحدة، اكتب المنطقة أو النوع أو الميزانية.");
      return { intent: "clarify", modeUsed: safeMode, headline, cards: [], actions: [], links: [], aiUsed: false };
    }
  }
  if (safeMode !== "unit" && /^(?:my due cold calls|which cold calls are due|cold calls due now|مكالماتي المستحقه|مكالماتي دلوقتي)[؟?]?$/.test(dashboardQuestion)) {
    const due = await require("../coldCallResults").dueCallsFor(pool, actor, now);
    return {
      intent: "crm_cold_calls", modeUsed: safeMode,
      headline: (en ? "My due cold calls: " : "مكالماتي دلوقتي: ") + (due?.due ?? 0),
      cards: [{ kind: "metric_row", items: [{ label: en ? "Due calls" : "مكالمات جه وقتها", value: due?.due ?? 0 }] }], actions: [],
      links: due?.due ? [{ label: en ? "Start calling" : "ابدأ الاتصال", screen: "ColdCallSheet", params: { id: "all-due" } }] : [],
      aiUsed: false
    };
  }

  // Cold-call campaigns: answered from the Results data (no AI), before the general CRM routes.
  if (safeMode === "auto" || safeMode === "reports") {
    const campaign = await require("../coldCallResults").askCampaign(pool, actor, cleanText, { en, now });
    if (campaign) return campaign;
  }

  if (routeInfo.route === "clarify") {
    if (routeInfo.clarifyKind === "switch_market") {
      const primary = routeInfo.market === "primary";
      return {
        intent: "clarify",
        modeUsed: safeMode,
        headline: primary
          ? (en ? "You're searching Resale. Switch to Primary for this." : "انت بتدور في الريسيل. حوّل لبرايمري عشان السؤال ده.")
          : (en ? "You're searching Primary. Switch to Resale for this." : "انت بتدور في البرايمري. حوّل للريسيل عشان السؤال ده."),
        windowLabel: en ? "Choose market" : "اختر السوق",
        understood: { job: "clarify_market", market: null, appliedFilters: [], exclusions: [], unsupportedFilters: [] },
        cards: [],
        actions: [{ kind: "pivot_mode", mode: routeInfo.market, label: primary ? (en ? "Switch to Primary" : "حوّل لبرايمري") : (en ? "Switch to Resale" : "حوّل للريسيل") }],
        links: [],
        nextContext: null,
        aiUsed: false
      };
    }
    if (routeInfo.clarifyKind === "owner_date") {
      return { intent: "clarify", headline: en ? "Which dates should I use?" : "تحب أحسب الصفقات من أنهي يوم لحد أنهي يوم؟", windowLabel: "", cards: [], actions: [], links: [], aiUsed: false };
    }
    if (routeInfo.clarifyKind === "unknown_question") {
      if (freeAi && !ViewGuard.active() && !Authz.isDataEntry(actor) && (safeMode === "auto" || safeMode === "reports")) {
        // Send only vocabulary we own, with all other words removed before the provider sees them.
        const signals = HelperQuestions.safeSignals(dashboardQuestion);
        let ordered = fallbackChoices;
        let aiUsed = false;
        // Capped, slow or failing AI leaves the fixed choices (lib/ai.js helper gate: 3 s deadline, concurrency and per-minute caps).
        if (signals.length && AI?.generateWithCascade) {
          try {
            const out = await AI.generateWithCascade({
              contents: `Pick the closest option for these approved CRM keywords: ${JSON.stringify(signals)}. Reply with only one of: funnel, day, followups_late, unknown.`,
              operationType: "assistant",
              ctx: { pool, broker: actor, free: true, helper: { brokerId: actor.id, agencyId: actor.agency_id, actionId } }
            });
            const best = fallbackChoices.find((choice) => choice.key === out.text.trim());
            if (best) {
              ordered = [best, ...fallbackChoices.filter((choice) => choice !== best)];
              aiUsed = true;
            }
          } catch {
            // Fixed choices stay available when the model is off or unavailable.
          }
        }
        return { intent: "clarify", modeUsed: safeMode, headline: en ? "Which of these did you mean?" : "كنت تقصد أنهي سؤال؟", understood: { job: "clarify_question", market: null, appliedFilters: [] }, cards: [], awaitingSelection: true, choices: ordered.map(({ id, label }) => ({ id, label })), aiUsed };
      }
      return {
        intent: "clarify",
        modeUsed: safeMode,
        headline: en ? "I didn't get that one. Try one of these:" : "مفهمتش السؤال ده. جرّب واحدة من دول:",
        windowLabel: en ? "Clarification needed" : "وضّح طلبك",
        understood: { job: "clarify_question", market: null, appliedFilters: [], exclusions: [], unsupportedFilters: [] },
        cards: [],
        actions: [],
        links: [],
        aiUsed: false
      };
    }
    if (routeInfo.clarifyKind === "units_or_clients") {
      if (freeAi) return {
        intent: "clarify", clarifyKind: "units_or_clients", modeUsed: safeMode, aiUsed: false, cards: [], awaitingSelection: true,
        headline: en ? "Do you want units or matching clients?" : "تحب أدوّر على وحدات، ولا أعرض الليدز اللي طالبين ده؟",
        choices: [
          { id: "unit:find", label: en ? "Find units" : "دوّر على وحدات" },
          { id: "unit:clients", label: en ? "Show clients" : "اعرض الليدز" }
        ]
      };
      return {
        intent: "clarify",
        clarifyKind: "units_or_clients",
        modeUsed: safeMode,
        headline: en ? "Do you want to find units, or see which clients want this?" : "تحب أدوّر على وحدات، ولا أعرض الليدز اللي طالبين ده؟",
        windowLabel: en ? "Clarification needed" : "وضّح طلبك",
        understood: { job: "clarify_units_or_clients", market: null, appliedFilters: [], exclusions: [], unsupportedFilters: [] },
        cards: [],
        actions: [],
        links: [],
        suggestions: [
          { label: en ? "Find units" : "دوّر على وحدات", q: `وحدات: ${cleanText}` },
          { label: en ? "Show clients" : "اعرض الليدز", q: `ليدز: ${cleanText}` }
        ],
        aiUsed: false
      };
    }
    if (routeInfo.clarifyKind === "off_topic") {
      return {
        intent: "clarify",
        modeUsed: safeMode,
        headline: en ? "That's outside what I do. I help with units, clients and numbers — try one of these:" : "دي مش من شغلي للأسف. أنا بساعدك في الوحدات والليدز والأرقام — جرّب واحدة من دول:",
        windowLabel: "",
        understood: { job: "off_topic", market: null, appliedFilters: [], exclusions: [], unsupportedFilters: [] },
        cards: [],
        actions: [],
        links: [],
        aiUsed: false
      };
    }
    if (routeInfo.clarifyKind === "missing_context") {
      return {
        intent: "clarify",
        modeUsed: safeMode,
        headline: en ? "Write the full search or report first — there is no active search to refine." : "اكتب البحث أو التقرير كامل الأول — مفيش بحث شغال نعدّل عليه.",
        windowLabel: en ? "Need full question" : "سياق ناقص",
        understood: { job: "clarify_context", market: null, appliedFilters: [], exclusions: [], unsupportedFilters: [] },
        cards: [],
        actions: [],
        links: [],
        nextContext: null,
        aiUsed: false
      };
    }
    if (routeInfo.clarifyKind === "switch_mode_reports") {
      return {
        intent: "clarify",
        modeUsed: safeMode,
        headline: en ? "This looks like a CRM / team question — switch to Reports or Auto." : "ده سؤال تقارير / ليدز — حوّل لوضع التقارير أو التلقائي.",
        windowLabel: en ? "Mode mismatch" : "تغيير الوضع",
        understood: { job: "clarify_mode", market: "primary", appliedFilters: [], exclusions: [], unsupportedFilters: [] },
        cards: [],
        actions: [
          { kind: "pivot_mode", mode: "reports", label: en ? "Switch to Reports" : "حوّل للتقارير" },
          { kind: "pivot_mode", mode: "auto", label: en ? "Ask in Auto" : "اسأل في التلقائي" }
        ],
        links: [],
        aiUsed: false
      };
    }
    return {
      intent: "clarify",
      modeUsed: safeMode,
      headline: en ? "Which market would you like to search?" : "تحب تدور في أي سوق؟",
      windowLabel: en ? "Choose market" : "اختر السوق",
      understood: { job: "clarify_market", market: null, appliedFilters: [], exclusions: routeInfo.exclusions || [], unsupportedFilters: [] },
      cards: [],
      actions: [
        { kind: "pivot_mode", mode: "resale", label: en ? "Search Resale units" : "دور في الريسيل" },
        { kind: "pivot_mode", mode: "primary", label: en ? "Search Primary developer projects" : "دور في مشاريع المطورين (برايمري)" }
      ],
      links: [],
      aiUsed: false
    };
  }

  if (routeInfo.route === "crm_owner_priorities" && !isManagerOrOwner(actor) && !isTeamLead(actor)) {
    return respond({ key: "day", mine: true });
  }
  if (routeInfo.route === "crm_owner_priorities") {
    const home = await require("../today").home(pool, actor, now);
    // The Home tiles in their order (services/today.js homeTiles); the lead queues among them.
    const queueByTile = { unassigned: "unassigned", waiting: "waiting-over-1h", overdue_calls: "overdue" };
    const tiles = home.tiles ? [...home.tiles.urgent, ...home.tiles.rest] : [];
    const priorities = tiles.filter((t) => t.count > 0 && Object.hasOwn(queueByTile, t.key)).slice(0, 3);
    const queues = await Promise.all(priorities.map((t) => runCrmLeads(pool, actor, queueByTile[t.key], en, now)));
    const active = queues.filter((result) => result.cards[0].total > 0);
    return {
      modeUsed: safeMode, intent: "crm_owner_priorities", aiUsed: false,
      headline: active.length ? (en ? "Lead queues that need attention" : "ليدز محتاجة تدخلك") : (en ? "No urgent lead queues right now" : "مفيش قوائم ليدز عاجلة دلوقتي"),
      windowLabel: en ? "Current queues" : "القوائم الحالية",
      // Each broker chart names its queue: the app draws it inside that queue's row; older builds show it below, by title.
      cards: active.flatMap((result) => result.cards.map((c) => (c.kind === "bar_breakdown" ? { ...c, queue: result.cards[0].queue, title: `${result.headline.split(" · ")[0]} ${en ? "by broker" : "حسب البروكر"}` } : c))),
      actions: [], links: active.flatMap((result) => result.links)
    };
  }
  if (routeInfo.route === "crm_performance_compare" || routeInfo.route === "crm_roster_count" || routeInfo.route === "crm_owner_lead_activity") {
    return { modeUsed: safeMode, ...(await runOwnerPerformance(pool, actor, { ...routeInfo, askedText }, en)) };
  }
  if (routeInfo.route === "crm_leads") {
    const ownOnly = homeContext?.scope === "me";
    const r = await runCrmLeads(pool, actor, routeInfo.queueHint, en, null, ownOnly);
    if (!ownOnly && (routeInfo.groupWaiting || routeInfo.queueHint === "overdue") && (isManagerOrOwner(actor) || isTeamLead(actor))) {
      const grouped = await Leads.queueByBroker(pool, actor, { queue: routeInfo.queueHint }, { now });
      if (grouped.byBroker.length > 1) {
        r.cards.unshift({
          kind: "bar_breakdown",
          title: routeInfo.queueHint === "overdue"
            ? (en ? "Overdue follow-ups by broker" : "المتابعات المتأخرة لكل بروكر")
            : (en ? "First contact overdue by broker" : "ليدز مستنية أول تواصل لكل بروكر"),
          rows: grouped.byBroker.map((item) => ({ key: item.id, label: item.name, count: item.count }))
        });
      }
    }
    return { modeUsed: safeMode, ...withSummaries(r, en) };
  }
  if (routeInfo.route === "crm_opened_no_followup") {
    const r = await runOpenedNoFollowup(pool, actor, en);
    return { modeUsed: safeMode, ...r };
  }
  if (routeInfo.route === "crm_approaching_sla") {
    const r = await runApproachingSla(pool, actor, now, en);
    return { modeUsed: safeMode, ...r };
  }
  if (routeInfo.route === "crm_stuck_brokers") {
    const r = await runStuckBrokers(pool, actor, routeInfo, now, en);
    return { modeUsed: safeMode, ...r };
  }
  if (routeInfo.route === "crm_discipline" || routeInfo.route === "crm_broker" || routeInfo.route === "crm_team") {
    const r = await runDisciplineOrBroker(pool, actor, routeInfo, now, en, cleanText);
    return { modeUsed: safeMode, ...withSummaries(r, en) };
  }
  if (routeInfo.route === "crm_client_matches") {
    return { modeUsed: safeMode, ...(await runClientMatches(pool, actor, routeInfo, cleanText, en)) };
  }
  if (routeInfo.route === "crm_prices") {
    // Budget: stated in the question (local parser, no AI) or carried from the search before.
    const budget = Q.fallbackParse(cleanText)?.filters?.price_max || (previousContext?.market !== "primary" && Number(previousContext?.maxPrice)) || null;
    return { modeUsed: safeMode, ...(await runPrices(pool, actor, routeInfo, en, budget, cleanText)) };
  }
  if (routeInfo.route === "compare") {
    return { modeUsed: safeMode, ...(await runCompare(pool, actor, previousContext, routeInfo, en)) };
  }
  if (routeInfo.route.startsWith("crm_")) {
    const r = await runExecutiveReport(pool, actor, routeInfo, now, en, cleanText);
    return { modeUsed: safeMode, ...withSummaries(r, en) };
  }

  if (routeInfo.route === "inventory_count") {
    // One market per count: Resale unless the question names the other.
    const marketLock = routeInfo.market || "resale";
    const searchCtx = ViewGuard.active() ? { lang } : { pool, AI, broker: actor, agency, lang, voicePaid, allowFranco: !freeAi, actionId };
    const unitText = Router.normalize(cleanText)
      .replace(/^(?:how many|count|total)\s+/i, "")
      .replace(/\b(?:available|do we have|we have|are there|in stock|in inventory)\b/gi, " ")
      .replace(/^(?:كام|كم|عدد)\s+/, "")
      .replace(/(?<=^|\s)(?:متاحه|متاح|عندنا|موجوده|موجود|في المخزون)(?=\s|[؟?!.,]|$)/g, " ")
      .replace(/[؟?!.,]+$/g, "")
      .replace(/\s+/g, " ")
      .trim() || cleanText;
    const found = await Search.search({ pool, AI, agencyId: actor.agency_id, text: unitText, ctx: searchCtx, pageSize: 20, market: marketLock, allowDrop: true, neverCharge: freeAi });
    const rows = Array.isArray(found.rows) ? found.rows : [];
    const total = found.total || 0; // a count is never cut at the 100 units the list can page through
    const ignored = found.ignoredTerms || []; // words no unit matched: the count is without them, and it says so
    const appliedFilters = buildUnitAppliedFilters(found.parsed?.filters, marketLock, en);
    const unapplied = [...(found.parsed?.meta?.unapplied || []), ...ignored];
    const reading = found.parsed?.filters ? String(formatInterpretation(found.parsed, lang) || "").replace(/\*/g, "") : "";
    const f = found.parsed?.filters ? SearchLink.encodeFilters(found.parsed.filters) : null;
    const photos = rows.length
      ? (await pool.query("SELECT DISTINCT ON (listing_id) listing_id, url FROM listing_images WHERE listing_id = ANY($1::uuid[]) AND agency_id = $2 AND (role IS NULL OR role NOT IN ('document', 'unrelated')) ORDER BY listing_id, position", [rows.map((r) => r.id), actor.agency_id])).rows
      : [];
    const photoOf = new Map(photos.map((p) => [p.listing_id, Storage.photoUrl(p.url)]));
    const thumbOf = new Map(photos.map((p) => [p.listing_id, Storage.thumbUrl(p.url)]));
    const items = rows.map((r) => unitDto(r, actor.id, photoOf, thumbOf));
    return {
      intent: "inventory_count",
      modeUsed: safeMode,
      headline: (en ? `${total} matching available unit(s)` : `عندنا ${total} وحدة متاحة مطابقة`) + (ignored.length ? (en ? ` (counted without: ${ignored.join(", ")})` : ` (من غير: ${ignored.join("، ")})`) : ""),
      windowLabel: reading,
      understood: {
        job: "inventory_count",
        market: found.parsed?.filters?.market || marketLock,
        appliedFilters,
        filters: structuredUnitFilters(found.parsed?.filters),
        exclusions: routeInfo.exclusions || [],
        unsupportedFilters: unapplied
      },
      cards: [{
        kind: "metric_row",
        items: [{ label: en ? "Available units" : "وحدات متاحة", value: total, tone: total ? "ok" : "neutral" }]
      }],
      units: { status: items.length ? "results" : "none", total, marketLock, reading, f, items },
      actions: total === 0 && marketLock !== "primary" ? [{ kind: "pivot_mode", mode: "primary", label: en ? "Search Primary projects" : "دور في مشاريع المطورين (برايمري)" }] : [],
      links: [{ label: en ? "Open all units" : "كل الوحدات", screen: "UnitsList", params: {} }],
      aiUsed: found.source === "ai"
    };
  }

  if (routeInfo.route === "primary") {
    const data = await ProjectSearch.fromQuery(pool, actor, { q: cleanText }, { AI, paidByCaller: true, voicePaid }).catch(() => null);
    // 1-3 projects that all have priced unit offers: the code-built answer line says it all, so the AI call is skipped (cost).
    const complete = Boolean(data) && data.total_projects >= 1 && data.total_projects <= 3 && data.projects?.length === data.total_projects
      && data.projects.every((p) => p.offers_total > 0 && p.offers?.length > 0 && p.offers.every((o) => o.price > 0));
    // No Ask call follows a complete list, so it is a search and is charged as one.
    if (complete && !freeAi && !ViewGuard.active()) await require("../aiCharge").chargeSearch(pool, actor, cleanText, { voicePaid });
    const out = complete || noAi ? {} : await Assistant.ask(pool, actor, cleanText, { channel: "web" /* the table allows web, telegram, whatsapp only */, results: data, voicePaid, freeAi }).catch((err) => ({ error: err?.code || "ai" }));
    let local = data ? AnswerLine.line(data, lang) : "";
    // «مشاريع جديدة» names nothing to match on: say how many there are, not that there are none.
    if (data && !data.total_projects && !data.chips?.length) {
      const all = (await ProjectSearch.browse(pool, actor, {})).total_projects;
      if (all) local = en ? `You have ${all} developer project(s). Open Projects, or ask by area or developer.` : `عندنا ${all} مشروع مطورين. افتح المشاريع، أو اسأل بالمنطقة أو المطور.`;
    }
    const answerText = out.answer || local || (en ? "No matching project information found in your catalogue." : "مفيش معلومات مطابقة في كتالوج المشاريع.");
    const aiUsed = Boolean(out.answer && !out.error && out.question_id);
    // The app reads the project list again with the words as typed: part of this same action, so free.
    if ((aiUsed || complete) && !ViewGuard.active()) await require("../aiCharge").recordSearch(pool, actor, String(text).trim(), { free: true });
    return {
      intent: "primary",
      modeUsed: safeMode,
      headline: en ? "Primary & Developer Projects" : "مشاريع المطورين (برايمري)",
      windowLabel: data?.total_projects ? (en ? `${data.total_projects} matching project(s)` : `${data.total_projects} مشروع مطابق`) : "",
      understood: {
        job: "project_info",
        market: "primary",
        appliedFilters: [en ? "Market: Primary projects" : "السوق: مشاريع المطورين"],
        exclusions: routeInfo.exclusions || [],
        unsupportedFilters: []
      },
      cards: [{
        kind: "text_answer",
        answer: answerText,
        dataDates: out.dates ? Assistant.datesLine(out.dates, lang) : null,
        found: Boolean(out.found ?? data?.total_projects),
        source: aiUsed ? "ai" : "local",
        logId: data?.log_id || null
      }],
      projects: data && (data.total_projects > 0 || data.total_incomplete > 0) ? { ...data, answer_line: local } : null,
      actions: [],
      links: [{ label: en ? "Projects" : "المشاريع", screen: "Projects", params: {} }],
      aiUsed
    };
  }

  // Default & `resale` lock: strictly unit search without mixing Primary project Q&A.
  // One market per search. Only a unit code looks in both, since it names one unit.
  const byCode = /\b[a-z]{1,6}-?[a-z]?\d{2,}\b|\b[a-z]{1,6}-[a-z0-9]*\d[a-z0-9]*\b/i.test(cleanText);
  const marketLock = routeInfo.market || (byCode ? null : safeMode === "primary" ? "primary" : "resale");
  const searchCtx = ViewGuard.active() ? { lang } : { pool, AI, broker: actor, agency, lang, voicePaid, allowFranco: !freeAi, actionId };
  let searchText = cleanText;
  let parsedOverride = null;
  if (routeInfo.budgetBump) {
    searchText = routeInfo.budgetBump.baseQuery || cleanText;
    const decoded = routeInfo.budgetBump.f ? SearchLink.decodeFilters(routeInfo.budgetBump.f) : null;
    const baseMax = decoded
      ? (decoded.price_max != null ? Number(decoded.price_max) : Number(routeInfo.budgetBump.baseMaxPrice || 0))
      : Number(routeInfo.budgetBump.baseMaxPrice || 0);
    if (!decoded || !(baseMax > 0)) {
      return {
        intent: "clarify",
        modeUsed: safeMode,
        headline: en
          ? "Your previous search did not set a maximum budget — include the full budget (e.g. \"under 6 million\")."
          : "البحث اللي فات مكانش فيه حد أقصى للميزانية — اكتب الميزانية الجديدة كاملة (مثلاً: \"بحد أقصى 6 مليون\").",
        windowLabel: en ? "Missing budget baseline" : "مفيش ميزانية سابقة",
        cards: [],
        actions: searchText ? [{ kind: "change_search", label: en ? "Edit search" : "تعديل البحث", query: searchText }] : [],
        links: [],
        nextContext: null,
        aiUsed: false
      };
    }
    decoded.price_max = Math.round(baseMax + routeInfo.budgetBump.delta);
    parsedOverride = { intent: "search", transcript: searchText, language: lang, filters: decoded, meta: {} };
  }
  const found = await Search.search({
    pool,
    AI,
    agencyId: actor.agency_id,
    text: searchText,
    ctx: searchCtx,
    neverCharge: freeAi,
    pageSize: 20,
    market: marketLock,
    allowDrop: selection === "unit:drop",
    ...(parsedOverride ? { parsedOverride } : {})
  });
  const rows = Array.isArray(found.rows) ? found.rows : [];
  const photos = rows.length
    ? (await pool.query("SELECT DISTINCT ON (listing_id) listing_id, url FROM listing_images WHERE listing_id = ANY($1::uuid[]) AND agency_id = $2 AND (role IS NULL OR role NOT IN ('document', 'unrelated')) ORDER BY listing_id, position", [rows.map((r) => r.id), actor.agency_id])).rows
    : [];
  const photoOf = new Map(photos.map((p) => [p.listing_id, Storage.photoUrl(p.url)]));
  const thumbOf = new Map(photos.map((p) => [p.listing_id, Storage.thumbUrl(p.url)]));
  const items = rows.map((r) => unitDto(r, actor.id, photoOf, thumbOf));
  const reading = found.parsed?.filters ? String(formatInterpretation(found.parsed, lang) || "").replace(/\*/g, "") : "";
  const f = found.parsed?.filters ? SearchLink.encodeFilters(found.parsed.filters) : null;
  const aiUsed = found.source === "ai";
  const effectiveMarketLock = found.parsed?.filters?.market || marketLock || null;
  const appliedFilters = buildUnitAppliedFilters(found.parsed?.filters, effectiveMarketLock, en);
  const guesses = (found.parsed?.meta?.guesses || []).map((g) => ({ typed: g.typed, as: g.as }));
  const unapplied = found.parsed?.meta?.unapplied || [];
  const ignoredTerms = found.ignoredTerms || [];
  const sort = found.parsed?.filters?.sort || null;
  const total = Math.min(found.total || 0, Search.SNAPSHOT_MAX);
  const effectiveMaxPrice = found.parsed?.filters?.price_max ?? null;
  const searchNextContext = {
    job: "find_units",
    market: effectiveMarketLock,
    maxPrice: effectiveMaxPrice,
    f,
    originalQuery: searchText,
    unitCodes: rows.slice(0, 5).map((r) => r.code).filter(Boolean)
  };
  const understood = {
    job: "find_units",
    market: effectiveMarketLock,
    appliedFilters,
    filters: structuredUnitFilters(found.parsed?.filters),
    exclusions: routeInfo.exclusions || [],
    unsupportedFilters: unapplied
  };

  let counts;
  if (found.status === "results" || found.status === "none") {
    counts = { active: found.total || 0, sold: 0, archived: 0 };
    const others = Search.SEARCH_STATUSES.filter((x) => x !== "active");
    (await Promise.all(others.map((other) => Search.countByStatus(pool, actor.agency_id, found.parsed, other, found.fx)))).forEach((n, i) => (counts[others[i]] = n));
  }

  if (!items.length && found.status !== "ask") {
    return {
      intent: "unit_search",
      modeUsed: safeMode,
      headline: effectiveMarketLock === "resale" ? (en ? "No matching Resale units found" : "مفيش وحدات ريسيل مطابقة دلوقتي") : effectiveMarketLock === "primary" ? (en ? "No matching Primary units found" : "مفيش وحدات برايمري مطابقة دلوقتي") : (en ? "No matching units found" : "مفيش وحدات مطابقة دلوقتي"),
      windowLabel: reading,
      understood,
      units: { status: "none", total: 0, counts, statusCounts: counts, marketLock: effectiveMarketLock, sort, relaxed: Boolean(found.relaxed), reading, f, guesses, unapplied, ignoredTerms, items: [] },
      cards: [],
      suggestPrimary: effectiveMarketLock !== "primary",
      actions: effectiveMarketLock !== "primary" ? [{ kind: "pivot_mode", mode: "primary", label: en ? "Search Primary projects" : "دور في مشاريع المطورين (برايمري)" }] : [],
      links: [{ label: en ? "Unit filters" : "فلاتر الوحدات", screen: "UnitsList", params: {} }],
      nextContext: searchNextContext,
      aiUsed
    };
  }

  return {
    intent: "unit_search",
    modeUsed: safeMode,
    headline: found.status === "ask" ? (en ? "Part of this search wasn't understood" : "فيه جزء من البحث مش مفهوم") : en
      ? `${found.total || items.length} ${effectiveMarketLock === "resale" ? "Resale " : effectiveMarketLock === "primary" ? "Primary " : ""}unit(s) found`
      : `لقينا ${found.total || items.length} وحدة${effectiveMarketLock === "resale" ? " ريسيل" : effectiveMarketLock === "primary" ? " برايمري" : ""}`,
    windowLabel: reading,
    understood,
    units: {
      status: found.status === "ask" ? "ask" : "results",
      total,
      counts,
      statusCounts: counts,
      marketLock: effectiveMarketLock,
      sort,
      relaxed: Boolean(found.relaxed),
      reading,
      f,
      guesses,
      unapplied,
      ignoredTerms,
      ...(found.ask ? { ask: found.ask } : {}),
      items
    },
    cards: [],
    suggestPrimary: safeMode === "resale",
    actions: safeMode === "resale" ? [{ kind: "pivot_mode", mode: "primary", label: en ? "Check Primary projects too?" : "تشوف مشاريع برايمري كمان؟" }] : [],
    nextContext: searchNextContext,
    ...(freeAi && found.status === "ask" && selection !== "unit:drop" ? {
      awaitingSelection: true,
      choices: [{ id: "unit:drop", label: en ? "Search without those terms" : "ابحث من غير الكلمات دي" }]
    } : {}),
    aiUsed
  };
}

module.exports = { queryInner };
