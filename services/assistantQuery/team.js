// services/assistantQuery/team.js — part of services/assistantQuery.js (moved unchanged; use services/assistantQuery.js from outside).
"use strict";

const Router = require("../../domain/assistantRouter");
const Viewings = require("../viewings");
const { cairoDay, cairoMidnight, stageLabel, toCairoLocal } = require("../../domain/leadStages");
const Vis = require("../../lib/visibility");
const Dash = require("../dashboards");
const DealCounted = require("../../lib/dealCounted");
const Leads = require("../leads");
const Charts = require("../../domain/assistantCharts");
const { isManagerOrOwner, isTeamLead, dates } = require("./shared");
const { hasMultiBrokerScope, resolveRange, buildDisambiguateResponse, didYouMean } = require("./common");
const { withNudgeFlags } = require("./leadsList");

const isoRange = (range) => ({ from: range.since.toISOString(), to: range.until.toISOString() });

async function runDisciplineOrBroker(pool, actor, routeInfo, now, en, cleanText = "") {
  // "How many calls did I do": anyone sees their own numbers, nobody else's.
  // A plain broker naming themselves (any spelling) is a self question too.
  const selfNamed = routeInfo.route === "crm_broker" && !!routeInfo.brokerQuery && !isManagerOrOwner(actor) && !isTeamLead(actor) && Router.findMatchingBrokers([actor], routeInfo.brokerQuery).length > 0;
  const self = routeInfo.route === "crm_broker" && (routeInfo.self === true || selfNamed);
  if (!self && !isManagerOrOwner(actor) && !isTeamLead(actor)) {
    return {
      intent: "clarify",
      notForRole: true,
      headline: en ? "Team performance is limited to managers and team leads." : "تقارير أداء الفريق متاحة للمديرين وقادة الفرق بس.",
      windowLabel: en ? "Access scope" : "الصلاحيات",
      cards: [],
      actions: [],
      links: [{ label: en ? "My leads" : "الليدز بتوعي", screen: "LeadsList", params: {} }],
      aiUsed: false
    };
  }
  const { route, brokerQuery, teamQuery, windowInfo } = routeInfo;
  if (!self && !hasMultiBrokerScope(actor)) {
    const q = Router.normalize(brokerQuery || "");
    const selfMatch = route === "crm_broker" && q && Router.normalize(actor.name || "").includes(q);
    if (!selfMatch) {
      return {
        intent: "clarify",
        headline: en ? "Team performance reports require adding teammates to your workspace." : "تقارير أداء الفريق متاحة لما تضيف أعضاء للفريق.",
        windowLabel: en ? "Personal workspace" : "مساحة عمل فردية",
        cards: [],
        actions: [],
        links: [
          { label: en ? "My Stats" : "إحصائياتي", screen: "Dashboard", params: {} },
          { label: en ? "Plan" : "الباقة", screen: "Plan", params: {} }
        ],
        aiUsed: false
      };
    }
  }
  // A broker review with no time word is the all-time profile; with a time word it stays that window.
  const generalBrokerReview = route === "crm_broker" && !windowInfo && !routeInfo.leadsOf;
  const range = resolveRange(
    generalBrokerReview ? { since: new Date(0), until: Router.resolveInterval({ days: 1, now }).to, labelEn: "All time", labelAr: "كل الوقت" } : windowInfo,
    now,
    30
  );
  let targetTeamLeadId = isTeamLead(actor) ? actor.id : null;
  let teamLabel = null;
  if (route === "crm_team" && isTeamLead(actor) && !isManagerOrOwner(actor) && teamQuery) {
    const qTeam = Router.normalize(teamQuery);
    if (!Router.normalize(actor.name || "").includes(qTeam)) {
      return {
        intent: "clarify",
        headline: en ? "Team leads can view their own team's performance only." : "قائد الفريق يقدر يتابع أداء فريقه هو بس.",
        windowLabel: en ? range.labelEn : range.labelAr,
        cards: [],
        actions: [],
        links: [{ label: en ? "Team" : "الفريق", screen: "Team", params: {} }],
        aiUsed: false
      };
    }
  }
  if (route === "crm_team" && isManagerOrOwner(actor) && !isTeamLead(actor) && teamQuery) {
    const qTeam = Router.normalize(teamQuery);
    const { rows: tls } = await pool.query("SELECT id, name FROM brokers WHERE agency_id = $1 AND lower(role) = 'team_lead' AND is_active", [actor.agency_id]);
    const hit = tls.find((t) => Router.normalize(t.name).includes(qTeam)) || Router.findMatchingBrokers(tls, teamQuery)[0];
    if (!hit) {
      return {
        intent: "clarify",
        headline: en ? `Could not find a team lead matching "${teamQuery}".` : `ملقيناش قائد فريق بالاسم "${teamQuery}".`,
        windowLabel: en ? range.labelEn : range.labelAr,
        cards: [],
        actions: [],
        links: [{ label: en ? "Team" : "الفريق", screen: "Team", params: {} }],
        aiUsed: false
      };
    }
    targetTeamLeadId = hit.id;
    teamLabel = hit.name;
  }

  let scopedBrokerIds = null;
  if (targetTeamLeadId) {
    const { rows: mem } = await pool.query(
      "SELECT id FROM brokers WHERE agency_id = $1 AND (id = $2 OR team_lead_id = $2)",
      [actor.agency_id, targetTeamLeadId]
    );
    scopedBrokerIds = new Set(mem.map((r) => r.id));
  }

  // When a specific calendar window is asked (today / yesterday / this week / this month), compute exact Cairo range.
  const allRows = await Dash.brokerActivity(pool, actor.agency_id, { since: range.since, until: range.until });
  const board = allRows.filter((b) => (routeInfo.rankDeals || b.active !== false) && (!scopedBrokerIds || scopedBrokerIds.has(b.id)));
  const Discipline = require("../../domain/discipline");
  const summary = Discipline.summarizeBoard(board);
  // Owner/manager, whole agency: the teams side by side, then the brokers, each tagged with their team.
  let teamsCard = null;
  let teamGroups = [];
  let withTeam = (rows) => rows;
  if (isManagerOrOwner(actor) && !targetTeamLeadId && (route === "crm_team" || route === "crm_discipline")) {
    const { rows: people } = await pool.query("SELECT id, name, role, team_lead_id FROM brokers WHERE agency_id = $1 AND is_active", [actor.agency_id]);
    const leadOf = new Map(people.map((p) => [p.id, p.team_lead_id]));
    const teams = people.filter((p) => String(p.role).toLowerCase() === "team_lead");
    teamGroups = teams.map((lead) => ({ lead, members: board.filter((b) => b.id === lead.id || leadOf.get(b.id) === lead.id) }));
    const bars = teamGroups.map(({ lead, members }) => {
      const updates = members.reduce((n, b) => n + Number(b.updates || 0), 0);
      const lagging = members.filter((b) => b.discipline === "lagging" || b.discipline === "silent").length;
      return { key: String(lead.id), label: lead.name, count: updates, value: 0, valueLabel: `${updates} ${en ? "updates" : "تحديث"} · ${lagging} ${en ? "lagging" : "متأخر"}` };
    });
    if (bars.length) teamsCard = { kind: "bar_breakdown", title: en ? "Teams by app updates" : "الفرق بالتحديث", rows: bars, link: { screen: "Team", params: {} } };
    const leadName = new Map(teams.map((t) => [t.id, t.name]));
    withTeam = (rows) => rows.map((b) => {
      const name = leadName.get(leadOf.get(b.id));
      const teamLabel = leadName.has(b.id) ? (en ? "Team lead" : "قائد فريق") : name && (en ? `${name}'s team` : `فريق ${name}`);
      return teamLabel ? { ...b, teamLabel } : b;
    });
  }

  if (route === "crm_team") {
    let weekly = null;
    let signedDeals = null;
    if (routeInfo.rankDeals) {
      const firstWeek = cairoDay(Dash.weekStart(range.since));
      const lastWeek = cairoDay(Dash.weekStart(new Date(range.until.getTime() - 1)));
      const weeks = new Map();
      for (let week = firstWeek; week <= lastWeek; week = Router.addCairoDaysYmd(week, 7)) weeks.set(week, 0);
      const { rows } = await pool.query(
        `SELECT closing_broker_id, ${Dash.weekBucket(DealCounted.countedAt("d"))} AS week,
                count(*)::int AS deals, coalesce(sum(price), 0) AS value, coalesce(sum(commission_total), 0) AS commission
           FROM deals d LEFT JOIN leads l ON l.id = d.lead_id AND l.agency_id = d.agency_id
          WHERE d.agency_id = $1 AND ${Vis.leads("l")} AND ${DealCounted.countedIn("d", "$2", "$3")}
            AND ($4::uuid[] IS NULL OR closing_broker_id = ANY($4::uuid[]))
          GROUP BY 1, 2`,
        [actor.agency_id, range.since.toISOString(), range.until.toISOString(), scopedBrokerIds ? [...scopedBrokerIds] : null]
      );
      signedDeals = { count: 0, commission: 0 };
      const totals = new Map();
      for (const row of rows) {
        const total = totals.get(row.closing_broker_id) || { deals: 0, value: 0 };
        total.deals += row.deals;
        total.value += Number(row.value);
        totals.set(row.closing_broker_id, total);
        signedDeals.count += row.deals;
        signedDeals.commission += Number(row.commission);
        weeks.set(row.week, (weeks.get(row.week) || 0) + row.deals);
      }
      for (const broker of board) Object.assign(broker, totals.get(broker.id) || { deals: 0, value: 0 });
      weekly = Charts.trendCard({
        title: en ? "Closed deals by week" : "الصفقات المقفولة كل أسبوع",
        points: [...weeks].map(([label, value]) => ({ label, value })),
        en,
        link: { screen: "Dashboard", params: dates(range) }
      });
      if (weekly) {
        weekly.directionLabel = "";
        weekly.changePct = null;
        weekly.summary = `${weekly.title} · ${[...weeks.values()].join(" · ")}`;
      }
    }
    const agg = board.reduce(
      (s, b) => ({
        calls: s.calls + Number(b.calls || 0),
        viewings: s.viewings + Number(b.viewings || 0),
        updates: s.updates + Number(b.updates || 0),
        deals: s.deals + Number(b.deals || 0),
        leads: s.leads + Number(b.leads || 0)
      }),
      { calls: 0, viewings: 0, updates: 0, deals: 0, leads: 0 }
    );
    const ranked = board.filter((b) => b.active !== false || b.deals > 0).sort((a, b) => b.deals - a.deals || b.value - a.value);
    const leader = routeInfo.rankDeals && ranked[0];
    const dealCount = signedDeals?.count ?? agg.deals;
    const titlePrefix = teamLabel ? (en ? `${teamLabel}'s team` : `فريق ${teamLabel}`) : (en ? "Your team" : "فريقك");
    // "قارن الفرق": only the teams side by side, not one team's numbers.
    if (routeInfo.compareTeams && teamsCard) {
      // Same source as the recorded commission above: the deal's own total, by closing broker.
      const { rows: closed } = await pool.query(
        `SELECT closing_broker_id, count(*)::int AS deals, coalesce(sum(commission_total), 0) AS commission
           FROM deals d LEFT JOIN leads l ON l.id = d.lead_id AND l.agency_id = d.agency_id
          WHERE d.agency_id = $1 AND ${Vis.leads("l")} AND ${DealCounted.countedIn("d", "$2", "$3")}
          GROUP BY 1`,
        [actor.agency_id, range.since.toISOString(), range.until.toISOString()]
      );
      const byCloser = new Map(closed.map((r) => [r.closing_broker_id, r]));
      // Deal numbers open the deals behind them; the rest open the team.
      const dealsLink = { screen: "Deals", params: { ...dates(range), closedOnly: true } };
      const teamCard = (title, valueOf, unit = "", link = { screen: "Team", params: {} }) => ({
        kind: "bar_breakdown",
        title,
        rows: teamGroups
          .map(({ lead, members }) => {
            const count = members.reduce((n, b) => n + Number(valueOf(b) || 0), 0);
            return { key: String(lead.id), label: lead.name, count, valueLabel: `${count.toLocaleString("en-US")}${unit}` };
          })
          .sort((a, b) => b.count - a.count),
        link
      });
      const cards = [
        teamCard(en ? "Deals" : "الصفقات", (b) => byCloser.get(b.id)?.deals, "", dealsLink),
        teamCard(en ? "Recorded commission" : "العمولة المسجلة", (b) => byCloser.get(b.id)?.commission, en ? " EGP" : " ج.م", dealsLink),
        teamCard(en ? "Showings done" : "معاينات اتعملت", (b) => b.viewings),
        teamCard(en ? "Calls" : "المكالمات", (b) => b.calls),
        teamsCard
      ];
      return { intent: "crm_team", headline: en ? "Teams compared" : "مقارنة الفرق", windowLabel: en ? range.labelEn : range.labelAr, cards, actions: [], links: [{ label: en ? "Team" : "الفريق", screen: "Team", params: {} }], aiUsed: false };
    }
    return {
      intent: "crm_team",
      headline: leader?.deals > 0
        ? (en ? `${leader.name} leads with ${leader.deals} closed deals · ${dealCount} total` : `${leader.name} في المقدمة بـ ${leader.deals} صفقة · ${dealCount} إجمالي الصفقات`)
        : routeInfo.rankDeals
          ? (dealCount ? (en ? "No closing broker recorded for these deals" : "الصفقات دي من غير بروكر إغلاق مسجل") : (en ? "No closed deals in this period" : "مفيش صفقات مقفولة في الفترة دي"))
          : `${titlePrefix} · ${agg.calls} ${en ? "calls" : "مكالمة"} · ${agg.viewings} ${en ? "showings done" : "معاينة اتعملت"} · ${dealCount} ${en ? "deals" : "صفقة"}`,
      windowLabel: en ? range.labelEn : range.labelAr,
      cards: [
        {
          kind: "metric_row",
          items: [
            { label: en ? "Calls" : "مكالمات", value: agg.calls, evidence: { kind: "calls_made", ids: board.map((b) => b.id), ...isoRange(range) }, tone: "neutral" },
            { label: en ? "Showings done" : "معاينات اتعملت", value: agg.viewings, evidence: { kind: "showings_done", ids: board.map((b) => b.id), ...isoRange(range) }, tone: "neutral" },
            { label: en ? "App updates" : "تحديثات", value: agg.updates, tone: "ok" },
            { label: en ? "Deals" : "صفقات", value: dealCount, tone: dealCount ? "ok" : "neutral" },
            ...(signedDeals ? [{ label: en ? "Recorded commission" : "العمولة المسجلة", value: signedDeals.commission, unit: "EGP" }] : [])
          ]
        },
        ...(board.some((b) => Number(b.deals) > 0)
          ? [{
              kind: "bar_breakdown",
              title: en ? "Deals by broker" : "الصفقات لكل بروكر",
              rows: ranked.slice(0, scopedBrokerIds ? ranked.length : 6).map((b) => ({
                key: String(b.id),
                label: b.name,
                count: Number(b.deals || 0),
                value: Number(b.value || 0),
                valueLabel: `${Number(b.deals || 0)} · ${Number(b.value || 0).toLocaleString("en-US")} ${en ? "EGP" : "ج.م"}`,
                ...(b.avatarUrl ? { avatarUrl: b.avatarUrl } : {})
              })),
              link: { screen: "Team", params: {} }
            }]
          : []),
        ...(weekly ? [weekly] : []),
        ...(routeInfo.rankDeals ? [] : [
          ...(teamsCard ? [teamsCard] : []),
          { kind: "broker_discipline", summary, rows: withTeam(await withNudgeFlags(pool, actor, board.slice(0, 8))) }
        ])
      ],
      actions: [],
      links: [{ label: en ? "Team" : "الفريق", screen: "Team", params: {} }],
      aiUsed: false
    };
  }

  if (route === "crm_broker") {
    const matches = self ? board.filter((b) => b.id === actor.id) : Router.pickBrokers(board, brokerQuery, routeInfo.selectedBroker);
    if (matches.length > 1) {
      return buildDisambiguateResponse({ queryText: cleanText || brokerQuery, rawBroker: brokerQuery, matches, en, sameAction: routeInfo.sameAction });
    }
    const match = matches[0] || null;
    if (!match) {
      return didYouMean({ people: board, raw: brokerQuery, queryText: cleanText || brokerQuery, en, sameAction: routeInfo.sameAction }) || {
        intent: "clarify",
        headline: en ? `Could not find a team member matching "${brokerQuery}".` : `ملقيناش حد في الفريق بالاسم "${brokerQuery}".`,
        windowLabel: en ? range.labelEn : range.labelAr,
        cards: [],
        actions: [],
        links: [{ label: en ? "Team" : "الفريق", screen: "Team", params: {} }],
        aiUsed: false
      };
    }
    if (routeInfo.leadsOf) {
      const { total } = await Leads.listLeads(pool, actor, { countOnly: true, brokerId: match.id }, { now });
      const title = en ? `${match.name}'s leads` : `ليدز ${match.name}`;
      return {
        intent: "crm_broker", headline: `${title} · ${total}`, windowLabel: en ? "All time" : "الكل", cards: [], actions: [],
        links: [{ label: `${title} · ${total}`, screen: "LeadsList", params: { broker: match.id } }], aiUsed: false
      };
    }
    const asked = Router.normalize(cleanText || "");
    const counted = !/\bhow many\b|(?:^|\s)كام\s/.test(asked) ? null
      : /\bcalls?\b|مكالم/.test(asked) ? { n: Number(match.calls || 0), en: "calls", ar: Number(match.calls) >= 3 && Number(match.calls) <= 10 ? "مكالمات" : "مكالمة" }
      : /\b(?:viewings?|showings?)\b|معاين/.test(asked) ? { n: Number(match.viewings || 0), en: "showings done", ar: Number(match.viewings) >= 3 && Number(match.viewings) <= 10 ? "معاينات" : "معاينة" }
      : null;
    return {
      intent: "crm_broker",
      headline: counted
        ? `${match.name} · ${counted.n} ${en ? counted.en : counted.ar} · ${en ? range.labelEn : range.labelAr}`
        : en ? `${match.name} · ${range.labelEn}` : `تقييم ${match.name} · ${range.labelAr}`,
      windowLabel: en ? range.labelEn : range.labelAr,
      cards: [
        { kind: "broker_scorecard", broker: match },
        {
          kind: "metric_row",
          items: [
            { label: en ? "Calls" : "مكالمات", value: Number(match.calls || 0), evidence: { kind: "calls_made", ids: [match.id], ...isoRange(range) }, tone: "neutral" },
            { label: en ? "Showings done" : "معاينات اتعملت", value: Number(match.viewings || 0), evidence: { kind: "showings_done", ids: [match.id], ...isoRange(range) }, tone: "neutral" },
            { label: en ? "Updates" : "تحديثات", value: Number(match.updates || 0), tone: "ok" },
            { label: en ? "Deals" : "صفقات", value: Number(match.deals || 0), tone: match.deals ? "ok" : "neutral" },
            { label: en ? "Deal value" : "قيمة الصفقات", value: Number(match.value || 0), unit: "EGP", tone: "neutral" }
          ]
        }
      ],
      actions: [],
      links: [
        { label: en ? "Open team" : "الفريق", screen: "Team", params: {} },
        // The dashboard stops at 5 years, so an all-time review can't open it with the same numbers.
        ...(generalBrokerReview && isManagerOrOwner(actor) ? [] : [{ label: en ? "Dashboard" : "لوحة الأداء", screen: isManagerOrOwner(actor) ? "Dashboard" : "LeadsList", params: isManagerOrOwner(actor) ? dates(range) : {} }])
      ],
      nextContext: { job: "broker_activity", window: windowInfo || null },
      aiUsed: false
    };
  }

  const order = { silent: 0, lagging: 1, consistent: 2 };
  const sorted = [...board].sort((a, b) => (order[a.discipline] ?? 2) - (order[b.discipline] ?? 2) || Number(b.staleOpen || 0) - Number(a.staleOpen || 0));
  return {
    intent: "crm_discipline",
    headline: summary.silent
      ? (en ? `${summary.silent} silent broker(s) · ${summary.lagging} lagging` : `${summary.silent} بروكر بدون تحديثات · ${summary.lagging} متأخر`)
      : (en ? `App updates: ${summary.consistent} consistent · ${summary.lagging} lagging` : `التزام التحديث: ${summary.consistent} منتظم · ${summary.lagging} متأخر`),
    windowLabel: en ? `${range.labelEn} · 48h silence check` : `${range.labelAr} · فحص 48 ساعة`,
    cards: [
      ...(teamsCard ? [teamsCard] : []),
      { kind: "broker_discipline", summary, rows: withTeam(await withNudgeFlags(pool, actor, sorted.slice(0, 8))) }
    ],
    actions: [],
    links: isManagerOrOwner(actor) ? [{ label: en ? "Open Dashboard" : "افتح لوحة الأداء", screen: "Dashboard", params: dates(range) }] : [],
    aiUsed: false
  };
}

// Viewings scheduled in a window, each lead once, role-scoped (crm_viewings lists these):
// booked = an open row in viewings (the calendar), confirmed = a booked one the client confirmed,
// planned = an open viewing follow-up with no open booking at all.
// The brief's "booked" count: distinct leads with a viewing that was due in the window, still open or done since,
// so a past period keeps what was booked then. A calendar booking counts unless a newer one replaced it ('cancelled');
// a follow-up-only viewing counts while open, or once completed via its follow_up_done event (data.at = the due time).
async function bookedViewingsCount(pool, actor, range) {
  const params = [actor.agency_id, range.since.toISOString(), range.until.toISOString()];
  const scopeSql = Viewings.viewingScope(actor, params);
  const { rows } = await pool.query(
    `SELECT count(*)::int AS n FROM leads l
      WHERE ${Vis.leads("l")} AND l.agency_id = $1
        AND (EXISTS (SELECT 1 FROM viewings v WHERE v.agency_id = l.agency_id AND v.lead_id = l.id AND v.status <> 'cancelled'
                      AND v.starts_at >= $2 AND v.starts_at < $3)
             OR EXISTS (SELECT 1 FROM lead_events e WHERE e.agency_id = l.agency_id AND e.lead_id = l.id AND e.kind = 'follow_up_done'
                         AND e.undone_at IS NULL AND e.data->>'kind' = 'viewing'
                         AND (e.data->>'at')::timestamptz >= $2 AND (e.data->>'at')::timestamptz < $3))${scopeSql}`,
    params
  );
  return rows[0].n;
}

/** How far ahead a lease question looks, from its own words; 90 days when it says nothing. */
function leaseDays(text, now) {
  const [y, m, d] = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(now).split("-").map(Number);
  const toEndOfMonth = (ahead) => Math.round((Date.UTC(y, m + ahead, 0) - Date.UTC(y, m - 1, d)) / 86400000);
  const n = /(\d{1,3})\s*(يوم|ايام|days?|اسابيع|اسبوع|weeks?|شهور|اشهر|شهر|months?)/.exec(text);
  if (n) return Math.min(730, Math.max(1, Number(n[1]) * (/^(?:يوم|ايام|day)/.test(n[2]) ? 1 : /^(?:اسابيع|اسبوع|week)/.test(n[2]) ? 7 : 30)));
  if (/اسبوعين/.test(text)) return 14;
  if (/شهرين/.test(text)) return 60;
  if (/شهر الجاي|next month/.test(text)) return toEndOfMonth(1);
  if (/الشهر ده|this month/.test(text)) return toEndOfMonth(0);
  if (/اسبوع|week/.test(text)) return 7;
  return 90;
}

module.exports = { runDisciplineOrBroker, bookedViewingsCount, leaseDays };
