// services/helperAnswers.js — Answers for domain/helperQuestions.js. Every number is Leads.listLeads' own count for the
// filter the link opens, so the app's list always shows exactly what was said.
"use strict";

const Leads = require("./leads");
const Authz = require("../lib/authz");
const Stages = require("../domain/leadStages");
const Router = require("../domain/assistantRouter");
const { callEventSql } = require("../lib/callEvents");

const TITLES = {
  calls_today: ["Today’s calls", "مكالمات النهارده"], calls_late: ["Overdue calls", "مكالمات متأخرة"],
  followups_today: ["Today’s follow-ups", "متابعات النهارده"], followups_late: ["Overdue follow-ups", "متابعات متأخرة"],
  viewings_today: ["Today’s showings", "معاينات النهارده"], viewings_late: ["Overdue showings", "معاينات متأخرة"],
  fresh: ["New leads", "ليدز جديدة"]
};
const TABS = {
  calls_today: "calls_today", calls_late: "overdue_calls", followups_today: "due_today", followups_late: "overdue",
  viewings_today: "viewings_today", viewings_late: "overdue_viewings", fresh: "new"
};
const DAY_PARTS = ["calls_today", "calls_late", "followups_today", "viewings_today", "viewings_late"];
// New-leads windows are the router's own (Saturday-to-today for "this week", like Home); "custom" is the asker's words (last 3 days).
const WINDOW_WORDS = { today: "today", yesterday: "yesterday", week: "this week", previous_week: "last week", month: "this month" };

const filterOf = (tab) => ({ stage: Stages.STAGES.includes(tab) ? tab : null, dueToday: tab === "due_today", overdue: tab === "overdue", ...Leads.HOME_CALL_TABS[tab] });

const STAGE_AND_HEALTH_TABS = {
  ...Object.fromEntries(Stages.STAGES.map((stage) => [stage, { stage }])),
  overdue: { overdue: true },
  no_next_step: { noNextStep: true },
  no_answer: { noAnswer: true }
};

/** Counts every stage plus open-pipeline bottlenecks in one query. */
function countPipeline(pool, actor, { own = false, created = null, now = new Date() } = {}) {
  return Leads.countTabs(pool, actor, { ...(own ? { brokerId: actor.id } : {}), ...(created ? { created } : {}) }, STAGE_AND_HEALTH_TABS, { now });
}

function closedSummary(counts, en) {
  const closedTotal = (counts.won || 0) + (counts.lost || 0) + (counts.junk || 0);
  if (!closedTotal) return "";
  const junk = counts.junk ? (en ? ` · Junk ${counts.junk}` : ` · سبام ${counts.junk}`) : "";
  return en ? `Closed: Won ${counts.won} · Lost ${counts.lost}${junk}` : `المقفول: اتقفلت ${counts.won} · ما تمّتش ${counts.lost}${junk}`;
}

function bottleneckLinks(counts, { en, who = {} } = {}) {
  const specs = [
    ["overdue", en ? "Overdue follow-ups" : "متابعات متأخرة"],
    ["no_next_step", en ? "Without next step" : "من غير خطوة جاية"],
    ["no_answer", en ? "No answer" : "ما بيردش"]
  ];
  return specs
    .filter(([tab]) => counts[tab] > 0)
    .map(([tab, title]) => ({ label: `${title} · ${counts[tab]}`, screen: "LeadsList", params: { tab, ...who, label: title } }));
}

function allStagesSuggestion({ en, own = false } = {}) {
  return [{ label: en ? "All stages (incl. closed)" : "كل المراحل (شامل المقفول)", q: own ? (en ? "my leads status" : "حالة الليدز عندي") : (en ? "leads status" : "حالة الليدز ايه") }];
}

/** One bar per broker who holds some of the counted leads; nothing when only one does. */
async function byBroker(pool, actor, filter, { tab, title, en, now }) {
  const to = tab ? { tab } : { queue: filter.queue };
  const split = await Leads.queueByBroker(pool, actor, filter, { now });
  // Leads nobody holds get their own bar, so the bars add up to the number said above them.
  const free = split.total - split.byBroker.reduce((n, b) => n + b.count, 0);
  const rows = free ? [...split.byBroker, { id: "none", name: en ? "Unassigned" : "من غير بروكر", count: free }] : split.byBroker;
  if (rows.length < 2) return [];
  return [{
    kind: "bar_breakdown", title: en ? "By broker" : "حسب البروكر",
    // shortcut: every holder is listed, cap it when agencies pass ~30 brokers.
    rows: rows.map((b) => ({ key: String(b.id), label: b.name, count: b.count, link: { screen: "LeadsList", params: { ...to, broker: String(b.id), label: `${title} · ${b.name}` } } }))
  }];
}

async function answer(pool, actor, asked, { en, stageLabel, now = new Date() }) {
  const i = en ? 0 : 1;
  // "My day" is the viewer's own; other questions cover what the viewer can see unless they say "mine".
  const own = asked.key === "day" || asked.mine;
  const who = own ? { broker: actor.id } : {};
  const count = (f) => Leads.listLeads(pool, actor, { ...(own ? { brokerId: actor.id } : {}), ...f, countOnly: true }, { now }).then((r) => r.total);
  // A named person's count says whose it is, not the asker's scope.
  const whose = asked.personName ? asked.personName : own || !Authz.isManager(actor) && !Authz.isTeamLead(actor)
    ? (en ? "yours" : "بتوعك")
    : Authz.isTeamLead(actor) ? (en ? "you and your team" : "انت وفريقك") : (en ? "whole company" : "الشركة كلها");
  const link = (title, total, params) => ({ label: `${title} · ${total}`, screen: "LeadsList", params: { ...params, ...who, label: title } });
  const reply = (headline, links, cards = []) => ({ intent: "crm_leads", headline, windowLabel: whose, cards, actions: [], links, aiUsed: false });
  // Several numbers draw as one chart card, each line opening its own list.
  const chart = (headline, layout, links) => reply(headline, [], [{
    kind: "bar_breakdown", layout, title: headline,
    rows: links.map(({ label, screen, params }) => ({ key: params.tab, label: params.label, count: Number(label.split(" · ").pop()), link: { screen, params } }))
  }]);
  const part = async (key) => {
    const total = await count(filterOf(TABS[key]));
    return { total, link: link(TITLES[key][i], total, { tab: TABS[key] }) };
  };

  if (asked.key === "funnel" || asked.key === "overall") {
    const overall = asked.key === "overall";
    const stages = overall ? Stages.STAGES : Stages.STAGES.filter((s) => !Stages.isClosed(s));
    const counts = await countPipeline(pool, actor, { own, now });
    const total = stages.reduce((sum, s) => sum + counts[s], 0);
    const links = stages.map((s) => link(stageLabel(s), counts[s], { tab: s }));
    const baseTitle = overall ? (en ? "All leads by stage" : "كل الليدز حسب المرحلة") : (en ? "Open leads by stage" : "الليدز المفتوحة حسب المرحلة");
    const out = chart(`${baseTitle} · ${total}`, "stages", links);
    if (overall) return out;
    const closed = closedSummary(counts, en);
    return {
      ...out,
      windowLabel: closed ? `${whose} · ${closed}` : whose,
      links: bottleneckLinks(counts, { en, who }),
      suggestions: allStagesSuggestion({ en, own })
    };
  }
  if (asked.key === "stage") {
    const total = await count({ stage: asked.stage });
    const title = stageLabel(asked.stage);
    const cards = own ? [] : await byBroker(pool, actor, { stage: asked.stage }, { tab: asked.stage, title, en, now });
    return reply(`${title}: ${total}`, [link(title, total, { tab: asked.stage })], cards);
  }
  if (asked.key === "entered") {
    const title = en ? `Entered ${stageLabel(asked.stage)} today` : `دخلوا ${stageLabel(asked.stage)} النهارده`;
    const total = await count(Leads.HOME_CALL_TABS[`entered_${asked.stage}`]);
    return reply(`${title}: ${total}`, [link(title, total, { tab: `entered_${asked.stage}` })]);
  }
  if (asked.key === "calls_made") {
    // "Mine" counts the calls I made (performer), not the leads I hold; "clients" counts distinct leads, "calls" events.
    const clientsAsked = asked.metric === "clients";
    const what = en ? (clientsAsked ? "Clients called today" : "Calls made today") : (clientsAsked ? "عملا اتكلموا النهارده" : "مكالمات اتعملت النهارده");
    const title = asked.personName ? `${what} · ${asked.personName}` : what;
    // "Mine" and a named person both filter by the performer (who made the call), not the assignee.
    const performer = asked.brokerId || (own ? actor.id : null);
    const { ids } = await Leads.listLeads(pool, actor, { idsOnly: true }, { now });
    const { rows: [{ calls, clients }] } = await pool.query(
      `SELECT count(*)::int AS calls, count(DISTINCT e.lead_id)::int AS clients FROM lead_events e
        WHERE e.agency_id = $1 AND ${callEventSql("e")} AND e.lead_id = ANY($2::uuid[])
          AND e.created_at >= $3 AND e.created_at < $4 ${performer ? "AND e.broker_id = $5" : ""}`,
      [actor.agency_id, ids, Stages.cairoDayAt(now, 0, 0).toISOString(), Stages.cairoDayAt(now, 1, 0).toISOString(), ...(performer ? [performer] : [])]
    );
    const total = clientsAsked ? clients : calls;
    const unit = clientsAsked ? (en ? "clients" : "عميل") : (en ? "calls" : "مكالمة");
    // The list holds exactly the leads counted: the same tab, with the performer filter for "mine" (not the assignee).
    const list = { label: `${title} · ${clients}`, screen: "LeadsList", params: { tab: "calls_made_today", ...(performer ? { performer } : {}), label: title } };
    return reply(`${title} · ${total} ${unit}`, [list]);
  }
  if (asked.key === "day") {
    const parts = await Promise.all(DAY_PARTS.map(part));
    const links = parts.filter((p) => p.total).map((p) => p.link);
    return links.length
      ? chart(en ? "Your day" : "المطلوب منك", "rows", links)
      : reply(en ? "Nothing waiting for you today" : "مفيش حاجة مستنياك النهارده", []);
  }
  if (asked.key === "new_leads" && asked.window) {
    const w = Router.extractTimeWindow(asked.window === "custom" ? asked.when : WINDOW_WORDS[asked.window], now) || Router.extractTimeWindow("today", now);
    const since = new Date(w.from);
    const until = new Date(w.to);
    const total = await count({ created: { since, until } });
    const title = `${en ? "Leads added" : "ليدز اتضافت"} ${en ? w.labelEn.toLowerCase() : w.labelAr}`;
    const period = { days: "custom", from: since.toISOString(), to: until.toISOString() };
    const rows = (await Promise.all(Stages.STAGES.map(async (s) => ({ s, n: await count({ stage: s, created: { since, until } }) })))).filter((r) => r.n);
    const cards = rows.length ? [{
      kind: "bar_breakdown", layout: "stages", title,
      rows: rows.map((r) => ({ key: r.s, label: stageLabel(r.s), count: r.n, link: { screen: "LeadsList", params: { tab: r.s, period, ...who, label: title } } }))
    }] : [];
    return { ...reply(`${title}: ${total}`, [link(title, total, { period })], cards), nextContext: { job: "helper_arrivals", mine: own, expiresAt: new Date(now.getTime() + 30 * 60 * 1000).toISOString() } };
  }
  const key = asked.key === "new_leads" ? "fresh" : asked.key;
  const one = await part(key);
  const cards = own ? [] : await byBroker(pool, actor, filterOf(TABS[key]), { tab: TABS[key], title: TITLES[key][i], en, now });
  return reply(`${TITLES[key][i]}: ${one.total}`, [one.link], cards);
}

module.exports = { answer, byBroker, countPipeline, closedSummary, bottleneckLinks, allStagesSuggestion };
