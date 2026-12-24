// services/assistantQuery/owners.js — part of services/assistantQuery.js (moved unchanged; use services/assistantQuery.js from outside).
"use strict";

const Router = require("../../domain/assistantRouter");
const Evidence = require("../assistantEvidence");
const Charts = require("../../domain/assistantCharts");
const { isManagerOrOwner } = require("./shared");
const { hasMultiBrokerScope, buildDisambiguateResponse, didYouMean, dayRange, comparisonDates, withDelta } = require("./common");

async function runOwnerPerformance(pool, actor, { route, rosterKind, subjects, windows, leadActivity, selectedBroker, sameAction, askedText }, en) {
  const answer = (headline, windowLabel, cards = [], intent = route) => ({
    intent, headline, windowLabel, cards, actions: [], links: [], aiUsed: false
  });
  const clarify = (enText, arText) => answer(en ? enText : arText, "", [], "clarify");
  if (!isManagerOrOwner(actor)) {
    return {
      ...clarify("Agency performance comparisons are available to agency owners and managers.", "مقارنات أداء الشركة متاحة لصاحب الشركة والمديرين."),
      notForRole: true
    };
  }
  if (route === "crm_performance_compare" && !windows.length) {
    return clarify("Which periods or people should I compare? Try this month vs last month, or the last 3 months.", "تحب تقارن مين أو أنهي فترة؟ جرب الشهر ده مقابل الشهر اللي فات، أو آخر ٣ شهور.");
  }

  const { rows: roster } = await pool.query(
    "SELECT id, name, lower(role) AS role, team_lead_id, is_active FROM brokers WHERE agency_id = $1 ORDER BY name",
    [actor.agency_id]
  );
  const teams = roster.filter((b) => b.role === "team_lead");
  if (route === "crm_roster_count") {
    const brokers = roster.filter((b) => b.role === "broker" || b.role === "agent");
    const members = rosterKind === "teams" ? teams : brokers;
    const label = rosterKind === "teams" ? (en ? "Active teams" : "الفرق النشطة") : (en ? "Active brokers" : "البروكرز النشطين");
    const active = members.filter((b) => b.is_active).length;
    return {
      ...answer(`${label} · ${active}`, en ? "Current roster" : "الفريق الحالي", [
        { kind: "metric_row", items: [{ label, value: active }, ...(members.length > active ? [{ label: en ? "Total on roster" : "الإجمالي المسجل", value: members.length }] : [])] }
      ]),
      links: [{ label: en ? "Team" : "الفريق", screen: "Team", params: {} }]
    };
  }

  const scopes = [];
  for (const subject of subjects) {
    if (!subject || /^(?:(?:our |the )?agency(?: performance)?|company|الشركه|المكتب|شركتنا|مكتبنا)$/.test(subject)) {
      scopes.push(hasMultiBrokerScope(actor) ? { label: en ? "Agency" : "الشركة", ids: null } : { label: actor.name, ids: [actor.id] });
      continue;
    }
    if (!hasMultiBrokerScope(actor)) return clarify("Named scopes require a team workspace.", "اختيار بروكر أو فريق محتاج مساحة عمل فيها فريق.");
    const team = /^(?:team|فريق|تيم)\s+/.test(subject);
    const name = subject.replace(/^(?:team|فريق|تيم|broker|بروكر|وسيط)\s+/, "");
    const people = team ? teams : roster.filter((b) => b.role !== "data_entry");
    const matches = Router.pickBrokers(people, name, selectedBroker);
    // Two people fit the name: buttons to pick one, not a list to retype from.
    if (matches.length > 1) return buildDisambiguateResponse({ queryText: askedText, rawBroker: name, matches, en, sameAction });
    if (matches.length !== 1) {
      const near = !matches.length && didYouMean({ people, raw: name, queryText: askedText, en, sameAction });
      if (near) return near;
      const choices = matches.map((b) => b.name).join(en ? ", " : "، ");
      return choices
        ? clarify(`Which "${name}" do you mean? ${choices}`, `تقصد أنهي "${name}"؟ ${choices}`)
        : clarify(`I couldn't find "${name}". Use their roster name.`, `ملقتش "${name}". اكتب الاسم المسجل في الفريق.`);
    }
    const [match] = matches;
    scopes.push({
      label: team ? (en ? `${match.name}'s team` : `فريق ${match.name}`) : match.name,
      ids: team ? roster.filter((b) => b.id === match.id || b.team_lead_id === match.id).map((b) => b.id) : [match.id]
    });
  }

  if (leadActivity) {
    const [scope] = scopes;
    const [window] = windows;
    // "How many leads": the open load now, and how many of the current ones arrived in the period. No all-time total.
    const assigned = leadActivity === "assigned";
    const filter = { kind: leadActivity, ids: scope.ids, from: new Date(window.from).toISOString(), to: new Date(window.to).toISOString() };
    const counts = await Evidence.totals(pool, actor, filter);
    if (assigned) {
      const open = await Evidence.totals(pool, actor, { kind: "open", ids: scope.ids });
      const person = scope.ids?.length === 1 ? { broker: scope.ids[0] } : null;
      const leadsLabel = en ? `${scope.label}'s leads` : `ليدز ${scope.label}`;
      return {
        ...answer(`${scope.label} · ${open.n} ${en ? "open leads" : "ليد مفتوح"}`, en ? window.labelEn : window.labelAr, [{
          kind: "metric_row",
          items: [
            { label: en ? "Open now" : "مفتوحة دلوقتي", value: open.n, evidence: { kind: "open", ids: scope.ids } },
            { label: en ? "New in this period" : "جديدة في الفترة", value: counts.total, evidence: filter }
          ]
        }]),
        links: person ? [
          { label: leadsLabel, screen: "LeadsList", params: person },
          ...(counts.total ? [{ label: en ? "New in this period" : "الجديدة في الفترة", screen: "LeadsList", params: { ...person, period: { days: "custom", from: filter.from, to: filter.to } } }] : [])
        ] : []
      };
    }
    const created = leadActivity === "created";
    const label = created ? (en ? "Leads added" : "الليدز اللي اتضافت") : (en ? "Completed follow-ups" : "المتابعات اللي خلصت");
    return answer(`${scope.label} · ${counts.n} ${label}`, en ? window.labelEn : window.labelAr, [{
      kind: "metric_row",
      items: [
        { label, value: counts.n, evidence: filter },
        ...(!created ? [{ label: en ? "Distinct leads" : "عدد الليدز", value: counts.clients, evidence: { ...filter, kind: "followed_up_leads" } }] : [])
      ]
    }]);
  }

  const periods = [...windows].sort((a, b) => a.from - b.from);
  const cards = [];
  const metrics = [
    ["deals", en ? "Closed deals" : "الصفقات المقفولة"],
    ["value", en ? "Deal value" : "قيمة الصفقات", "EGP"],
    ["commission", en ? "Recorded commission" : "العمولة المسجلة", "EGP"]
  ];
  const dates = (period) => dayRange(period.from, new Date(period.to.getTime() - 1), en);
  for (const scope of scopes) {
    let previous;
    let previousPeriod;
    const points = [];
    for (const period of periods) {
      const filter = { kind: "deals", ids: scope.ids, from: period.from.toISOString(), to: period.to.toISOString() };
      const total = await Evidence.totals(pool, actor, filter);
      const title = `${scope.label} · ${dates(period)}`;
      cards.push({
        kind: "metric_row", title,
        ...(previousPeriod && { comparisonLabel: comparisonDates(previousPeriod, en) }),
        items: metrics.map(([key, label, unit]) => withDelta({ label, value: Number(total[key]), evidence: filter, ...(unit && { unit }) }, Number(total[key]), previous && Number(previous[key])))
      });
      points.push({ label: period.labelEn === period.labelAr ? period.labelEn : dates(period), value: total.deals });
      previous = total;
      previousPeriod = period;
    }
    if (points.length >= 3) {
      const chart = Charts.trendCard({ title: `${scope.label} · ${en ? "Closed deals" : "الصفقات المقفولة"}`, points, en });
      chart.direction = "flat";
      chart.directionLabel = "";
      chart.changePct = null;
      chart.summary = `${chart.title} · ${points.map(({ label, value }) => `${label}: ${value}`).join(" · ")}`;
      cards.push(chart);
    }
  }
  // One subject over two periods: say which way it went.
  let verdict = null;
  if (scopes.length === 1 && periods.length === 2) {
    const [before, after] = cards.map((c) => c.items[0].value);
    const diff = after - before;
    verdict = en
      ? `${after} closed deals vs ${before} · ${diff ? `${Math.abs(diff)} ${diff > 0 ? "more" : "fewer"}` : "same"}`
      : `${after} صفقة مقابل ${before} · ${diff ? `${diff > 0 ? "أكتر" : "أقل"} بـ${Math.abs(diff)}` : "زي بعض"}`;
  }
  // Open the compared dates. One broker or the whole agency opens the deals themselves, so the numbers match;
  // the Deals screen has no filter for a team or several people, so those open the dashboard.
  const span = { from: periods[0].from.toISOString(), to: periods[periods.length - 1].to.toISOString() };
  const [only] = scopes;
  const link = scopes.length === 1 && (!only.ids || only.ids.length === 1)
    ? { label: en ? "View deals" : "شوف الصفقات", screen: "Deals", params: { ...span, closedOnly: true, ...(only.ids && { brokerId: only.ids[0], brokerRole: "closer" }) } }
    : { label: en ? "Open dashboard" : "افتح لوحة الأداء", screen: "Dashboard", params: span };
  return {
    ...answer(verdict || (en ? "Closed deal performance" : "أداء الصفقات المقفولة"), en ? "Cairo dates" : "التواريخ بتوقيت القاهرة", cards),
    links: [link]
  };
}

module.exports = { runOwnerPerformance };
