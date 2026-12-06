// services/helperAnswers.js — Answers for domain/helperQuestions.js. Every number is Leads.listLeads' own count for the
// filter the link opens, so the app's list always shows exactly what was said.
"use strict";

const Leads = require("./leads");
const Authz = require("../lib/authz");
const Stages = require("../domain/leadStages");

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
const DAY_PARTS = ["calls_today", "calls_late", "followups_late", "followups_today", "viewings_today", "viewings_late"];
const WINDOWS = {
  today: { en: "today", ar: "النهارده", from: (now) => Stages.cairoDayAt(now, 0, 0) },
  yesterday: { en: "yesterday", ar: "امبارح", from: (now) => Stages.cairoDayAt(now, -1, 0), to: (now) => Stages.cairoDayAt(now, 0, 0) },
  week: { en: "last 7 days", ar: "آخر 7 أيام", from: (now) => Stages.cairoDayAt(now, -6, 0) },
  previous_week: { en: "previous 7 days", ar: "الـ 7 أيام اللي قبلهم", from: (now) => Stages.cairoDayAt(now, -13, 0), to: (now) => Stages.cairoDayAt(now, -6, 0) },
  month: { en: "this month", ar: "الشهر ده", from: (now) => Stages.cairoMonthStart(now) }
};

const filterOf = (tab) => ({ stage: Stages.STAGES.includes(tab) ? tab : null, dueToday: tab === "due_today", overdue: tab === "overdue", ...Leads.HOME_CALL_TABS[tab] });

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
    const links = await Promise.all(stages.map(async (s) => link(stageLabel(s), await count({ stage: s }), { tab: s })));
    return chart(overall ? (en ? "All leads by stage" : "كل الليدز حسب المرحلة") : (en ? "Open leads by stage" : "الليدز المفتوحة حسب المرحلة"), "stages", links);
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
        WHERE e.agency_id = $1 AND e.kind = 'contacted' AND e.undone_at IS NULL AND e.lead_id = ANY($2::uuid[])
          AND to_char(e.created_at AT TIME ZONE 'Africa/Cairo', 'YYYY-MM-DD') = $3 ${performer ? "AND e.broker_id = $4" : ""}`,
      [actor.agency_id, ids, Stages.cairoDay(now), ...(performer ? [performer] : [])]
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
    const w = WINDOWS[asked.window];
    const since = new Date(w.from(now));
    const until = new Date(w.to ? w.to(now) : now);
    const total = await count({ created: { since, until } });
    const title = `${en ? "Leads added" : "ليدز اتضافت"} ${w[en ? "en" : "ar"]}`;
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

module.exports = { answer, byBroker };
