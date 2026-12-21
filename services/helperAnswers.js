// services/helperAnswers.js — Answers for domain/helperQuestions.js. Every number is Leads.listLeads' own count for the
// filter the link opens, so the app's list always shows exactly what was said.
"use strict";

const Leads = require("./leads");
const Vis = require("../lib/visibility");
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
// No "follow-ups today" line: those calls are already in "calls today" (still to come) or "overdue calls" (time passed).
const DAY_PARTS = ["calls_today", "calls_late", "viewings_today", "viewings_late"];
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

/** Today's calls: how many and how they went (against yesterday by this hour), then one row per client. */
function callCards(made, t, was, { en, now, performer, actor }) {
  const locale = en ? "en-GB" : "ar-EG-u-nu-latn";
  const at = (d, opts) => new Date(d).toLocaleString(locale, { timeZone: "Africa/Cairo", ...opts });
  const RESULT = { answered: en ? "answered" : "رد", no_answer: en ? "no answer" : "مردش" };
  const byLead = new Map();
  for (const r of made) byLead.set(r.lead_id, [...(byLead.get(r.lead_id) || []), r]);
  // shortcut: the first 30 clients, newest call first; the list button under it holds them all.
  const items = [...byLead.values()].slice(0, 30).map((calls) => {
    const [last] = calls; // newest first
    const next = last.follow_up_status === "open" && last.next_follow_up_at && new Date(last.next_follow_up_at) > now
      ? `${en ? "Next step" : "الخطوة الجاية"}: ${at(last.next_follow_up_at, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}`
      : en ? "No next step" : "من غير خطوة جاية";
    return {
      ref: `L-${String(last.ref).padStart(4, "0")}`, name: last.name || null, stage: last.stage, version: Number(last.version || 1),
      when: [at(last.created_at, { hour: "numeric", minute: "2-digit" }), RESULT[last.outcome], calls.length > 1 ? `×${calls.length}` : null].filter(Boolean).join(" · "),
      note: next,
      // Who called; no id on the asker's own list, so the app does not repeat their name on every row.
      assignee: performer === actor.id ? actor.name || null : last.broker || null,
      assigneeId: performer === actor.id ? null : last.broker_id,
      createdAt: null
    };
  });
  const item = (label, value, previous, tone = "neutral", deltaGood) => ({ label, value, tone, delta: value - previous, ...(deltaGood === false ? { deltaGood: false } : {}) });
  return [
    {
      kind: "metric_row",
      comparisonLabel: en ? "Against yesterday, up to this hour" : "مقارنة بامبارح لحد نفس الساعة",
      items: [
        item(en ? "Calls" : "مكالمات", t.calls, was.calls),
        item(en ? "Clients" : "عملاء", t.clients, was.clients),
        item(en ? "Answered" : "ردوا", t.answered, was.answered, "ok"),
        item(en ? "No answer" : "ما ردوش", t.noAnswer, was.noAnswer, t.noAnswer ? "warn" : "neutral", false)
      ]
    },
    { kind: "stuck_leads", title: en ? "Calls" : "المكالمات", queue: null, total: byLead.size, recommendedBrokers: [], canAssign: false, canNudge: false, items }
  ];
}

/** The calendar's overdue-showings list: the same rows the tab counts, with showing dates. */
function lateCalendar(actor, label, { own = false, broker = null } = {}) {
  const scope = own ? "me" : Authz.isManager(actor) ? "agency" : Authz.isTeamLead(actor) ? "team" : "me";
  return { screen: "Calendar", params: { homeQueue: "overdue", scope, label, ...(broker ? { broker } : {}) } };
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
    // Late showings: `calendar` sends newer apps to the dated list. Released apps drop its broker there, so they keep this lead list.
    rows: rows.map((b) => ({ key: String(b.id), label: b.name, count: b.count, link: { screen: "LeadsList", params: { ...to, broker: String(b.id), label: `${title} · ${b.name}`,
      ...(tab === "overdue_viewings" && b.id !== "none" ? { calendar: lateCalendar(actor, `${title} · ${b.name}`, { broker: String(b.id) }).params } : {}) } } }))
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
    if (total) cards.push(await stageLeads(pool, actor, asked.stage, total, { en, own, now }));
    return reply(`${title}: ${total}`, [{ ...link(title, total, { tab: asked.stage }), label: `${en ? "View all" : "عرض الكل"} · ${total}` }], cards);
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
    const day = Stages.cairoDayAt(now, 0, 0);
    const madeBetween = (from, to) => pool.query(
      `SELECT e.lead_id, e.broker_id, b.name AS broker, e.created_at, e.data->>'outcome' AS outcome,
              l.ref, l.name, l.stage, l.version, l.next_follow_up_at, l.follow_up_status
         FROM lead_events e JOIN leads l ON l.id = e.lead_id AND l.agency_id = e.agency_id
         LEFT JOIN brokers b ON b.id = e.broker_id AND b.agency_id = e.agency_id
        WHERE ${Vis.leads("l")} AND e.agency_id = $1 AND ${callEventSql("e")} AND e.lead_id = ANY($2::uuid[])
          AND e.created_at >= $3 AND e.created_at < $4 ${performer ? "AND e.broker_id = $5" : ""}
        ORDER BY e.created_at DESC`,
      [actor.agency_id, ids, from.toISOString(), to.toISOString(), ...(performer ? [performer] : [])]
    ).then((r) => r.rows);
    const [made, before] = await Promise.all([
      madeBetween(day, Stages.cairoDayAt(now, 1, 0)),
      madeBetween(Stages.cairoDayAt(now, -1, 0), new Date(now.getTime() - 24 * 3600 * 1000))
    ]);
    const tally = (rows) => ({
      calls: rows.length, clients: new Set(rows.map((r) => r.lead_id)).size,
      answered: rows.filter((r) => r.outcome === "answered").length,
      noAnswer: rows.filter((r) => r.outcome === "no_answer").length
    });
    const t = tally(made);
    const { calls, clients } = t;
    const total = clientsAsked ? clients : calls;
    const unit = clientsAsked ? (en ? "clients" : "عميل") : (en ? "calls" : "مكالمة");
    // The list holds exactly the leads counted: the same tab, with the performer filter for "mine" (not the assignee).
    const list = { label: `${title} · ${clients}`, screen: "LeadsList", params: { tab: "calls_made_today", ...(performer ? { performer } : {}), label: title } };
    const suggestions = (en
      ? [clientsAsked ? "how many calls did I make today" : "how many clients did I call today", "overdue calls", "today's calls"]
      : [clientsAsked ? "عملت كام مكالمة النهارده" : "كلمت كام عميل النهارده", "مكالمات متأخرة", "مكالمات النهارده"]
    ).map((q) => ({ label: q, q }));
    return { ...reply(`${title} · ${total} ${unit}`, [list], made.length ? callCards(made, t, tally(before), { en, now, performer, actor }) : []), suggestions };
  }
  if (asked.key === "day") {
    const parts = await Promise.all(DAY_PARTS.map(part));
    const links = parts.filter((p) => p.total).map((p) => p.link);
    if (!links.length) return reply(en ? "Nothing waiting for you today" : "مفيش حاجة مستنياك النهارده", []);
    // The app draws Home's own day list instead (`widget`); older builds keep the counts.
    return { ...chart(en ? "Your day" : "المطلوب منك", "rows", links), widget: "agenda" };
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
    cards.push(...await bySource(pool, actor, { ...(own ? { brokerId: actor.id } : {}), created: { since, until } }, { en, now, title, period, who }));
    return { ...reply(`${title}: ${total}`, [link(title, total, { period })], cards), nextContext: { job: "helper_arrivals", mine: own, expiresAt: new Date(now.getTime() + 30 * 60 * 1000).toISOString() } };
  }
  const key = asked.key === "new_leads" ? "fresh" : asked.key;
  const one = await part(key);
  const cards = own ? [] : await byBroker(pool, actor, filterOf(TABS[key]), { tab: TABS[key], title: TITLES[key][i], en, now });
  if (key !== "viewings_late") return reply(`${TITLES[key][i]}: ${one.total}`, [one.link], cards);
  cards.push(...await lateShowings(pool, actor, own ? { brokerId: actor.id } : {}, { en, now }));
  return reply(`${TITLES[key][i]}: ${one.total}`, [{ label: one.link.label, ...lateCalendar(actor, TITLES[key][i], { own }) }], cards);
}

/** One bar per source the new leads came from; each opens the same leads. */
async function bySource(pool, actor, filter, { en, now, title, period, who }) {
  const { ids } = await Leads.listLeads(pool, actor, { ...filter, idsOnly: true }, { now });
  if (!ids.length) return [];
  const { rows } = await pool.query(
    `SELECT COALESCE(NULLIF(l.source, ''), '—') AS source, count(*)::int AS count FROM leads l WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND l.id = ANY($2::uuid[]) GROUP BY 1 ORDER BY 2 DESC, 1`,
    [actor.agency_id, ids]
  );
  return [{
    kind: "bar_breakdown", title: en ? "Where they came from" : "جايين منين",
    rows: rows.map((r) => {
      const label = r.source === "—" ? (en ? "No source" : "من غير مصدر") : Stages.sourceLabel(r.source, en ? "en" : "ar");
      return { key: r.source, label, count: r.count, link: { screen: "LeadsList", params: { source: r.source, period, ...who, label: `${title} · ${label}` } } };
    })
  }];
}

/** The leads at one stage: who, holder and last contact; the button under them opens the rest. */
async function stageLeads(pool, actor, stage, total, { en, own, now }) {
  const { rows } = await Leads.listLeads(pool, actor, { stage, ...(own ? { brokerId: actor.id } : {}), limit: 5 }, { now });
  const day = (at) => new Date(at).toLocaleDateString(en ? "en-GB" : "ar-EG-u-nu-latn", { timeZone: "Africa/Cairo", day: "numeric", month: "short" });
  return {
    kind: "stuck_leads", title: en ? "Leads" : "الليدز", oneStage: true, queue: null, total, recommendedBrokers: [], canAssign: false,
    canNudge: !own && !Stages.isClosed(stage) && (Authz.isManager(actor) || Authz.isTeamLead(actor)),
    items: rows.map((l) => ({
      ref: `L-${String(l.ref).padStart(4, "0")}`, name: l.name || null, stage: l.stage, version: Number(l.version || 1),
      note: l.last_contact_at ? `${en ? "Last contact" : "آخر تواصل"} ${day(l.last_contact_at)}` : l.last_call_outcome ? (en ? "Tried, no answer" : "اتجرب ومردش") : en ? "Not contacted yet" : "لسه محدش كلمه",
      assignee: l.assignee_name || null, assigneeId: l.assigned_broker_id || null, createdAt: null
    }))
  };
}

/** The overdue showings themselves, oldest first: who, when it was, and a nudge. The same rows the tab counts. */
async function lateShowings(pool, actor, filter, { en, now }) {
  const { rows, total } = await Leads.listLeads(pool, actor, { ...filter, ...Leads.HOME_CALL_TABS.overdue_viewings, showingRows: true }, { now });
  if (!rows.length) return [];
  const showBrokers = Authz.isManager(actor) || Authz.isTeamLead(actor);
  return [{
    kind: "stuck_leads", title: en ? "Showings with no result" : "معاينات من غير نتيجة", queue: null, total,
    recommendedBrokers: [], canAssign: false, canNudge: showBrokers,
    items: rows.slice(0, 30).map((r) => {
      const own = r.assigned_broker_id === actor.id;
      return {
        ref: `L-${String(r.ref).padStart(4, "0")}`, name: r.name || null, stage: r.stage, version: Number(r.version || 1),
        when: new Date(r.at).toLocaleString(en ? "en-GB" : "ar-EG-u-nu-latn", { timeZone: "Africa/Cairo", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }),
        note: own ? (en ? "Your client · no result recorded" : "عميلك · النتيجة متسجلتش")
          : r.assigned_broker_id ? (en ? "No result recorded" : "النتيجة متسجلتش") : en ? "Unassigned" : "من غير بروكر",
        // The name stays on your own: released apps read a missing one as "No broker".
        assignee: r.broker_name || null, assigneeId: own ? null : r.assigned_broker_id || null,
        createdAt: new Date(r.at).toISOString()
      };
    })
  }];
}

module.exports = { answer, lateShowings, lateCalendar, byBroker, countPipeline, closedSummary, bottleneckLinks, allStagesSuggestion };
