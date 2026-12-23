// services/coldCallResults.js — Cold-call Results for one sheet or run, run comparisons, outcome drill-down,
// and the Home cards. One aggregation feeds the web page, the app, Home and Ask. Owners and managers only,
// except the broker's own due-call count. Results never carry client names or phones; the drill-down does
// (it is the authorized row list).
"use strict";

const { isManager } = require("../lib/authz");
const Vis = require("../lib/visibility");
const DealCounted = require("../lib/dealCounted");

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** A dial with a result. */
const CALL_KINDS = ["no_answer", "call_back", "not_interested", "wrong_number", "do_not_contact"];
/** Talked to the person: an explicit decline counts as reached; no answer and wrong number do not. */
const REACHED_KINDS = ["call_back", "not_interested", "do_not_contact", "lead_created", "lead_linked", "owner_created", "owner_linked"];
const CONTACT_KINDS = [...CALL_KINDS, "lead_created", "lead_linked", "owner_created", "owner_linked"];
const OUTCOME_KINDS = [...CONTACT_KINDS, "unit_created"];
/** A row still worth dialling at run start: the run's comparable cohort. */
const ELIGIBLE_SQL = `r.status NOT IN ('converted', 'existing_lead', 'need_unit', 'unit_collected', 'do_not_contact', 'removed', 'wrong_number')`;
const STALLED_DAYS = 2;

const pct = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);

/** The runs a result covers: one run of the sheet, or all of them. */
async function runsOf(pool, actor, sheetId, runId) {
  const { rows } = await pool.query(
    `SELECT r.id, r.started_at, r.closed_at, r.eligible_rows, r.results_at_close, c.name AS campaign_name
       FROM cold_call_runs r JOIN cold_call_campaigns c ON c.agency_id = r.agency_id AND c.id = r.campaign_id
      WHERE r.agency_id = $1 AND r.sheet_id = $2 AND ($3::uuid IS NULL OR r.id = $3::uuid)
      ORDER BY r.started_at DESC`,
    [actor.agency_id, sheetId, runId]
  );
  return rows;
}

/** Event figures over the given runs and dates; `after` keeps only events after that time (late outcomes). */
async function eventFigures(db, agencyId, runIds, { from = null, to = null, after = null } = {}) {
  const { rows: [f] } = await db.query(
    `WITH e AS (
       SELECT * FROM cold_call_run_events
        WHERE agency_id = $1 AND run_id = ANY($2::uuid[])
          AND ($3::timestamptz IS NULL OR occurred_at >= $3) AND ($4::timestamptz IS NULL OR occurred_at < $4)
          AND ($5::timestamptz IS NULL OR occurred_at > $5)
     )
     SELECT
       (SELECT count(*) FROM e WHERE kind = ANY($6::text[]))::int AS attempts,
       (SELECT count(DISTINCT row_id) FROM e WHERE kind = ANY($7::text[]))::int AS attempted,
       (SELECT count(DISTINCT row_id) FROM e WHERE kind = ANY($8::text[]))::int AS reached,
       (SELECT max(occurred_at) FROM e WHERE kind = ANY($6::text[])) AS last_call,
       COALESCE((SELECT jsonb_object_agg(kind, n) FROM (SELECT kind, count(*)::int AS n FROM e GROUP BY kind) k), '{}'::jsonb) AS outcomes,
       COALESCE((SELECT jsonb_agg(x ORDER BY x.attempts DESC, x.name) FROM (
          SELECT e.broker_id AS id, b.name,
                 count(*) FILTER (WHERE e.kind = ANY($6::text[]))::int AS attempts,
                 count(DISTINCT e.row_id) FILTER (WHERE e.kind = ANY($8::text[]))::int AS reached,
                 count(*) FILTER (WHERE e.kind = 'lead_created')::int AS leads,
                 count(*) FILTER (WHERE e.kind = 'owner_created')::int AS owners,
                 count(*) FILTER (WHERE e.kind = 'unit_created')::int AS units
            FROM e LEFT JOIN brokers b ON b.id = e.broker_id AND b.agency_id = e.agency_id
           GROUP BY e.broker_id, b.name) x), '[]'::jsonb) AS callers,
       COALESCE((SELECT jsonb_agg(d ORDER BY d.day) FROM (
          SELECT (occurred_at AT TIME ZONE 'Africa/Cairo')::date::text AS day, count(*)::int AS attempts
            FROM e WHERE kind = ANY($6::text[]) GROUP BY 1) d), '[]'::jsonb) AS trend`,
    [agencyId, runIds, from, to, after, CALL_KINDS, CONTACT_KINDS, REACHED_KINDS]
  );
  const o = f.outcomes || {};
  return {
    attempts: f.attempts,
    attempted: f.attempted,
    reached: f.reached,
    reachRate: pct(f.reached, f.attempted),
    lastCall: f.last_call,
    outcomes: Object.fromEntries(OUTCOME_KINDS.map((k) => [k, o[k] || 0])),
    newLeads: o.lead_created || 0,
    existingLeads: o.lead_linked || 0,
    ownersAdded: o.owner_created || 0,
    existingOwners: o.owner_linked || 0,
    unitsCreated: o.unit_created || 0,
    callers: f.callers,
    trend: f.trend
  };
}

/**
 * What leads from these runs did next: viewings booked and deals signed after the lead came from the call, and the
 * agency's commission on those deals (Deals v2 basis: commission total minus the outside broker's share).
 * Viewings and deals are counted on their own, so several viewings never multiply a deal. Hidden leads stay hidden.
 */
async function downstream(db, agencyId, runIds, { from = null, to = null } = {}) {
  const { rows: [d] } = await db.query(
    `WITH src AS (
       SELECT r.converted_lead_id AS lead_id, min(e.occurred_at) AS at
         FROM cold_call_run_events e
         JOIN cold_call_rows r ON r.agency_id = e.agency_id AND r.id = e.row_id
         JOIN leads l ON l.id = r.converted_lead_id AND l.agency_id = r.agency_id AND ${Vis.leads("l")}
        WHERE e.agency_id = $1 AND e.run_id = ANY($2::uuid[]) AND e.kind IN ('lead_created', 'lead_linked')
          AND ($3::timestamptz IS NULL OR e.occurred_at >= $3) AND ($4::timestamptz IS NULL OR e.occurred_at < $4)
        GROUP BY r.converted_lead_id
     ), v AS (
       SELECT DISTINCT v.id, v.lead_id FROM viewings v JOIN src ON src.lead_id = v.lead_id
        WHERE v.agency_id = $1 AND v.status <> 'cancelled' AND v.created_at >= src.at
     ), dl AS (
       SELECT DISTINCT d.id, d.commission_total - d.external_share AS agency_share
         FROM deals d JOIN src ON src.lead_id = d.lead_id
        WHERE d.agency_id = $1 AND ${DealCounted.counted("d")} AND ${DealCounted.countedAt("d")} >= src.at
     )
     SELECT (SELECT count(*) FROM src)::int AS leads,
            (SELECT count(DISTINCT lead_id) FROM v)::int AS leads_with_viewing,
            (SELECT count(*) FROM v)::int AS viewings,
            (SELECT count(*) FROM dl)::int AS deals,
            (SELECT COALESCE(sum(agency_share), 0) FROM dl)::bigint AS commission`,
    [agencyId, runIds, from, to]
  );
  return { leads: d.leads, leadsWithViewing: d.leads_with_viewing, viewings: d.viewings, deals: d.deals, commission: Number(d.commission) };
}

/** Live state of the sheet's rows now (not tied to a run). */
async function sheetState(db, agencyId, sheetId, now) {
  const { rows: [s] } = await db.query(
    `SELECT count(*) FILTER (WHERE r.assigned_broker_id IS NULL AND ${ELIGIBLE_SQL})::int AS unassigned,
            count(*) FILTER (WHERE r.status = 'call_back' AND r.callback_at > $3)::int AS active_callbacks,
            count(*) FILTER (WHERE r.status = 'call_back' AND r.callback_at <= $3)::int AS overdue_callbacks,
            count(*) FILTER (WHERE r.status = 'need_unit')::int AS pending_units,
            count(*) FILTER (WHERE ${ELIGIBLE_SQL})::int AS eligible_now
       FROM cold_call_rows r WHERE r.agency_id = $1 AND r.sheet_id = $2`,
    [agencyId, sheetId, now.toISOString()]
  );
  return s;
}

/**
 * Results for a sheet (all runs) or one run, optionally within dates. A closed run also returns its results at
 * close and the late outcomes logged after it closed.
 */
async function results(pool, actor, sheetId, { runId = null, from = null, to = null, now = new Date() } = {}) {
  if (!isManager(actor)) return { error: "forbidden" };
  if (!UUID.test(String(sheetId || "")) || (runId && !UUID.test(String(runId)))) return { error: "not_found" };
  const { rows: [sheet] } = await pool.query("SELECT id, title, status FROM cold_call_sheets WHERE agency_id = $1 AND id = $2", [actor.agency_id, sheetId]);
  if (!sheet) return { error: "not_found" };
  const runs = await runsOf(pool, actor, sheetId, runId);
  if (runId && !runs.length) return { error: "not_found" };
  const ids = runs.map((r) => r.id);
  const [figures, state, later] = await Promise.all([
    eventFigures(pool, actor.agency_id, ids, { from, to }),
    sheetState(pool, actor.agency_id, sheetId, now),
    downstream(pool, actor.agency_id, ids, { from, to })
  ]);
  const run = runId ? runs[0] : null;
  // Coverage is against the cohort frozen at run start; for a whole sheet, against the rows still callable now.
  const eligible = run ? run.eligible_rows ?? state.eligible_now : state.eligible_now;
  const out = {
    sheet: { id: sheet.id, title: sheet.title, status: sheet.status },
    run: run ? { id: run.id, campaign_name: run.campaign_name, started_at: run.started_at, closed_at: run.closed_at } : null,
    runs: runs.map((r) => ({ id: r.id, campaign_name: r.campaign_name, started_at: r.started_at, closed_at: r.closed_at })),
    // shortcut: rows converted or removed after being called leave the live cohort, so the base is never below attempted; upgrade to a frozen per-row cohort if exact rates are needed.
    eligible: Math.max(eligible ?? 0, figures.attempted),
    coverage: pct(figures.attempted, Math.max(eligible ?? 0, figures.attempted)),
    ...figures,
    unassigned: state.unassigned,
    activeCallbacks: state.active_callbacks,
    overdueCallbacks: state.overdue_callbacks,
    pendingUnits: state.pending_units,
    downstream: later
  };
  if (run?.closed_at) {
    out.atClose = run.results_at_close || null;
    out.late = await eventFigures(pool, actor.agency_id, ids, { after: run.closed_at });
  }
  return out;
}

/** The figures frozen into a run when it closes (results at close). */
async function snapshot(db, agencyId, runId) {
  const f = await eventFigures(db, agencyId, [runId]);
  return { attempts: f.attempts, attempted: f.attempted, reached: f.reached, reachRate: f.reachRate, outcomes: f.outcomes };
}

/** Eligible cohort size when a run starts. */
async function eligibleCount(db, agencyId, sheetId) {
  const { rows: [c] } = await db.query(
    `SELECT count(*)::int AS n FROM cold_call_rows r WHERE r.agency_id = $1 AND r.sheet_id = $2 AND ${ELIGIBLE_SQL}`,
    [agencyId, sheetId]
  );
  return c.n;
}

/**
 * Side-by-side runs of one sheet over equivalent periods: each run's first N days, N being the shortest run so far
 * (an open run counts up to now).
 */
async function compareRuns(pool, actor, sheetId, { now = new Date() } = {}) {
  if (!isManager(actor)) return { error: "forbidden" };
  if (!UUID.test(String(sheetId || ""))) return { error: "not_found" };
  const runs = (await runsOf(pool, actor, sheetId, null)).slice(0, 6);
  if (!runs.length) return { days: 0, runs: [] };
  const lengthMs = (r) => (r.closed_at ? new Date(r.closed_at) : now) - new Date(r.started_at);
  const days = Math.max(1, Math.ceil(Math.min(...runs.map(lengthMs)) / 86400000));
  const rows = [];
  for (const r of runs) {
    const end = new Date(new Date(r.started_at).getTime() + days * 86400000);
    const f = await eventFigures(pool, actor.agency_id, [r.id], { to: end.toISOString() });
    rows.push({
      id: r.id, campaign_name: r.campaign_name, started_at: r.started_at, closed_at: r.closed_at,
      eligible: Math.max(r.eligible_rows ?? 0, f.attempted), attempted: f.attempted, reached: f.reached, reachRate: f.reachRate,
      coverage: pct(f.attempted, Math.max(r.eligible_rows ?? 0, f.attempted)), newLeads: f.newLeads, ownersAdded: f.ownersAdded, unitsCreated: f.unitsCreated
    });
  }
  return { days, runs: rows };
}

/** Rows behind one outcome total, with who logged it and when (not who owns the row now). */
async function outcomeRows(pool, actor, sheetId, { kind, runId = null, from = null, to = null, limit = 100 } = {}) {
  if (!isManager(actor)) return { error: "forbidden" };
  if (!OUTCOME_KINDS.includes(kind)) return { error: "status" };
  if (!UUID.test(String(sheetId || "")) || (runId && !UUID.test(String(runId)))) return { error: "not_found" };
  const ids = (await runsOf(pool, actor, sheetId, runId)).map((r) => r.id);
  const { rows } = await pool.query(
    `SELECT e.id, e.occurred_at, e.row_id, r.row_num, r.name, r.phone_e164, r.status, b.name AS logged_by, a.name AS assignee_name
       FROM cold_call_run_events e
       JOIN cold_call_rows r ON r.agency_id = e.agency_id AND r.id = e.row_id
       LEFT JOIN brokers b ON b.id = e.broker_id AND b.agency_id = e.agency_id
       LEFT JOIN brokers a ON a.id = r.assigned_broker_id AND a.agency_id = r.agency_id
      WHERE e.agency_id = $1 AND e.run_id = ANY($2::uuid[]) AND e.kind = $3
        AND ($4::timestamptz IS NULL OR e.occurred_at >= $4) AND ($5::timestamptz IS NULL OR e.occurred_at < $5)
      ORDER BY e.occurred_at DESC LIMIT $6`,
    [actor.agency_id, ids, kind, from, to, Math.min(Math.max(1, Number(limit) || 100), 200)]
  );
  // Callers and the total come from every matching event, not the capped list, so the drill-down matches the tile.
  const { rows: byCaller } = await pool.query(
    `SELECT COALESCE(b.name, '—') AS name, count(*)::int AS count
       FROM cold_call_run_events e
       JOIN cold_call_rows r ON r.agency_id = e.agency_id AND r.id = e.row_id
       LEFT JOIN brokers b ON b.id = e.broker_id AND b.agency_id = e.agency_id
      WHERE e.agency_id = $1 AND e.run_id = ANY($2::uuid[]) AND e.kind = $3
        AND ($4::timestamptz IS NULL OR e.occurred_at >= $4) AND ($5::timestamptz IS NULL OR e.occurred_at < $5)
      GROUP BY 1 ORDER BY 2 DESC, 1`,
    [actor.agency_id, ids, kind, from, to]
  );
  const total = byCaller.reduce((n, c) => n + c.count, 0);
  return { kind, rows, callers: byCaller, total, more: total > rows.length };
}

/** Home for a caller: how many of their rows are due now across active sheets (same rules as the queue). */
async function dueCallsFor(pool, viewer, now = new Date()) {
  const { nextRow } = require("./coldCalls");
  const queue = await nextRow(pool, viewer, null, { now, countOnly: true });
  // Kept while rows are still uncalled, so Home can show progress on a day with nothing due.
  if (!queue.due && !queue.remaining) return null;
  return { due: queue.due, sheetId: queue.nextSheetId, done: queue.worked, remaining: queue.remaining };
}

/** Home for owners and managers: each open run with attempted/eligible, results and overdue or stalled flags. */
async function campaignCards(pool, viewer, now = new Date()) {
  if (!isManager(viewer)) return null;
  const { rows } = await pool.query(
    `SELECT r.id, r.sheet_id, r.started_at, r.eligible_rows, c.name AS campaign_name, s.title AS sheet_title,
            (SELECT max(occurred_at) FROM cold_call_run_events e WHERE e.agency_id = r.agency_id AND e.run_id = r.id) AS last_event,
            (SELECT count(*)::int FROM cold_call_rows x WHERE x.agency_id = r.agency_id AND x.sheet_id = r.sheet_id
               AND x.status = 'call_back' AND x.callback_at <= $2) AS overdue
       FROM cold_call_runs r
       JOIN cold_call_campaigns c ON c.agency_id = r.agency_id AND c.id = r.campaign_id
       JOIN cold_call_sheets s ON s.agency_id = r.agency_id AND s.id = r.sheet_id
      WHERE r.agency_id = $1 AND r.closed_at IS NULL
      ORDER BY r.started_at DESC LIMIT 5`,
    [viewer.agency_id, now.toISOString()]
  );
  if (!rows.length) return null;
  const stalledBefore = now.getTime() - STALLED_DAYS * 86400000;
  const cards = [];
  for (const r of rows) {
    const f = await eventFigures(pool, viewer.agency_id, [r.id]);
    cards.push({
      runId: r.id, sheetId: r.sheet_id, campaign: r.campaign_name, sheet: r.sheet_title,
      attempted: f.attempted, eligible: r.eligible_rows, newLeads: f.newLeads, ownersAdded: f.ownersAdded, unitsCreated: f.unitsCreated,
      overdue: r.overdue,
      stalled: new Date(r.last_event || r.started_at).getTime() < stalledBefore
    });
  }
  return cards;
}

/** A cold-call campaign question: progress, results, who called, or a comparison. */
const CAMPAIGN_Q = /(cold ?calls?|campaigns?|calling|حمل[هة]|الحملات|حملات|مكالمات بارد[هة]|المكالمات البارد[هة]|الكول كول)/;
const AD_Q = /(\bads?\b|advert|facebook|instagram|اعلان|إعلان|فيسبوك|انستجرام)/;
const COMPARE_Q = /(compare|comparison|vs\b|versus|قارن|مقارن[هة]|احسن حمل[هة])/;

/**
 * Ask: answers campaign questions from the same Results data, for owners and managers. Resolves the run from the
 * campaign name in the question (or the only open run); several matches get dated choices. Returns null when the
 * question is not about campaigns, so the rest of Ask handles it.
 */
async function askCampaign(pool, actor, text, { en = false, now = new Date() } = {}) {
  const q = String(text || "").toLowerCase();
  // Ad campaigns (the Ads feature) are a different question.
  if (!CAMPAIGN_Q.test(q) || AD_Q.test(q)) return null;
  const base = { modeUsed: "auto", windowLabel: "", actions: [], aiUsed: false };
  if (!isManager(actor)) {
    return { ...base, intent: "clarify", headline: en ? "Campaign results are for owners and managers. Your due calls are on Home." : "نتايج الحملات للمالك والمديرين. هتلاقي المكالمات اللي جه وقتها في الرئيسية.", cards: [], links: [] };
  }
  const { rows: runs } = await pool.query(
    `SELECT r.id, r.sheet_id, r.started_at, r.closed_at, c.name AS campaign_name, s.title AS sheet_title
       FROM cold_call_runs r
       JOIN cold_call_campaigns c ON c.agency_id = r.agency_id AND c.id = r.campaign_id
       JOIN cold_call_sheets s ON s.agency_id = r.agency_id AND s.id = r.sheet_id
      WHERE r.agency_id = $1 ORDER BY r.started_at DESC LIMIT 200`,
    [actor.agency_id]
  );
  const day = (d) => new Intl.DateTimeFormat(en ? "en-GB" : "ar-EG-u-nu-latn", { timeZone: "Africa/Cairo", dateStyle: "medium" }).format(new Date(d));
  const link = (r) => ({ label: `${r.campaign_name} · ${r.sheet_title} · ${day(r.started_at)}`, screen: "ColdCallSheet", params: { id: r.sheet_id, title: r.sheet_title }, url: `/app/cold-calls/${r.sheet_id}/results?run=${r.id}` });
  if (!runs.length) return { ...base, intent: "crm_cold_calls", headline: en ? "No campaigns yet. Start one from a cold-call sheet." : "لسه مفيش حملات. ابدأ واحدة من شيت مكالمات.", cards: [], links: [{ label: en ? "Cold calls" : "المكالمات الباردة", screen: "ColdCalls", params: {}, url: "/app/cold-calls" }] };
  // The campaign or sheet the question names (longest name first, so "Mivida Oct" beats "Mivida").
  const named = [...new Set(runs.flatMap((r) => [r.campaign_name, r.sheet_title]))]
    .filter((n) => n && n.length >= 3 && q.includes(n.toLowerCase()))
    .sort((a, b) => b.length - a.length)[0];
  let pick = named ? runs.filter((r) => r.campaign_name === named || r.sheet_title === named) : runs.filter((r) => !r.closed_at);
  if (!pick.length) pick = runs.slice(0, 1);
  const compare = COMPARE_Q.test(q);
  // One sheet at a time: several sheets (or several runs without "compare") ask which one, with dates.
  const sheets = [...new Set(pick.map((r) => r.sheet_id))];
  if (sheets.length > 1 || (!compare && pick.length > 1 && !pick.some((r) => !r.closed_at))) {
    return { ...base, intent: "disambiguate", headline: en ? "Which campaign do you mean?" : "تقصد أنهي حملة؟", cards: [], links: pick.slice(0, 6).map(link) };
  }
  const run = pick.find((r) => !r.closed_at) || pick[0];
  if (compare) {
    const cmp = await compareRuns(pool, actor, run.sheet_id, { now });
    return {
      ...base, intent: "crm_cold_calls",
      headline: en ? `${run.sheet_title}: runs compared` : `${run.sheet_title}: مقارنة الحملات`,
      windowLabel: en ? `First ${cmp.days} day(s) of each run` : `أول ${cmp.days} يوم من كل حملة`,
      cards: [{ kind: "bar_breakdown", title: en ? "Contacts reached" : "اللي ردوا", rows: cmp.runs.map((r) => ({ key: r.id, label: `${r.campaign_name} · ${day(r.started_at)}`, count: r.reached, valueLabel: `${r.reached} / ${r.attempted}${r.reachRate == null ? "" : ` (${r.reachRate}%)`}` })) },
        { kind: "metric_row", items: cmp.runs.map((r) => ({ label: `${r.campaign_name} · ${day(r.started_at)}`, value: en ? `${r.newLeads} leads · ${r.ownersAdded} owners · ${r.unitsCreated} units` : `${r.newLeads} ليد · ${r.ownersAdded} مالك · ${r.unitsCreated} وحدة` })) }],
      links: [link(run)]
    };
  }
  const r = await results(pool, actor, run.sheet_id, { runId: run.id, now });
  const items = [
    { label: en ? "Contacts attempted" : "اتكلموا", value: `${r.attempted}${r.eligible != null ? ` / ${r.eligible}` : ""}${r.coverage == null ? "" : ` (${r.coverage}%)`}` },
    { label: en ? "Reached" : "ردوا", value: r.reachRate == null ? `${r.reached}` : `${r.reached} (${r.reachRate}%)` },
    { label: en ? "New leads" : "ليدز جديدة", value: r.newLeads },
    { label: en ? "Owners added" : "مُلّاك جدد", value: r.ownersAdded },
    { label: en ? "Units created" : "وحدات", value: r.unitsCreated },
    { label: en ? "Overdue callbacks" : "معاودات متأخرة", value: r.overdueCallbacks, tone: r.overdueCallbacks ? "warn" : "neutral" }
  ];
  return {
    ...base, intent: "crm_cold_calls",
    headline: `${run.campaign_name} · ${run.sheet_title}`,
    windowLabel: `${day(run.started_at)}${run.closed_at ? ` – ${day(run.closed_at)}` : en ? " – now" : " – لحد دلوقتي"}`,
    cards: [{ kind: "metric_row", items },
      ...(r.callers.length ? [{ kind: "bar_breakdown", title: en ? "Who called" : "مين اتصل", rows: r.callers.map((c) => ({ key: c.id || "none", label: c.name || "—", count: c.attempts, valueLabel: en ? `${c.attempts} calls · ${c.reached} reached · ${c.leads} leads` : `${c.attempts} مكالمة · ${c.reached} ردوا · ${c.leads} ليد` })) }] : [])],
    links: [link(run)]
  };
}

module.exports = { askCampaign, CALL_KINDS, REACHED_KINDS, OUTCOME_KINDS, results, snapshot, eligibleCount, compareRuns, outcomeRows, dueCallsFor, campaignCards };
