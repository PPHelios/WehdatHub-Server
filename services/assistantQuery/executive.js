// services/assistantQuery/executive.js — part of services/assistantQuery.js (moved unchanged; use services/assistantQuery.js from outside).
"use strict";

const Router = require("../../domain/assistantRouter");
const Viewings = require("../viewings");
const { cairoDay, cairoMidnight, stageLabel, toCairoLocal } = require("../../domain/leadStages");
const Stages = require("../../domain/leadStages");
const Card = require("../../domain/leadCard");
const Authz = require("../../lib/authz");
const Vis = require("../../lib/visibility");
const Dash = require("../dashboards");
const Deals = require("../deals");
const Evidence = require("../assistantEvidence");
const Leads = require("../leads");
const Commissions = require("../commissions");
const LeadSources = require("../leadSources");
const WinLoss = require("../winLoss");
const Intake = require("../leadIntake");
const Leases = require("../leases");
const Charts = require("../../domain/assistantCharts");
const { isManagerOrOwner, dates, DAY_MS, isTeamLead } = require("./shared");
const { hasMultiBrokerScope, resolveRange, prevRange, comparisonDates, withDelta, buildDisambiguateResponse, didYouMean, allowsFeature } = require("./common");
const { lastAutoReminderAt } = require("./leadsList");
const { leaseDays, bookedViewingsCount } = require("./team");

// Lead sources are stored in English; Arabic answers name them as the Sources screen does.
const sourceName = (source, en) => (!en && require("../../domain/leadStages").SOURCES.find(([key]) => key === source)?.[1]) || source;

async function runExecutiveReport(pool, actor, routeInfo, now, en, cleanText = "") {
  const { route, windowInfo, sourceFilter } = routeInfo;
  if (route === "crm_commissions" && routeInfo.own && (!isManagerOrOwner(actor) || !hasMultiBrokerScope(actor))) routeInfo = { ...routeInfo, job: "profit" }; // a broker's (or solo owner's) own commission = their share
  if (route === "crm_deals") {
    const range = resolveRange(windowInfo, now, 30);
    const personalOnly = !isManagerOrOwner(actor) || !hasMultiBrokerScope(actor);
    let brokerId = null;
    let brokerName = null;
    let brokerRole = routeInfo.brokerRole === "participant" ? "participant" : "closer";
    if (routeInfo.brokerQuery) {
      const nq = Router.normalize(routeInfo.brokerQuery);
      if (personalOnly) {
        if (!Router.normalize(actor.name || "").includes(nq)) {
          return {
            intent: "clarify",
            headline: en ? "Deals are personal-only for your role." : "الصفقات شخصية بس لصلاحياتك الحالية.",
            windowLabel: en ? "Access scope" : "الصلاحيات",
            cards: [],
            actions: [],
            links: [{ label: en ? "My Deals" : "صفقاتي", screen: "Deals", params: {} }],
            aiUsed: false
          };
        }
        brokerId = actor.id;
        brokerName = actor.name || null;
      } else {
        const { rows: brokers } = await pool.query("SELECT id, name FROM brokers WHERE agency_id = $1 ORDER BY is_active DESC, name", [actor.agency_id]);
        const matches = Router.pickBrokers(brokers, routeInfo.brokerQuery, routeInfo.selectedBroker);
        if (matches.length > 1) {
          return buildDisambiguateResponse({ queryText: cleanText || routeInfo.brokerQuery, rawBroker: routeInfo.brokerQuery, matches, en, sameAction: routeInfo.sameAction });
        }
        const match = matches[0] || null;
        if (!match) {
          return didYouMean({ people: brokers, raw: routeInfo.brokerQuery, queryText: cleanText || routeInfo.brokerQuery, en, sameAction: routeInfo.sameAction }) || {
            intent: "clarify",
            headline: en ? `Could not find a team member matching "${routeInfo.brokerQuery}".` : `ملقيناش حد بالاسم "${routeInfo.brokerQuery}".`,
            windowLabel: en ? range.labelEn : range.labelAr,
            cards: [],
            actions: [],
            links: [{ label: en ? "Open Deals" : "افتح الصفقات", screen: "Deals", params: {} }],
            aiUsed: false
          };
        }
        brokerId = match.id;
        brokerName = match.name;
      }
    } else if (personalOnly) {
      brokerId = actor.id;
      brokerName = actor.name || null;
      brokerRole = "participant";
    }

    let areaKey = null;
    let areaLabel = routeInfo.areaQuery || null;
    if (routeInfo.areaQuery) {
      const aq = Router.normalize(routeInfo.areaQuery);
      // Arabic names and nicknames («التجمع الخامس») resolve the same way unit search does.
      const known = await require("../areaSearch").scope(pool, [routeInfo.areaQuery]).catch(() => null);
      const { rows: arRows } = await pool.query(
        "SELECT name_key, name_en, name_ar FROM areas WHERE id = ANY($3::uuid[]) OR lower(name_key) = $1 OR lower(name_en) LIKE $2 ORDER BY (id = ANY($3::uuid[])) DESC LIMIT 1",
        [aq, `%${aq}%`, known?.scope?.areas || []]
      );
      if (arRows[0]) {
        areaKey = arRows[0].name_key;
        areaLabel = (en ? arRows[0].name_en : arRows[0].name_ar) || areaLabel;
      } else {
        const { rows: synRows } = await pool.query(
          "SELECT key FROM compound_synonyms WHERE kind = 'area' AND synonym_norm LIKE $1 LIMIT 1",
          [`%${aq}%`]
        );
        areaKey = (synRows[0]?.key || aq).replace(/_/g, " "); // synonyms say new_cairo, areas.name_key says "new cairo"
      }
    }

    const marketFilter = routeInfo.market || null;
    const summary = await Deals.dealsSummary(pool, actor, {
      from: range.since,
      to: range.until,
      brokerId,
      brokerRole,
      market: marketFilter,
      area: areaKey,
      closedOnly: true // only counted deals, see lib/dealCounted.js
    });

    const prevDeals = await Deals.dealsSummary(pool, actor, {
      from: prevRange(range).since,
      to: prevRange(range).until,
      brokerId,
      brokerRole,
      market: marketFilter,
      area: areaKey,
      closedOnly: true // only counted deals, see lib/dealCounted.js
    });
    const appliedFilters = [
      en ? `Window: ${range.labelEn}` : `الفترة: ${range.labelAr}`,
      ...(marketFilter ? [en ? `Market: ${marketFilter}` : `السوق: ${marketFilter === "resale" ? "ريسيل" : "برايمري"}`] : []),
      ...(areaLabel ? [en ? `Area: ${areaLabel}` : `المنطقة: ${areaLabel}`] : []),
      ...(brokerName ? [brokerRole === "participant" ? (en ? `Involved in: ${brokerName}` : `بمشاركة: ${brokerName}`) : (en ? `Closed by: ${brokerName}` : `قفلها: ${brokerName}`)] : [])
    ];
    const rolePrefix = brokerName
      ? (brokerRole === "participant" ? (en ? `Involved in by ${brokerName}` : `بمشاركة ${brokerName}`) : (en ? `Closed by ${brokerName}` : `قفلها ${brokerName}`))
      : (en ? "Deals" : "الصفقات");
    const mktPrefix = (marketFilter ? (en ? `${marketFilter} · ` : `${marketFilter === "resale" ? "ريسيل" : "برايمري"} · `) : "") + (areaLabel ? `${areaLabel} · ` : "");
    const headline = en
      ? `${summary.deals} deal(s) · ${mktPrefix}${rolePrefix}`
      : `${summary.deals} صفقة · ${mktPrefix}${rolePrefix}`;
    const noteParts = [];
    if (summary.unknownMarketCount > 0) noteParts.push(en ? `${summary.unknownMarketCount} with unknown market` : `${summary.unknownMarketCount} بدون تحديد السوق`);
    if (summary.unknownAreaCount > 0) noteParts.push(en ? `${summary.unknownAreaCount} with unknown area` : `${summary.unknownAreaCount} بدون تحديد المنطقة`);

    const dealLink = {
      label: en ? "Open Deals" : "افتح الصفقات",
      screen: "Deals",
      params: {
        from: range.since.toISOString(),
        to: range.until.toISOString(),
        closedOnly: true,
        ...(brokerId ? { brokerId, brokerRole } : {}),
        ...(marketFilter ? { market: marketFilter } : {}),
        ...(areaKey ? { area: areaKey } : {})
      }
      };
    return {
      intent: "crm_deals",
      headline,
      windowLabel: [en ? range.labelEn : range.labelAr, noteParts.join(" · ")].filter(Boolean).join(" · "),
      understood: {
        job: "deals_report",
        market: marketFilter,
        brokerRole,
        appliedFilters,
        exclusions: routeInfo.exclusions || [],
        unsupportedFilters: []
      },
      cards: [
        {
          kind: "metric_row",
          link: dealLink,
          comparisonLabel: comparisonDates(prevRange(range), en),
          items: [
            withDelta({ label: en ? "Deals" : "الصفقات", value: summary.deals, tone: summary.deals ? "ok" : "neutral" }, summary.deals, prevDeals.deals),
            withDelta({ label: en ? "Recorded commission" : "عمولة الصفقة المسجلة", value: summary.commissionTotal, tone: "ok", unit: "EGP" }, summary.commissionTotal, prevDeals.commissionTotal),
            ...(summary.brokerShareTotal != null ? [{ label: en ? "Broker share" : "نصيب البروكر", value: summary.brokerShareTotal, tone: "neutral", unit: "EGP" }] : []),
            { label: en ? "Deal volume" : "حجم المبيعات", value: summary.volume, tone: "neutral", unit: "EGP" }
          ]
        },
        ...(summary.byMarket.length > 1
          ? [{
              kind: "bar_breakdown",
              title: en ? "By market" : "حسب السوق",
              rows: summary.byMarket.map((m) => ({ key: m.market, label: m.market, count: m.deals, valueLabel: `${m.deals} · ${Number(m.commissionTotal || 0).toLocaleString("en-US")}` }))
            }]
          : [])
      ],
      actions: [],
      links: [dealLink],
      nextContext: {
        job: "deals_report",
        market: marketFilter,
        brokerRole,
        areaQuery: areaKey || routeInfo.areaQuery || null,
        brokerQuery: brokerName || null,
        closedOnly: routeInfo.closedOnly === true,
        window: {
          key: windowInfo?.key || "explicit",
          from: range.since.toISOString(),
          to: range.until.toISOString(),
          labelEn: range.labelEn,
          labelAr: range.labelAr
        }
      },
      aiUsed: false
    };
  }
  if (route === "crm_viewings") {
    const range = routeInfo.next ? { since: now, until: new Date(now.getTime() + 60 * DAY_MS), labelEn: "next", labelAr: "الجاية" } : resolveRange(windowInfo, now, 1);
    const found = await Viewings.scheduled(pool, actor, range, { brokerId: routeInfo.brokerId || null });
    const rows = routeInfo.next ? found.slice(0, 1) : found;
    // The calendar opens on exactly these rows: same window (a "next" one ends right after it) and person.
    const calendar = (brokerId, who) => ({
      from: range.since.toISOString(),
      to: (routeInfo.next && rows[0] ? new Date(new Date(rows[0].at).getTime() + 1000) : range.until).toISOString(),
      ...(brokerId ? { broker: brokerId } : {}),
      label: [en ? "Showings" : "المعاينات", en ? range.labelEn : range.labelAr, who].filter(Boolean).join(" · ")
    });
    const split = { booked: 0, confirmed: 0 };
    for (const r of rows) {
      split.booked += 1;
      if (r.viewing_state === "confirmed") split.confirmed += 1;
    }
    const byBroker = new Map();
    for (const r of rows) {
      const id = r.assigned_broker_id;
      const e = byBroker.get(id) || { id, label: r.broker_name || (en ? "Unassigned" : "بدون بروكر"), n: 0 };
      e.n += 1;
      byBroker.set(id, e);
    }
    const showBrokers = hasMultiBrokerScope(actor);
    const canNudge = (isManagerOrOwner(actor) || isTeamLead(actor)) && showBrokers;
    const locale = en ? "en-GB" : "ar-EG-u-nu-latn";
    const lbl = en ? range.labelEn : range.labelAr;
    const fmt = (at, opts) => new Date(at).toLocaleString(locale, { timeZone: "Africa/Cairo", ...opts });
    const clock = (at) => fmt(at, { hour: "numeric", minute: "2-digit" });
    const dayOf = (at) => Stages.cairoDayAt(new Date(at), 0, 0).getTime();
    // "النهارده 4:00 م", "بكرة …", else the date.
    const relative = (at) => {
      const near = [[0, en ? "today" : "النهارده"], [1, en ? "tomorrow" : "بكرة"]].find(([d]) => Stages.cairoDayAt(now, d, 0).getTime() === dayOf(at));
      // The time never breaks from its am/pm in a wrapped headline.
      return `${near ? near[1] : fmt(at, { weekday: "short", day: "numeric", month: "short" })} ${clock(at).replace(/\s/g, "\u00a0")}`;
    };
    const manyDays = range.until - range.since > 25 * 3600 * 1000;
    const subject = routeInfo.brokerName ? `${routeInfo.brokerName} · ` : "";
    // "مين عنده معاينات": the answer is the people, with each one's calendar.
    const who = showBrokers && !routeInfo.brokerId && !routeInfo.next && /^(?:who\b|مين )/.test(Router.normalize(cleanText || ""));
    const people = [...byBroker.values()].filter((b) => b.id).sort((a, b) => b.n - a.n);
    const n = rows.length;
    const counted = n === 1 ? "معاينة واحدة محجوزة" : n === 2 ? "معاينتين محجوزين" : `${n} ${n <= 10 ? "معاينات" : "معاينة"} محجوزة`;
    const agreed = !split.confirmed ? "" : en ? ` — ${split.confirmed} confirmed by the client` : ` · العميل أكّد ${split.confirmed}`;
    const brokersAr = people.length === 1 ? "بروكر واحد عنده" : people.length === 2 ? "بروكرين عندهم" : `${people.length} ${people.length <= 10 ? "بروكرز" : "بروكر"} عندهم`;
    const headline = routeInfo.next
      ? subject + (rows[0] ? `${en ? "Next showing" : "المعاينة الجاية"}: ${relative(rows[0].at)} · ${rows[0].name || Card.refLabel(rows[0].ref)}` : en ? "No showing coming up" : "مفيش معاينة جاية")
      : n === 0
      ? subject + (en ? `No booked showings ${lbl}` : `مفيش معاينات محجوزة ${lbl}`)
      : who && people.length
      ? (en ? `${people.length} broker(s) with showings ${lbl} — ${n} showing(s)` : `${brokersAr} معاينات ${lbl} · ${counted}`)
      : subject + (en ? `${n} booked showing(s) ${lbl}${agreed}` : `${counted} ${lbl}${agreed}`);
    // Suggestions stay on showings, without repeating the question just asked.
    const tomorrow = !routeInfo.next && dayOf(range.since) === Stages.cairoDayAt(now, 1, 0).getTime();
    const suggestions = [
      tomorrow || routeInfo.next ? (en ? "showings today" : "معاينات النهارده") : (en ? "showings tomorrow" : "معاينات بكرة"),
      en ? "overdue showings" : "معاينات متأخرة",
      ...(routeInfo.next ? [] : [en ? "next showing" : "المعاينة الجاية امتى"])
    ].map((q) => ({ label: q, q }));
    return {
      intent: "crm_viewings",
      headline,
      windowLabel: lbl,
      cards: n
        ? [
            { // The web shows these (it has no lead rows); the app drops them for the rows' own times.
              kind: "metric_row",
              items: [
                { label: en ? "Showings" : "المعاينات", value: n, tone: "ok" },
                ...(showBrokers ? [{ label: en ? "Brokers active" : "بروكرز عندهم معاينات", value: people.length, tone: "neutral" }] : [])
              ]
            },
            ...(who && people.length ? [{
              kind: "bar_breakdown",
              title: en ? "By broker" : "حسب البروكر",
              rows: people.map((b) => ({ key: b.id, label: b.label, count: b.n, link: { screen: "Calendar", params: calendar(b.id, b.label) } }))
            }] : []),
            {
              kind: "stuck_leads",
              title: en ? "Booked showings" : "المعاينات المحجوزة",
              // No lead list holds exactly these (a viewing window is not a lead queue): the Calendar link opens them.
              queue: null,
              total: n,
              split,
              recommendedBrokers: [],
              canAssign: false,
              canNudge,
              items: rows.slice(0, 30).map((l) => {
                const at = new Date(l.at).toISOString();
                const ref = `L-${String(l.ref).padStart(4, "0")}`;
                // Your own client: no name repeated and no "ask for update" (it would ask yourself).
                const own = l.assigned_broker_id === actor.id;
                const passed = new Date(l.at) < now ? (en ? "Time passed" : "ميعادها فات") : "";
                const nobody = own ? (en ? "Your client" : "عميلك") : l.assigned_broker_id ? "" : en ? "Unassigned" : "من غير بروكر";
                return {
                  ref,
                  name: l.name || null,
                  // Older builds read time and unit here; newer ones show `when` and `note`.
                  stage: [fmt(l.at, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }), l.unit_code, stageLabel(l.stage, en ? "en" : "ar")].filter(Boolean).join(" · "),
                  when: routeInfo.next ? relative(l.at) : manyDays ? `${fmt(l.at, { day: "numeric", month: "short" })} ${clock(l.at)}` : clock(l.at),
                  note: [passed, nobody, l.place, l.unit_code].filter(Boolean).join(" · ") || (en ? "No place set" : "المكان متحددش"),
                  version: Number(l.version || 1),
                  assignee: own ? null : l.broker_name || null,
                  assigneeId: own ? null : l.assigned_broker_id || null,
                  createdAt: at,
                  at,
                  viewingState: l.viewing_state,
                  lastAutoReminderAt: lastAutoReminderAt(l),
                };
              })
            }
          ]
        : [],
      actions: [],
      links: [{ label: en ? "Open Calendar" : "افتح التقويم", screen: "Calendar", params: calendar(routeInfo.brokerId, routeInfo.brokerName) }],
      suggestions,
      aiUsed: false
    };
  }

  if (route === "crm_response_time") {
    if (!isManagerOrOwner(actor) && !isTeamLead(actor)) {
      return {
        intent: "clarify",
      notForRole: true,
        headline: en ? "Response time breakdowns are available to managers and team leads." : "تقارير وقت الرد متاحة للمديرين وقادة الفرق بس.",
        windowLabel: en ? "Role scope" : "الصلاحيات",
        cards: [],
        actions: [],
        links: [{ label: en ? "My leads" : "الليدز بتوعي", screen: "LeadsList", params: {} }],
        aiUsed: false
      };
    }
    const range = resolveRange(windowInfo, now, 30);
    const activityMode = /\bwho\s+(?:replied|responded)\b|مين\s+رد/i.test(Router.normalize(cleanText || ""));
    const params = [actor.agency_id, range.since.toISOString(), range.until.toISOString()];
    let teamSql = "";
    if (isTeamLead(actor) && !isManagerOrOwner(actor)) {
      params.push(actor.id);
      teamSql = ` AND (l.assigned_broker_id = $${params.length} OR l.assigned_broker_id IN (SELECT id FROM brokers WHERE agency_id = $1 AND team_lead_id = $${params.length}))`;
    }
    let responseName = null;
    let responseIds = null;
    if (routeInfo.responseSubject) {
      const subject = routeInfo.responseSubject;
      const isTeam = /^(?:تيم|فريق|team)\s/.test(subject);
      const name = subject.replace(/^(?:تيم|فريق|team|broker|بروكر)\s+/, "");
      const { rows: roster } = await pool.query("SELECT id, name, role, team_lead_id FROM brokers WHERE agency_id = $1", [actor.agency_id]);
      const available = roster.filter((b) => (isManagerOrOwner(actor) || b.id === actor.id || b.team_lead_id === actor.id) && (!isTeam || String(b.role).toLowerCase() === "team_lead"));
      const matches = Router.findMatchingBrokers(available, name);
      if (matches.length !== 1 || (isTeam && !isManagerOrOwner(actor) && matches[0].id !== actor.id)) {
        return { intent: "clarify", headline: en ? `Which broker or team named "${name}"?` : `تقصد أنهي بروكر أو فريق باسم "${name}"؟`, windowLabel: en ? range.labelEn : range.labelAr, cards: [], actions: [], links: [], aiUsed: false };
      }
      const [match] = matches;
      const ids = isTeam ? roster.filter((b) => b.id === match.id || b.team_lead_id === match.id).map((b) => b.id) : [match.id];
      responseIds = ids;
      responseName = isTeam ? (en ? `${match.name}'s team` : `فريق ${match.name}`) : match.name;
      teamSql += ` AND coalesce(fc.broker_id, l.assigned_broker_id) = ANY($${params.push(ids)}::uuid[])`;
    }
    const { RESPONSE_FROM, RESPONSE_AT, RESPONSE_BROKER, RESPONSE_MINS, RESPONSE_COHORT } = Evidence;
    const windowPred = activityMode
      ? `${RESPONSE_AT} >= $2 AND ${RESPONSE_AT} < $3`
      : `l.created_at >= $2 AND l.created_at < $3 AND ${RESPONSE_COHORT}`;
    const respSql = (
      `WITH base AS (
         SELECT ${RESPONSE_BROKER} AS broker_id, coalesce(b.name, '—') AS broker_name, ${RESPONSE_MINS} AS mins
           FROM ${RESPONSE_FROM}
           LEFT JOIN brokers b ON b.id = ${RESPONSE_BROKER} AND b.agency_id = l.agency_id
          WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND ${RESPONSE_BROKER} IS NOT NULL
            AND ${windowPred}${teamSql}
       )
       SELECT 0 AS sort_grp, NULL::uuid AS broker_id, '__overall__' AS broker_name,
              count(*)::int AS responded,
              round(avg(mins))::int AS avg_min,
              round(percentile_cont(0.5) WITHIN GROUP (ORDER BY mins))::int AS med_min
         FROM base
       UNION ALL
       SELECT 1 AS sort_grp, broker_id, broker_name,
              count(*)::int AS responded,
              round(avg(mins))::int AS avg_min,
              round(percentile_cont(0.5) WITHIN GROUP (ORDER BY mins))::int AS med_min
         FROM base
        GROUP BY broker_id, broker_name
        ORDER BY sort_grp, avg_min ASC NULLS LAST`
    );
    const { rows: rawRows } = await pool.query(respSql, params);
    const prev = prevRange(range);
    const { rows: prevRows } = await pool.query(respSql, [params[0], prev.since.toISOString(), prev.until.toISOString(), ...params.slice(3)]);
    const prevAvg = prevRows.find((r) => r.broker_id === null && r.broker_name === "__overall__")?.avg_min;
    const overallRow = rawRows.find((r) => r.broker_id === null && r.broker_name === "__overall__");
    const rows = rawRows.filter((r) => !(r.broker_id === null && r.broker_name === "__overall__"));
    const totalResp = Number(overallRow?.responded || 0);
    const evidence = isManagerOrOwner(actor) && hasMultiBrokerScope(actor) ? {
      kind: activityMode ? "response_activity" : "response", ids: responseIds,
      from: range.since.toISOString(), to: range.until.toISOString()
    } : undefined;
    const weightedAvg = overallRow?.avg_min == null ? null : Number(overallRow.avg_min);
    const overallMed = overallRow?.med_min == null ? null : Number(overallRow.med_min);
    const showPerBroker = hasMultiBrokerScope(actor);
    // "مين أبطأ واحد بيرد": answer with that person, slowest first.
    const slowest = /\bslowest\b|ابطا/.test(Router.normalize(cleanText || ""));
    if (slowest) rows.reverse();
    const dur = (m) => m == null ? "—"
      : m < 1 ? (en ? "under 1 min" : "أقل من دقيقة")
      : m < 60 ? `${m} ${en ? "min" : "دقيقة"}`
      : m < 1440 ? `${+(m / 60).toFixed(1)} ${en ? "hours" : "ساعة"}`
      : `${+(m / 1440).toFixed(1)} ${en ? "days" : "يوم"}`;
    return {
      intent: "crm_response_time",
      headline: (responseName ? `${responseName} · ` : "") + (weightedAvg == null
        ? (en ? "No contacted leads in this window" : "مفيش ليدز اترد عليهم في الفترة دي")
        : slowest && showPerBroker && rows.length > 1
          ? (en ? `Slowest to reply: ${rows[0].broker_name} · ${dur(Number(rows[0].avg_min))}` : `أبطأ واحد بيرد: ${rows[0].broker_name} · ${dur(Number(rows[0].avg_min))}`)
          : (en ? `Average first reply: ${dur(weightedAvg)}` : `متوسط أول رد: ${dur(weightedAvg)}`)),
      windowLabel: en ? range.labelEn : range.labelAr,
      cards: [
        {
          kind: "metric_row",
          ...(weightedAvg != null && weightedAvg < 60 && prevAvg != null && { comparisonLabel: comparisonDates(prevRange(range), en) }),
          items: [
            // The change is in minutes, so it is shown only while the value itself is.
            withDelta({ label: en ? "Average reply" : "متوسط الرد", value: dur(weightedAvg), evidence, tone: weightedAvg != null && weightedAvg <= 30 ? "ok" : "warn" }, weightedAvg != null && weightedAvg < 60 ? weightedAvg : null, prevAvg == null ? null : Number(prevAvg), true),
            { label: en ? "Half replied within" : "نص الردود خلال", value: dur(overallMed), evidence, tone: "neutral" },
            { label: en ? "Leads answered" : "ليدز اترد عليهم", value: totalResp, evidence, tone: "neutral" }
          ]
        },
        ...(showPerBroker && rows.length
          ? [{
              kind: "bar_breakdown",
              title: en ? "Average first reply by broker" : "متوسط أول رد لكل بروكر",
              rows: rows.map((r) => ({ key: String(r.broker_id), label: r.broker_name, count: Number(r.avg_min || 0), valueLabel: dur(Number(r.avg_min)), link: { screen: "LeadsList", params: { broker: r.broker_id } } }))
            }]
          : [])
      ],
      actions: [],
      links: isManagerOrOwner(actor) ? [{ label: showPerBroker ? (en ? "Broker rankings" : "ترتيب البروكرز") : (en ? "My Stats" : "إحصائياتي"), screen: "Dashboard", params: dates(range) }] : [],
      aiUsed: false
    };
  }

  const ownProfit = route === "crm_commissions" && routeInfo.job === "profit"; // brokers get their own share only (below)
  // "Today's summary" is the asker's own day, so everyone gets it; monthly stats stay with managers.
  const ownDay = route === "crm_brief" && routeInfo.windowInfo?.key === "today";
  if (!isManagerOrOwner(actor) && route !== "crm_stale_units" && route !== "crm_leases" && !ownProfit && !ownDay) {
    return {
      intent: "clarify",
      notForRole: true,
      headline: en ? "Agency financial and marketing totals are available to managers only." : "تقارير العمولات والتسويق متاحة للمديرين وصاحب الشركة بس.",
      windowLabel: en ? "Role scope" : "الصلاحيات",
      cards: [],
      actions: [],
      links: [{ label: en ? "My leads" : "الليدز بتوعي", screen: "LeadsList", params: {} }],
      aiUsed: false
    };
  }
  if (route === "crm_commissions" && routeInfo.job === "profit") {
    const q = Router.normalize(cleanText);
    if (/صافي\s+(?:ال)?(?:ربح|ارباح)|\bnet profit\b/.test(q)) {
      return { intent: "clarify", headline: en ? "I can report recorded commissions. Net profit requires expenses." : "أقدر أقولك العمولات المسجلة. صافي الربح محتاج المصاريف.", windowLabel: "", cards: [], actions: [], links: [], aiUsed: false };
    }
    const requested = new Set();
    if (/ايجار|\brent(?:al|s|als)?\b/.test(q)) requested.add("rent");
    if (/برايمري|مطوري?ن|\bprimary\b/.test(q)) requested.add("primary");
    if (/ريسيل\s+بيع|(?:من|في)\s+(?:ال)?بيع|\bresale sales?\b|\bfrom sales\b/.test(q)) requested.add("sale");
    // Primary = developer commission tracker (collected + still due; primary-market deals are not counted again here).
    // Resale sales and rentals = commission_total of the other deals. A line with no data is hidden; amounts are EGP.
    // A broker sees only their own split of each deal (dealsSummary scopes brokerShareTotal to the actor).
    const manager = isManagerOrOwner(actor);
    const range = resolveRange(windowInfo, now, 30);
    const win = { from: range.since, to: range.until, closedOnly: true };
    const dev = manager ? ((await Commissions.pageCommissions(pool, actor, { ...win, limit: 1, now })).totals || {}) : {};
    const primary = manager ? null : await Deals.dealsSummary(pool, actor, { ...win, market: "primary" });
    const sales = await Deals.dealsSummary(pool, actor, { ...win, dealType: "sale", market: "not_primary" });
    const rentals = await Deals.dealsSummary(pool, actor, { ...win, dealType: "rent", market: "not_primary" });
    const dealAmount = (s) => s.brokerShareTotal ?? s.commissionTotal;
    const lines = [
      manager
        ? { label: en ? "Primary" : "برايمري", value: Number(dev.paid || 0) + Number(dev.outstanding || 0), has: Number(dev.count || 0) > 0 }
        : { label: en ? "Primary" : "برايمري", value: dealAmount(primary), has: primary.deals > 0 },
      { label: en ? "Resale sales" : "ريسيل بيع", value: dealAmount(sales), has: sales.deals > 0 },
      { label: en ? "Rentals" : "إيجار", value: dealAmount(rentals), has: rentals.deals > 0 }
    ].filter((line, index) => requested.size ? requested.has(["primary", "sale", "rent"][index]) : line.has);
    const total = lines.reduce((n, l) => n + l.value, 0);
    const money = (n) => `${Number(n).toLocaleString("en-US")} ${en ? "EGP" : "ج.م"}`;
    return {
      intent: "crm_commissions",
      headline: en ? `Gross commissions · ${money(total)}` : `إجمالي العمولات · ${money(total)}`,
      windowLabel: en ? range.labelEn : range.labelAr,
      understood: { job: "profit_report", market: null, appliedFilters: [], exclusions: [], unsupportedFilters: [] },
      cards: [
        {
          kind: "metric_row",
          items: [
            ...lines.map((l) => ({ label: l.label, value: l.value, tone: "ok", unit: "EGP" })),
            { label: en ? "Total" : "الإجمالي", value: total, tone: "ok", unit: "EGP" }
          ]
        },
        ...[Charts.shareCard({ title: en ? "Commission mix" : "توزيع العمولات", parts: lines.map((l) => ({ key: l.label, label: l.label, value: l.value })), en })].filter(Boolean)
      ],
      actions: [],
      // Each link opens the screen that holds its part of the total: primary in Commissions, resale and rent in Deals.
      links: manager ? [
        ...(sales.deals || rentals.deals ? [{ label: en ? "Open Deals" : "افتح الصفقات", screen: "Deals", params: { from: range.since.toISOString(), to: range.until.toISOString(), closedOnly: true, market: "resale" } }] : []),
        ...(Number(dev.count || 0) > 0 ? [{ label: en ? "Open Commissions" : "افتح العمولات", screen: "Commissions", params: { kind: "developers" } }] : [])
      ] : [],
      aiUsed: false
    };
  }
  if (route === "crm_commissions") {
    const overdueOnly = /\boverdue\b|متاخر/i.test(cleanText || "");
    const selected = windowInfo ? resolveRange(windowInfo, now) : null;
    const page = await Commissions.pageCommissions(pool, actor, {
      ...(overdueOnly ? { overdue: true } : {}),
      ...(selected ? { from: selected.since, to: selected.until } : {}),
      limit: 5, now
    });
    const t = page?.totals || { count: 0, expected: 0, claimed: 0, paid: 0, outstanding: 0, overdue: 0, overdueAmount: 0 };
    return {
      intent: "crm_commissions",
      headline: !Number(t.count || 0) ? (overdueOnly ? (en ? "No overdue developer commissions" : "مفيش عمولات مطورين متأخرة") : (en ? "No developer commissions recorded" : "لسه مفيش عمولات مطورين مسجلة")) : overdueOnly
        ? (en ? `Overdue developer commissions · ${Number(t.overdue || 0)} (${Number(t.overdueAmount || t.outstanding || 0).toLocaleString("en-US")} EGP)` : `عمولات مطورين متأخرة · ${Number(t.overdue || 0)} (${Number(t.overdueAmount || t.outstanding || 0).toLocaleString("en-US")} ج.م)`)
        : (en ? `Developer commissions · ${Number(t.outstanding || 0).toLocaleString("en-US")} EGP outstanding` : `عمولات المطورين · ${Number(t.outstanding || 0).toLocaleString("en-US")} ج.م مستحق`),
      windowLabel: selected ? (en ? selected.labelEn : selected.labelAr) : overdueOnly ? (en ? "Overdue developer claims" : "مطالبات متأخرة") : (en ? "All active commissions" : "كل العمولات القائمة"),
      understood: {
        job: "commissions_report",
        market: "primary",
        appliedFilters: [en ? "Kind: Developer commissions" : "النوع: عمولات مطورين", ...(overdueOnly ? [en ? "Status: Overdue" : "الحالة: متأخرة"] : [])],
        exclusions: [],
        unsupportedFilters: []
      },
      cards: [
        {
          kind: "metric_row",
          items: [
            ...(overdueOnly ? [{ label: en ? "Overdue" : "متأخرة", value: Number(t.overdue || 0), tone: t.overdue ? "critical" : "ok" }] : []),
            { label: en ? "Outstanding" : "الباقي", value: Number(t.outstanding || 0), tone: t.overdue ? "critical" : "warn", unit: "EGP" },
            { label: en ? "Paid" : "المدفوع", value: Number(t.paid || 0), tone: "ok", unit: "EGP" },
            ...(!overdueOnly ? [{ label: en ? "Overdue" : "متأخرة", value: Number(t.overdue || 0), tone: t.overdue ? "critical" : "neutral" }] : [])
          ]
        },
        ...[Charts.shareCard({ title: en ? "Paid vs outstanding" : "المدفوع والباقي", parts: [{ key: "paid", label: en ? "Paid" : "المدفوع", value: t.paid }, { key: "outstanding", label: en ? "Outstanding" : "الباقي", value: t.outstanding }], en })].filter(Boolean)
      ],
      actions: [],
      links: [{ label: overdueOnly ? (en ? "Overdue commissions" : "العمولات المتأخرة") : (en ? "Open Commissions" : "افتح العمولات"), screen: "Commissions", params: { kind: "developers", ...(overdueOnly ? { overdue: true } : {}) } }],
      aiUsed: false
    };
  }
  if (route === "crm_stale_units") {
    const Today = require("../today"); // same definition and scope as the Dashboard's "stale" count
    const ids = Authz.isDataEntry(actor) ? [actor.id] : await Today.scopeIds(pool, actor);
    const old = await Today.oldUnits(pool, actor, ids, now, 8);
    const total = old?.total || 0;
    const days = Today.OLD_AFTER_DAYS;
    return {
      intent: "crm_stale_units",
      headline: total
        ? (en ? `${total} unit(s) not confirmed for ${days}+ days` : `${total} وحدة محدّش أكدها من ${days} يوم أو أكتر`)
        : (en ? "No stale units. Everything is up to date." : "مفيش وحدات قديمة. كله محدّث."),
      windowLabel: en ? "Live" : "دلوقتي",
      cards: [
        { kind: "metric_row", items: [{ label: en ? "Stale units" : "وحدات قديمة", value: total, tone: total ? "warn" : "ok" }] },
        ...(old?.items.length
          ? [{
              kind: "bar_breakdown",
              title: en ? "Oldest first" : "الأقدم الأول",
              rows: old.items.map((u) => ({ key: u.code, label: u.line.replace(/\u0060/g, ""), count: u.days, valueLabel: en ? `${u.days} d` : `${u.days} يوم`, link: { screen: "Unit", params: { code: u.code } } })),
              link: { screen: "UnitsList", params: { old: true } }
            }]
          : [])
      ],
      actions: [],
      links: [{ label: en ? "Open Units" : "افتح الوحدات", screen: "UnitsList", params: { old: true } }],
      aiUsed: false
    };
  }
  if (route === "crm_win_loss") {
    if (!allowsFeature(actor, "winLoss")) {
      return {
        intent: "clarify",
        headline: en ? "Win/loss analysis requires Team or Agency plan." : "تقرير أسباب الخسارة متاح في باقة الفريق والشركات.",
        windowLabel: en ? "Plan feature" : "الباقة",
        cards: [],
        actions: [],
        links: [{ label: en ? "View Plan" : "صفحة الباقة", screen: "Plan", params: {} }],
        aiUsed: false
      };
    }
    const range = resolveRange(windowInfo, now, 90);
    const wl = await WinLoss.report(pool, actor, windowInfo ? { since: range.since, until: range.until, now } : { days: 90, now });
    const lossLabel = (key) => require("../../domain/winLoss").label(key, en ? "en" : "ar");
    // The screen opens on the same days as the answer.
    const wlParams = windowInfo ? dates(range) : {};
    const headline = !wl?.lost
      ? (wl?.won
        ? (en ? `No lost deals in this period · ${wl.won} closed` : `مفيش صفقات خسرناها في الفترة دي · ${wl.won} اتقفلت`)
        : (en ? "No deals closed or lost in this period" : "مفيش صفقات اتقفلت ولا اتخسرت في الفترة دي"))
      : (en
        ? `Top lost reason: ${wl.reasons?.[0] ? lossLabel(wl.reasons[0].key) : "—"} · win rate ${wl.rate}% (${wl.won} won · ${wl.lost} lost)`
        : `أكتر سبب خسارة: ${wl.reasons?.[0] ? lossLabel(wl.reasons[0].key) : "—"} · نسبة القفل ${wl.rate}% (${wl.won} صفقة · ${wl.lost} ما تمّتش)`);
    return {
      intent: "crm_win_loss",
      headline,
      windowLabel: en ? range.labelEn : range.labelAr,
      cards: [
        {
          kind: "metric_row",
          items: [
            { label: en ? "Won" : "اتقفلت", value: wl?.won || 0, tone: "ok" },
            { label: en ? "Lost" : "ما تمّتش", value: wl?.lost || 0, tone: wl?.lost ? "warn" : "neutral" },
            { label: en ? "Win rate" : "نسبة النجاح", value: wl?.rate != null ? `${wl.rate}%` : "—", tone: "neutral" }
          ]
        },
        ...[Charts.shareCard({ title: en ? "Won vs lost" : "صفقات اتقفلت وصفقات ما تمّتش", parts: [{ key: "won", label: en ? "Won" : "اتقفلت", value: wl?.won }, { key: "lost", label: en ? "Lost" : "ما تمّتش", value: wl?.lost }], en, link: { screen: "WinLoss", params: wlParams } })].filter(Boolean),
        ...(wl?.reasons?.length
          ? [{
              kind: "bar_breakdown",
              title: en ? "Top lost reasons" : "أسباب الخسارة",
              rows: wl.reasons.slice(0, 5).map((r) => ({ key: r.key, label: lossLabel(r.key), count: r.n, valueLabel: `${r.n} (${r.pct}%)` }))
            }]
          : [])
      ],
      actions: [],
      links: [{ label: en ? "Win / Loss" : "تقرير الخسارة", screen: "WinLoss", params: wlParams }],
      aiUsed: false
    };
  }
  if (route === "crm_sources") {
    // Allow simple lead-count-by-source questions even on non-Agency plans or custom date windows; gate ad spend/CPL by sources feature.
    if (windowInfo || (sourceFilter && !allowsFeature(actor, "sources"))) {
      const range = resolveRange(windowInfo, now, 30);
      const { rows: cntRows } = await pool.query(
        `SELECT coalesce(nullif(source, ''), '—') AS source, count(*)::int AS leads
           FROM leads WHERE ${Vis.leads("leads")} AND agency_id = $1 AND created_at >= $2 AND created_at < $3
          GROUP BY 1 ORDER BY 2 DESC, 1`,
        [actor.agency_id, range.since.toISOString(), range.until.toISOString()]
      );
      const total = cntRows.reduce((s, r) => s + Number(r.leads || 0), 0);
      // Managers on the plan also see what each source closed, from the same report the Sources screen shows.
      const report = allowsFeature(actor, "sources")
        ? await LeadSources.report(pool, actor, { from: range.since.toISOString(), to: range.until.toISOString(), now })
        : null;
      const dealsOf = new Map((report?.rows || []).map((r) => [r.source, r.deals]));
      const best = [...(report?.rows || [])].sort((a, b) => b.deals - a.deals || b.commission - a.commission || b.leads - a.leads)[0];
      const top = best?.deals
        ? (en ? `Best source: ${best.source} · ${best.deals} deal(s) from ${best.leads} lead(s)` : `أحسن مصدر: ${sourceName(best.source, en)} · ${best.deals} صفقة من ${best.leads} ليد`)
        : cntRows.length
          ? (en
            ? `Top source: ${cntRows[0].source} · ${cntRows[0].leads} of ${total} lead(s)${report ? " · no deals yet" : ""}`
            : `أكتر مصدر: ${sourceName(cntRows[0].source, en)} · ${cntRows[0].leads} من ${total} ليد${report ? " · لسه مفيش صفقات" : ""}`)
          : (en ? "No new leads in this period" : "مفيش ليدز جديدة في الفترة دي");
      const match = sourceFilter ? cntRows.find((r) => r.source.toLowerCase() === sourceFilter.toLowerCase()) : null;
      const focusN = match ? Number(match.leads) : 0;
      return {
        intent: "crm_sources",
        headline: sourceFilter
          ? (en ? `${focusN} lead(s) from ${sourceFilter} · ${range.labelEn}` : `${focusN} ليد من ${sourceName(sourceFilter, en)} · ${range.labelAr}`)
          : top,
        windowLabel: en ? range.labelEn : range.labelAr,
        cards: [
          {
            kind: "metric_row",
            items: sourceFilter
              ? [
                  { label: sourceName(sourceFilter, en), value: focusN, tone: focusN ? "ok" : "neutral" },
                  { label: en ? "All sources" : "كل المصادر", value: total, tone: "neutral" }
                ]
              : [{ label: en ? "Total leads" : "إجمالي الليدز", value: total, tone: "ok" }]
          },
          ...[Charts.shareCard({ title: en ? "Source mix" : "توزيع المصادر", parts: cntRows.slice(0, 6).map((r) => ({ key: r.source, label: sourceName(r.source, en), value: r.leads })), en })].filter(Boolean),
          ...(cntRows.length
            ? [{
                kind: "bar_breakdown",
                title: en ? "Leads by source" : "الليدز حسب المصدر",
                rows: cntRows.slice(0, 6).map((r) => ({
                  key: String(r.source), label: sourceName(r.source, en), count: Number(r.leads || 0),
                  ...(dealsOf.get(r.source) ? { valueLabel: en ? `${r.leads} leads · ${dealsOf.get(r.source)} deals` : `${r.leads} ليد · ${dealsOf.get(r.source)} صفقة` } : {})
                }))
              }]
            : [])
        ],
        actions: [],
        links: allowsFeature(actor, "sources") ? [{ label: en ? "Open Sources" : "افتح المصادر", screen: "Sources", params: dates(range) }] : [],
        aiUsed: false
      };
    }
    if (!allowsFeature(actor, "sources")) {
      return {
        intent: "clarify",
        headline: en ? "Marketing source analytics require the Agency plan." : "تحليل مصادر الليدز متاح في باقة الشركات.",
        windowLabel: en ? "Plan feature" : "الباقة",
        cards: [],
        actions: [],
        links: [{ label: en ? "View Plan" : "صفحة الباقة", screen: "Plan", params: {} }],
        aiUsed: false
      };
    }
    const [rep, channels] = await Promise.all([
      LeadSources.report(pool, actor, { now }),
      Intake.listForAgency(pool, actor.agency_id).catch(() => [])
    ]);
    const disconnected = channels.filter((c) => !c.revoked_at && c.status === "disconnected").length;
    const rows = rep?.rows || [];
    const hit = sourceFilter ? rows.find((r) => r.source.toLowerCase() === sourceFilter.toLowerCase()) : null;
    const headline = hit
      ? (en ? `${hit.leads} lead(s) from ${hit.source} this month (${hit.deals} deals)` : `${hit.leads} ليد من ${sourceName(hit.source, en)} الشهر ده (${hit.deals} صفقة)`)
      : disconnected
        ? (en ? `${disconnected} lead intake disconnected · ${rep?.totals?.leads || 0} leads this month` : `${disconnected} قناة استقبال مفصولة · ${rep?.totals?.leads || 0} ليد الشهر ده`)
        : (en ? `Lead sources · ${rep?.totals?.leads || 0} leads (${rep?.totals?.deals || 0} deals)` : `مصادر الليدز · ${rep?.totals?.leads || 0} ليد (${rep?.totals?.deals || 0} صفقة)`);
    return {
      intent: "crm_sources",
      headline,
      windowLabel: rep?.month || "",
      cards: [
        ...[Charts.shareCard({ title: en ? "Source mix" : "توزيع المصادر", parts: rows.slice(0, 6).map((r) => ({ key: String(r.source), label: sourceName(r.source, en), value: r.leads })), en, link: { screen: "Sources", params: {} } })].filter(Boolean),
        {
          kind: "bar_breakdown",
          title: en ? "By source" : "حسب المصدر",
          rows: (hit ? [hit, ...rows.filter((r) => r !== hit)] : rows).slice(0, 5).map((r) => ({
            key: String(r.source || "unknown"),
            label: sourceName(r.source, en),
            count: Number(r.leads || 0),
            valueLabel: `${r.leads} · ${r.deals}d`,
            commission: Number(r.commission || 0),
            spend: r.spend != null ? Number(r.spend) : null,
            won: Number(r.deals || 0)
          }))
        }
      ],
      actions: [],
      links: [{ label: en ? "Open Sources" : "افتح المصادر", screen: "Sources", params: {} }],
      aiUsed: false
    };
  }
  if (route === "crm_leases") {
    const days = leaseDays(Router.normalize(cleanText), now);
    const soon = await Leases.list(pool, actor, { soon: true, days, now }).catch(() => []);
    return {
      intent: "crm_leases",
      headline: !soon.length
        ? (en ? `No leases ending within ${days} days` : `مفيش عقود إيجار هتخلص خلال ${days} يوم`)
        : en ? `${soon.length} lease(s) ending within ${days} days` : `${soon.length} عقد إيجار هيخلص خلال ${days} يوم`,
      windowLabel: en ? `Next ${days} days` : `الـ${days} يوم الجاية`,
      cards: [
        {
          kind: "metric_row",
          items: [{ label: en ? "Ending soon" : "قربت تخلص", value: soon.length, tone: soon.length ? "warn" : "ok" }]
        }
      ],
      actions: [],
      links: [{ label: en ? "Open Leases" : "افتح الإيجارات", screen: "Leases", params: days === 90 ? { soon: true } : {} }],
      aiUsed: false
    };
  }

  // crm_brief: executive snapshot (windowed when user asks today / week / month); personal scope for Solo.
  const personal = !isManagerOrOwner(actor) || !hasMultiBrokerScope(actor);
  const range = resolveRange(windowInfo, now, 30);
  if (windowInfo) {
    const sumActivity = async (r) =>
      (await Dash.brokerActivity(pool, actor.agency_id, { since: r.since, until: r.until }))
        .filter((b) => b.active !== false && (!personal || b.id === actor.id))
        .reduce(
          (t, b) => ({ calls: t.calls + Number(b.calls || 0), viewings: t.viewings + Number(b.viewings || 0), updates: t.updates + Number(b.updates || 0), leads: t.leads + Number(b.leads || 0), deals: t.deals + Number(b.deals || 0) }),
          { calls: 0, viewings: 0, updates: 0, leads: 0, deals: 0 }
        );
    // "Today" is compared with yesterday up to the same hour, not with all of yesterday.
    const whole = prevRange(range);
    const prior = windowInfo.key === "today" ? { ...whole, until: new Date(now.getTime() - DAY_MS) } : whole;
    const prevAgg = await sumActivity(prior);
    const agg = await sumActivity(range);
    // Booked = viewings due in the window, open or completed since; done = brokerActivity's completed viewings.
    // A team lead's or broker's own day counts only their own bookings (the broker scope).
    const booked = await bookedViewingsCount(pool, isManagerOrOwner(actor) ? actor : { ...actor, role: "broker" }, range);
    const money = personal ? null : await Promise.all([range, prior].map((r) =>
      Deals.dealsSummary(pool, actor, { from: r.since, to: r.until, closedOnly: true })));
    const followUps = windowInfo.key === "today"
      ? (await Leads.listLeads(pool, actor, { countOnly: true, dueToday: true, ...(personal ? { brokerId: actor.id } : {}) }, { now })).total
      : null;
    return {
      intent: "crm_brief",
      headline: personal
        ? (en ? "Your activity" : "نشاطك")
        : (en ? `Agency activity: ${agg.deals} deals · ${booked} showings booked · ${agg.calls} calls` : `نشاط الشركة: ${agg.deals} صفقة · ${booked} معاينة محجوزة · ${agg.calls} مكالمة`),
      windowLabel: en ? range.labelEn : range.labelAr,
      cards: [
        {
          kind: "metric_row",
          comparisonLabel: `${comparisonDates(whole, en)}${windowInfo.key === "today" ? (en ? ", up to this hour" : " لحد نفس الساعة") : ""}`,
          items: [
            withDelta({ label: en ? "Calls" : "مكالمات", value: agg.calls, tone: "neutral" }, agg.calls, prevAgg.calls),
            // No delta: last window's bookings have since turned done/cancelled, so a comparison would mislead.
            { label: en ? "Showings booked" : "معاينات محجوزة", value: booked, tone: "neutral" },
            ...(followUps === null ? [] : [{ label: en ? "Follow-ups still open" : "متابعات لسه مفتوحة", value: followUps, tone: "neutral" }]),
            withDelta({ label: en ? "Showings done" : "معاينات تمت", value: agg.viewings, tone: "neutral" }, agg.viewings, prevAgg.viewings),
            withDelta({ label: en ? "Updates" : "تحديثات", value: agg.updates, tone: "ok" }, agg.updates, prevAgg.updates),
            withDelta({ label: en ? "New leads" : "ليدز جديدة", value: agg.leads, tone: "neutral" }, agg.leads, prevAgg.leads),
            withDelta({ label: en ? "Deals" : "صفقات", value: agg.deals, tone: agg.deals ? "ok" : "neutral" }, agg.deals, prevAgg.deals),
            ...(money ? [withDelta({ label: en ? "Deal commission" : "عمولة الصفقات", value: money[0].commissionTotal, unit: "EGP", tone: "neutral" }, money[0].commissionTotal, money[1].commissionTotal)] : [])
          ]
        }
      ],
      actions: [],
      links: [
        !isManagerOrOwner(actor)
          ? { label: en ? "My follow-ups" : "متابعاتي", screen: "LeadsList", params: { tab: "due_today", broker: actor.id } }
          : { label: personal ? (en ? "Open My Stats" : "افتح إحصائياتي") : (en ? "Open Dashboard" : "افتح لوحة الأداء"), screen: "Dashboard", params: dates(range) },
        ...(booked ? [{ label: en ? "Open Calendar" : "افتح التقويم", screen: "Calendar", params: windowInfo?.key === "tomorrow" ? { tomorrow: true } : {} }] : [])
      ],
      nextContext: { job: "brief", window: windowInfo || null },
      aiUsed: false
    };
  }
  const d = await Dash.agencyDashboard(pool, actor, { days: 30, now });
  return {
    intent: "crm_brief",
    headline: personal
      ? (en ? `Your stats · ${d.deals.n} deals · ${d.overdue || 0} overdue` : `ملخصك · ${d.deals.n} صفقة · ${d.overdue || 0} متأخرة`)
      : (en ? `Agency brief · ${d.deals.n} deals · ${d.waitingOver1h || 0} waiting > 1h` : `ملخص الشركة · ${d.deals.n} صفقة · ${d.waitingOver1h || 0} مستني > ساعة`),
    windowLabel: en ? "Last 30 days" : "آخر 30 يوم",
    cards: [
      {
        kind: "metric_row",
        items: [
          { label: en ? "New leads" : "ليدز جديدة", value: Number(d.leads || 0), tone: "neutral" },
          ...(personal ? [] : [{ label: en ? "Waiting > 1h" : "مستني > ساعة", value: Number(d.waitingOver1h || 0), tone: d.waitingOver1h ? "critical" : "ok" }]),
          { label: en ? "Overdue" : "متأخرة", value: Number(d.overdue || 0), tone: d.overdue ? "critical" : "ok" },
          { label: en ? "Deals" : "صفقات", value: Number(d.deals?.n || 0), tone: d.deals?.n ? "ok" : "neutral" }
        ]
      },
      ...[Charts.trendCard({ title: en ? "New leads per week" : "الليدز الجديدة كل أسبوع", points: (d.weekly || []).map((value, i) => ({ label: d.weeklyRanges?.[i]?.label || "", value })), en, link: { screen: "Dashboard", params: dates(range) } })].filter(Boolean)
    ],
    actions: [],
    links: [{ label: personal ? (en ? "Open My Stats" : "افتح إحصائياتي") : (en ? "Open Dashboard" : "افتح لوحة الأداء"), screen: "Dashboard", params: dates(range) }],
    nextContext: { job: "brief", window: windowInfo || null },
    aiUsed: false
  };
}

module.exports = { runExecutiveReport };
