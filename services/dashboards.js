// services/dashboards.js — Numbers for the agency dashboard and leaderboard (7.2, managers) and the owner's tracking
// dashboard (5.4, the product owner only). Read-only aggregate queries; the agency view never leaves its agency, and
// neither view returns a client's name or phone. Both share brokerActivity(), the per-broker figures for a period.
"use strict";

const Stages = require("../domain/leadStages");
const Discipline = require("../domain/discipline");
const { MANAGER_ROLES } = require("../lib/authz");
const { getConfig } = require("../config");
const Vis = require("../lib/visibility");
const Leads = require("./leads");
const DealCounted = require("../lib/dealCounted");
const { notTest } = require("../lib/testAgencies");

const PERIODS = [1, 7, 30, 90, 365];
const DAY = 24 * 3600 * 1000;
const { resolveInterval, addCairoDaysYmd, MAX_FILTER_DAYS } = require("../domain/assistantRouter");

const isManager = (b) => MANAGER_ROLES.includes(String(b?.role || "").toLowerCase());

/** The product owner: a broker whose id is listed in OWNER_BROKER_IDS. Nobody else, managers included. */
function isOwner(broker, config = getConfig()) {
  return require("../lib/authz").isCrmOwner(broker, config);
}

/** The platform owner's broker ids, passed as ONE bound uuid[] parameter (never put ids into SQL text). */
const ownerIds = (config = getConfig()) => config.owner?.brokerIds || [];
/** operation_logs rows that mean a person used the app: a broker, success, not the owner's own admin actions. `p` = the $n of ownerIds(). */
const activeLog = (alias, p) => {
  const a = alias ? `${alias}.` : "";
  return `${a}broker_id IS NOT NULL AND ${a}status = 'success' AND ${a}operation_type NOT LIKE 'owner\\_%' AND NOT (${a}broker_id = ANY(${p}::uuid[]))`;
};

const periodOf = (days) => (PERIODS.includes(Number(days)) ? Number(days) : 30);

/** Previous comparison window for [since, until): for "today so far" (days=1, no custom dates) compares against yesterday's equivalent elapsed Cairo period. */
function previousInterval({ days = 30, from = null, to = null, since, until, now = new Date() }) {
  const period = periodOf(days);
  const span = Math.max(0, until.getTime() - since.getTime());
  if (!from && !to && period === 1) {
    const prevSince = Stages.cairoDayAt(now, -1, 0);
    const prevUntil = new Date(Math.min(prevSince.getTime() + span, since.getTime()));
    return { prevSince, prevUntil };
  }
  return { prevSince: new Date(since.getTime() - span), prevUntil: since };
}

/**
 * Per-broker figures for one agency over [since, until): leads assigned, contacted, moved forward, viewings, deals,
 * commission share (deal_splits), units added, and the median minutes from a new lead to its first contact.
 * The agency's filter is on every query.
 */
async function brokerActivity(pool, agencyId, { since, until = new Date() }) {
  const args = [agencyId, since.toISOString(), until.toISOString()];
  const { rows: brokers } = await pool.query(
    "SELECT id, name, role, is_active, (telegram_chat_id IS NOT NULL) AS telegram_linked FROM brokers WHERE agency_id = $1 ORDER BY name",
    [agencyId]
  );
  const per = new Map(
    brokers.map((b) => [
      b.id,
      {
        id: b.id,
        name: b.name,
        role: b.role,
        active: b.is_active,
        leads: 0,
        contacted: 0,
        calls: 0,
        forward: 0,
        viewings: 0,
        deals: 0,
        value: 0,
        commission: 0,
        units: 0,
        responseMin: null,
        open: 0,
        updates: 0,
        updates48h: 0,
        activeDays: 0,
        lastUpdateAt: null,
        noNextStep: 0,
        staleOpen: 0,
        missed: 0,
        onTimePct: null,
        telegramLinked: Boolean(b.telegram_linked),
        discipline: "consistent"
      }
    ])
  );
  const put = (rows, field, key = "n") => {
    for (const r of rows) if (per.has(r.broker_id)) per.get(r.broker_id)[field] = Number(r[key]) || 0;
  };
  put(
    (await pool.query(`SELECT assigned_broker_id AS broker_id, count(*)::int AS n FROM leads WHERE ${Vis.leads("leads")} AND agency_id = $1 AND created_at >= $2 AND created_at < $3 GROUP BY 1`, args)).rows,
    "leads"
  );
  const staleCut = new Date(until.getTime() - 48 * 3600 * 1000).toISOString();
  const { rows: openRows } = await pool.query(
    `SELECT assigned_broker_id AS broker_id,
            count(*)::int AS open,
            count(*) FILTER (WHERE stage NOT IN ${Stages.CLOSED_SQL} AND follow_up_status IS DISTINCT FROM 'open')::int AS no_next_step,
            count(*) FILTER (WHERE (stage <> 'new' OR last_contact_at IS NOT NULL OR last_call_outcome IS NOT NULL) AND coalesce(last_activity_at, updated_at, created_at) < $2)::int AS stale_open
       FROM leads WHERE ${Vis.leads("leads")} AND agency_id = $1 AND stage NOT IN ${Stages.CLOSED_SQL} GROUP BY 1`,
    [agencyId, staleCut]
  );
  for (const r of openRows) {
    const b = per.get(r.broker_id);
    if (!b) continue;
    b.open = Number(r.open) || 0;
    b.noNextStep = Number(r.no_next_step) || 0;
    b.staleOpen = Number(r.stale_open) || 0;
  }
  const { rows: events } = await pool.query(
    `SELECT COALESCE((data->>'credit')::uuid, broker_id) AS broker_id, kind, data->>'to' AS to_stage, data->>'kind' AS fu_kind, count(*)::int AS n FROM lead_events
      WHERE agency_id = $1 AND created_at >= $2 AND created_at < $3 AND undone_at IS NULL AND kind IN ('contacted', 'stage', 'follow_up_done') AND data->>'came' IS DISTINCT FROM 'false'
      GROUP BY 1, 2, 3, 4`,
    args
  );
  const forward = new Set(["contacted", "interested", "viewing", "negotiation", "won"]);
  for (const e of events) {
    const b = per.get(e.broker_id);
    if (!b) continue;
    if (e.kind === "contacted") {
      b.contacted += e.n;
      b.calls += e.n;
    } else if (e.kind === "follow_up_done") {
      if (e.fu_kind === "viewing") b.viewings += e.n;
      else b.calls += e.n;
    } else if (forward.has(e.to_stage)) {
      b.forward += e.n;
    }
  }
  const { rows: updRows } = await pool.query(
    `SELECT broker_id,
            count(*) FILTER (WHERE created_at >= $2)::int AS period_updates,
            count(*) FILTER (WHERE created_at >= $4)::int AS updates_48h,
            count(DISTINCT to_char(created_at AT TIME ZONE 'Africa/Cairo', 'YYYY-MM-DD')) FILTER (WHERE created_at >= $2)::int AS active_days,
            max(created_at) AS last_update_at
       FROM lead_events
      WHERE agency_id = $1 AND broker_id IS NOT NULL AND undone_at IS NULL AND created_at < $3
        AND created_at >= LEAST($2::timestamptz, $4::timestamptz)
        AND kind = ANY($5::text[])
      GROUP BY 1`,
    [agencyId, since.toISOString(), until.toISOString(), staleCut, Discipline.UPDATE_EVENT_KINDS]
  );
  // The window holds every count; only "last update" may be older than it, and only for brokers with nothing inside it.
  const quiet = [...per.keys()].filter((id) => !updRows.some((r) => r.broker_id === id));
  const { rows: olderRows } = quiet.length
    ? await pool.query(
        `SELECT broker_id, max(created_at) AS last_update_at FROM lead_events
          WHERE agency_id = $1 AND broker_id = ANY($2::uuid[]) AND undone_at IS NULL AND created_at < $3 AND kind = ANY($4::text[]) GROUP BY 1`,
        [agencyId, quiet, until.toISOString(), Discipline.UPDATE_EVENT_KINDS]
      )
    : { rows: [] };
  updRows.push(...olderRows.map((r) => ({ ...r, period_updates: 0, updates_48h: 0, active_days: 0 })));
  for (const r of updRows) {
    const b = per.get(r.broker_id);
    if (!b) continue;
    b.updates = Number(r.period_updates) || 0;
    b.updates48h = Number(r.updates_48h) || 0;
    b.activeDays = Number(r.active_days) || 0;
    b.lastUpdateAt = r.last_update_at ? new Date(r.last_update_at).toISOString() : null;
  }
  put(
    (
      await pool.query(
        `SELECT s.broker_id, count(DISTINCT d.id) FILTER (WHERE d.closing_broker_id = s.broker_id)::int AS n, coalesce(sum(s.amount), 0)::bigint AS commission
           FROM deals d JOIN deal_splits s ON s.deal_id = d.id AND s.agency_id = d.agency_id
           LEFT JOIN leads l ON l.id = d.lead_id AND l.agency_id = d.agency_id
          WHERE ${Vis.leads("l")} AND d.agency_id = $1 AND ${DealCounted.countedIn("d", "$2", "$3")} GROUP BY 1`,
        args
      )
    ).rows,
    "deals"
  );
  // Deal value (EGP): the price of each deal the broker is on, once per deal, over the same deals as the count.
  put(
    (
      await pool.query(
        `SELECT d.closing_broker_id AS broker_id, coalesce(sum(d.price), 0)::bigint AS value
           FROM deals d LEFT JOIN leads l ON l.id = d.lead_id AND l.agency_id = d.agency_id
          WHERE ${Vis.leads("l")} AND d.agency_id = $1 AND ${DealCounted.countedIn("d", "$2", "$3")} GROUP BY 1`,
        args
      )
    ).rows,
    "value",
    "value"
  );
  put(
    (
      await pool.query(
        `SELECT s.broker_id, coalesce(sum(s.amount), 0)::bigint AS commission
           FROM deals d JOIN deal_splits s ON s.deal_id = d.id AND s.agency_id = d.agency_id
           LEFT JOIN leads l ON l.id = d.lead_id AND l.agency_id = d.agency_id
          WHERE ${Vis.leads("l")} AND d.agency_id = $1 AND ${DealCounted.countedIn("d", "$2", "$3")} GROUP BY 1`,
        args
      )
    ).rows,
    "commission",
    "commission"
  );
  put(
    (await pool.query(`SELECT broker_id, count(*)::int AS n FROM listings WHERE ${Vis.units("listings")} AND agency_id = $1 AND created_at >= $2 AND created_at < $3 GROUP BY 1`, args)).rows,
    "units"
  );
  // Response time: a lead's first "contacted" event (or its last_contact_at) after it arrived, per assigned broker.
  const { rows: resp } = await pool.query(
    `SELECT l.assigned_broker_id AS broker_id,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (coalesce(fc.at, l.last_contact_at) - l.created_at)) / 60) AS m
       FROM leads l
       LEFT JOIN LATERAL (SELECT min(e.created_at) AS at FROM lead_events e
                           WHERE e.lead_id = l.id AND e.agency_id = l.agency_id AND e.kind = 'contacted' AND e.undone_at IS NULL) fc ON true
      WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND l.created_at >= $2 AND l.created_at < $3 AND coalesce(fc.at, l.last_contact_at) >= l.created_at
      GROUP BY 1`,
    args
  );
  for (const r of resp) if (per.has(r.broker_id) && r.m !== null) per.get(r.broker_id).responseMin = Math.round(Number(r.m));
  const sla = await require("./leadRules").speedToLead(pool, agencyId, { since, until }).catch(() => new Map());
  for (const b of per.values()) {
    const s = sla.get(b.id);
    const responded = s ? Number(s.responded) || 0 : 0;
    if (s) {
      b.missed = Number(s.missed) || 0;
      b.onTimePct = responded > 0 ? Math.round(((Number(s.on_time) || 0) * 100) / responded) : null;
    }
    b.discipline = Discipline.classifyBroker({ ...b, responded });
  }
  return [...per.values()];
}

/** The dashboard's period window ({ since, until }): a custom from/to (Cairo days), today for 1, else the last N days. The leads list reuses it so a dashboard tap shows the same leads. */
function periodInterval({ days = 30, from = null, to = null, now = new Date() } = {}) {
  const period = periodOf(days);
  if (from || to) return resolveInterval({ from, to, days: period, now, maxDays: MAX_FILTER_DAYS });
  return period === 1 ? { since: new Date(Stages.cairoDayAt(now, 0, 0)), until: now } : { since: new Date(now.getTime() - period * DAY), until: now };
}

const vouched = "coalesce(confirmed_at, updated_at, created_at)";
const staleUnitsSql = `inventory_type IS DISTINCT FROM 'developer_model'
              AND ((status = 'active' AND ${vouched} < $2)
                OR (status = 'archived' AND stale_hidden_at IS NOT NULL AND stale_asked_at >= ${vouched}))`;

async function teamIds(pool, agencyId, id) {
  const { rows } = await pool.query("SELECT id FROM brokers WHERE agency_id = $1 AND team_lead_id = $2", [agencyId, id]);
  return [id, ...rows.map(r => r.id)];
}

// Reject expired or foreign selections instead of silently opening a wider list.
async function drillScope(pool, actor, query) {
  const team = Boolean(query.team);
  const id = String(query.team || query.broker || "");
  if (!isManager(actor)) return null;
  if (!id) return { ids: null, name: "", params: {} };
  if ((team && query.broker) || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) return null;
  const { rows } = await pool.query("SELECT name, role, is_active FROM brokers WHERE agency_id = $1 AND id = $2", [actor.agency_id, id]);
  if (!rows.length || (team ? rows[0].role !== "team_lead" : !rows[0].is_active)) return null;
  return { ids: team ? await teamIds(pool, actor.agency_id, id) : [id], name: rows[0].name, params: team ? { team: id } : { broker: id } };
}

/**
 * The agency dashboard: pipeline now, the period's totals, and the leaderboard (deals, then commission, then moves).
 * brokerId narrows it to one broker; teamLeadId to one team lead's brokers (an id that is not a team lead here gives the agency view).
 */
async function agencyDashboard(pool, manager, { webTrends = false, days = 30, from = null, to = null, now = new Date(), brokerId = null, teamLeadId = null } = {}) {
  if (!isManager(manager)) return null;
  const workspace = manager.workspace;
  const mode = workspace?.mode || "agency";
  const { allows } = require("../domain/segments");
  const reports = { sources: !workspace || allows(workspace, "sources"), winLoss: !workspace || allows(workspace, "winLoss") };
  if (mode === "solo") {
    brokerId = null;
    teamLeadId = null;
  }
  const period = periodOf(days);
  const interval = periodInterval({ days, from, to, now });
  if (interval.error) return { error: interval.error }; // bad or reversed range: callers answer 422
  const { since, until } = interval;
  const agencyId = manager.agency_id;
  const team =await pool.query("SELECT id, name FROM brokers WHERE agency_id = $1 AND is_active ORDER BY name", [agencyId]);
  const who = team.rows.some((b) => b.id === brokerId) ? brokerId : null; // an id from another agency is ignored
  // A team lead's view: the brokers whose team lead is this one (an id from another agency or not a team lead gives nothing).
  let lead = null;
  if (teamLeadId && !who && /^[0-9a-f-]{36}$/i.test(String(teamLeadId))) {
    const { rows } = await pool.query("SELECT id, name FROM brokers WHERE agency_id = $1 AND id = $2 AND lower(role) = 'team_lead'", [agencyId, teamLeadId]);
    lead = rows[0] || null; // not a team lead here: the agency view
  }
  // A team includes the team lead's own leads, as the list it opens does (services/leads.js scopeWhere).
  const ids = who ? [who] : lead ? await teamIds(pool, agencyId, lead.id) : null;
  // " AND col = ANY(ids)" when a broker or a team is picked; the agency view has no filter. Pushes ids onto the query's params.
  const scope = (col, params) => (ids ? ` AND ${col} = ANY($${params.push(ids)}::uuid[])` : "");
  const a = [agencyId];
  const { rows: stageRows } = await pool.query(`SELECT stage, count(*)::int AS n FROM leads WHERE ${Vis.leads("leads")} AND agency_id = $1${scope("assigned_broker_id", a)} GROUP BY stage`, a);
  const pipeline = Object.fromEntries(Stages.STAGES.map((s) => [s, 0]));
  for (const r of stageRows) pipeline[r.stage] = r.n;
  const ua = [agencyId, now.toISOString(), new Date(now.getTime() - 3600 * 1000).toISOString()];
  const uScope = ids ? ` AND assigned_broker_id = ANY($${ua.push(ids)}::uuid[])` : "";
  const { rows: un } = await pool.query(
    `SELECT count(*) FILTER (WHERE assigned_broker_id IS NULL AND stage NOT IN ${Stages.CLOSED_SQL})::int AS unassigned,
            count(*) FILTER (WHERE ${Stages.neverTriedSql()}${uScope})::int AS uncontacted,
            count(*) FILTER (WHERE assigned_broker_id IS NOT NULL AND ${Stages.neverTriedSql()} AND created_at < $3${uScope})::int AS "waitingOver1h",
            count(*) FILTER (WHERE stage NOT IN ${Stages.CLOSED_SQL} AND follow_up_status = 'open' AND COALESCE(follow_up_kind, 'call') = 'call' AND next_follow_up_at < $2${uScope})::int AS overdue
       FROM leads WHERE ${Vis.leads("leads")} AND agency_id = $1`,
    ua
  );
  const us = [agencyId, new Date(now.getTime() - 21 * DAY).toISOString()];

  // Overdue viewings are their own tile: the same lead count the leads list's overdue-viewings tab shows.
  const overdueViewings = (await Leads.listLeads(pool, manager, { countOnly: true, ...(who ? { brokerId: who } : {}), ...(lead ? { teamLeadId: lead.id } : {}), ...Leads.HOME_CALL_TABS.overdue_viewings }, { now })).total;
  // Tried and not reached: not "uncontacted", so they get their own number, from the list it opens.
  const noAnswer = (await Leads.listLeads(pool, manager, { countOnly: true, noAnswer: true, ...(who ? { brokerId: who } : {}), ...(lead ? { teamLeadId: lead.id } : {}) }, { now })).total;
  const { rows: units } = await pool.query(
    `SELECT count(*) FILTER (WHERE status = 'active')::int AS active,
            count(*) FILTER (WHERE ${staleUnitsSql})::int AS stale
       FROM listings WHERE ${Vis.units("listings")} AND agency_id = $1${scope("broker_id", us)}`,
    us
  );
  const { rows: teamLeads } = await pool.query("SELECT id, name FROM brokers WHERE agency_id = $1 AND is_active AND lower(role) = 'team_lead' ORDER BY name", [agencyId]);
  const ds = [agencyId, since.toISOString(), until.toISOString()];
  const { rows: dealRows } = await pool.query(
    `SELECT count(*) FILTER (WHERE ${DealCounted.countedIn("d", "$2", "$3")})::int AS n,
            coalesce(sum(d.commission_total - d.external_share) FILTER (WHERE ${DealCounted.countedIn("d", "$2", "$3")}), 0)::bigint AS commission,
            coalesce(sum(d.price) FILTER (WHERE ${DealCounted.countedIn("d", "$2", "$3")}), 0)::bigint AS value
       FROM deals d LEFT JOIN leads l ON l.id = d.lead_id AND l.agency_id = d.agency_id
       WHERE ${Vis.leads("l")} AND d.agency_id = $1${scope("d.closing_broker_id", ds)}`,
    ds
  );
  const everyone = await brokerActivity(pool, agencyId, { since, until });
  // Commission numbers for the dashboard pages (web and app): what came in, what is still owed, the months and the comparisons.
  const money = webTrends ? await require("./commissionView").dashboard(pool, manager, { from: since, to: until, ids, now }) : null;
  const Growth = require("./dashboardGrowth");
  const [teams, ads] = webTrends && !ids
    ? await Promise.all([mode === "agency" ? Growth.teams(pool, agencyId, { since, until, brokers: everyone, lateByBroker: money?.lateByBroker }) : [], Growth.ads(pool, manager, { since, until, now })])
    : [[], null];
  if (money) for (const b of everyone) b.late = money.lateByBroker.get(b.id) || 0;
  const brokers = everyone.filter((b) => !ids || (ids.includes(b.id) && b.id !== lead?.id)); // the board ranks the members, not their lead
  const board = brokers
    .filter((b) => b.active || b.deals || b.leads)
    .sort((a, b) => b.deals - a.deals || b.commission - a.commission || b.forward - a.forward || b.contacted - a.contacted || a.name.localeCompare(b.name));
  // Headline new leads counts agency-wide leads (including unassigned leads, while broker/team scopes narrow it).
  const la = [agencyId, since.toISOString(), until.toISOString()];
  const { rows: leadRows } = await pool.query(
    `SELECT count(*)::int AS n,
            count(*) FILTER (WHERE stage = 'won')::int AS won
       FROM leads WHERE ${Vis.leads("leads")} AND agency_id = $1 AND created_at >= $2 AND created_at < $3${scope("assigned_broker_id", la)}`,
    la
  );
  const leads = leadRows[0].n;
  const cohortWon = leadRows[0].won || 0;
  const cohortConversion = leads > 0 ? Math.round((cohortWon / leads) * 1000) / 10 : null;
  // The same counts for the equivalent previous period, for the "vs previous period" change on the top cards.
  const { prevSince, prevUntil } = previousInterval({ days, from, to, since, until, now });
  const pa = [agencyId, prevSince.toISOString(), prevUntil.toISOString()];
  const { rows: prevLeadRows } = await pool.query(
    `SELECT count(*)::int AS n FROM leads WHERE ${Vis.leads("leads")} AND agency_id = $1 AND created_at >= $2 AND created_at < $3${scope("assigned_broker_id", pa)}`,
    pa
  );
  const pd = [agencyId, prevSince.toISOString(), prevUntil.toISOString()];
  const { rows: prevDealRows } = await pool.query(
    `SELECT count(*) FILTER (WHERE ${DealCounted.countedIn("d", "$2", "$3")})::int AS n,
            coalesce(sum(d.commission_total - d.external_share) FILTER (WHERE ${DealCounted.countedIn("d", "$2", "$3")}), 0)::bigint AS commission
       FROM deals d LEFT JOIN leads l ON l.id = d.lead_id AND l.agency_id = d.agency_id
       WHERE ${Vis.leads("l")} AND d.agency_id = $1${scope("d.closing_broker_id", pd)}`,
    pd
  );
  const previous = { leads: prevLeadRows[0].n, deals: prevDealRows[0].n, commission: Number(prevDealRows[0].commission) };
  // New leads per Saturday-Friday Cairo week (last 8 weeks, oldest first), matching Egypt's business week.
  // The current week is marked partial when today is before Friday.
  const todayYmd = Stages.cairoDay(now);
  const thisSatStart = weekStart(now);
  const thisSatYmd = Stages.cairoDay(thisSatStart);
  const weekStarts = Array.from({ length: 8 }, (_, i) => addCairoDaysYmd(thisSatYmd, -(7 - i) * 7));
  const prevWeekStarts = Array.from({ length: 8 }, (_, i) => addCairoDaysYmd(thisSatYmd, -(15 - i) * 7));
  const queryStartYmd = webTrends ? prevWeekStarts[0] : weekStarts[0];
  const queryStart = Stages.cairoMidnight(queryStartYmd);
  // The charts show the last 8 weeks up to today, whatever period is picked.
  const wa = [agencyId, queryStart.toISOString(), now.toISOString()];
  const { rows: wk } = await pool.query(
    `SELECT ${weekBucket("created_at")} AS wk, count(*)::int AS n
       FROM leads WHERE ${Vis.leads("leads")} AND agency_id = $1 AND created_at >= $2 AND created_at < $3${scope("assigned_broker_id", wa)} GROUP BY 1`,
    wa
  );
  const wkMap = new Map(wk.map((r) => [r.wk, r.n]));
  const weekly = weekStarts.map((sat) => wkMap.get(sat) || 0);
  let trends;
  if (webTrends) {
    const start = Stages.cairoMidnight(weekStarts[0]);
    const params = [agencyId, start.toISOString(), now.toISOString()];
    const counted = DealCounted.countedAt("d");
    const { rows } = await pool.query(
      `SELECT ${weekBucket(counted)} AS wk,
              count(*)::int AS deals, coalesce(sum(d.commission_total - d.external_share), 0)::bigint AS commission, 0 AS units
         FROM deals d LEFT JOIN leads l ON l.id = d.lead_id AND l.agency_id = d.agency_id
        WHERE d.agency_id = $1 AND ${Vis.leads("l")} AND ${DealCounted.counted("d")} AND ${counted} >= $2 AND ${counted} < $3${scope("d.closing_broker_id", params)}
        GROUP BY 1
        UNION ALL
       SELECT ${weekBucket("created_at")} AS wk, 0, 0, count(*)::int
         FROM listings WHERE agency_id = $1 AND ${Vis.units("listings")} AND status = 'active' AND created_at >= $2 AND created_at < $3${scope("broker_id", params)}
        GROUP BY 1`, params);
    const series = (key) => weekStarts.map((sat) => rows.reduce((sum, r) => sum + (r.wk === sat ? Number(r[key]) : 0), 0));
    trends = {
      leads: weekly,
      previous: prevWeekStarts.map((sat) => wkMap.get(sat) || 0),
      deals: series("deals"),
      commission: series("commission"),
      units: series("units")
    };
  }
  const weeklyRanges = weekStarts.map((from, i) => {
    const fri = addCairoDaysYmd(from, 6);
    const isPartial = i === 7 && todayYmd < fri;
    const to = isPartial ? todayYmd : fri;
    return {
      from,
      to,
      label: `${from.slice(5, 7)}/${from.slice(8, 10)}–${to.slice(5, 7)}/${to.slice(8, 10)}`,
      ...(isPartial ? { partial: true } : {})
    };
  });
  const sa = [agencyId, since.toISOString(), until.toISOString()];
  const { rows: sources } = await pool.query(
    `SELECT coalesce(nullif(source, ''), '-') AS source, count(*)::int AS n
       FROM leads WHERE ${Vis.leads("leads")} AND agency_id = $1 AND created_at >= $2 AND created_at < $3${scope("assigned_broker_id", sa)}
      GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 3`,
    sa
  );
  const Intake = require("./leadIntake");
  const channels = reports.sources ? await Intake.listForAgency(pool, agencyId).catch(() => []) : [];
  const intake = channels.reduce((acc, ch) => {
    if (ch.revoked_at) return acc;
    if (ch.status === "disconnected") acc.disconnected += 1;
    acc.failed += Number(ch.failed_30 || 0);
    return acc;
  }, { disconnected: 0, failed: 0 });
  const disciplineSummary = Discipline.summarizeBoard(mode === "solo" ? [] : board);
  // The tile opens the "no next step" list, which also holds unassigned leads: count it with the same filter and scope (including solo).
  disciplineSummary.totalNoNextStep = (await Leads.listLeads(pool, manager, { countOnly: true, noNextStep: true, ...(who ? { brokerId: who } : {}), ...(lead ? { teamLeadId: lead.id } : {}) }, { now })).total;
  const ccArgs = [agencyId, since.toISOString(), until.toISOString()];
  const ccScope = scope("last_called_by", ccArgs);
  const [{ rows: ccAgg }, { rows: ccCallers }] = await Promise.all([
    pool.query(
      `SELECT count(*) FILTER (WHERE last_called_at >= $2 AND last_called_at < $3)::int AS worked,
              count(*) FILTER (WHERE status = 'call_back' AND updated_at >= $2 AND updated_at < $3)::int AS callbacks,
              count(*) FILTER (WHERE status = 'converted' AND converted_at >= $2 AND converted_at < $3)::int AS converted
         FROM cold_call_rows WHERE agency_id = $1${ccScope}`,
      ccArgs
    ),
    pool.query(
      `SELECT b.id, b.name,
              count(*) FILTER (WHERE r.last_called_at >= $2 AND r.last_called_at < $3)::int AS worked,
              count(*) FILTER (WHERE r.converted_at >= $2 AND r.converted_at < $3 AND r.converted_by = b.id)::int AS converted
         FROM brokers b
         LEFT JOIN cold_call_rows r ON r.agency_id = b.agency_id AND (r.last_called_by = b.id OR r.converted_by = b.id)
          AND ((r.last_called_at >= $2 AND r.last_called_at < $3) OR (r.converted_at >= $2 AND r.converted_at < $3))
        WHERE b.agency_id = $1 AND b.is_active
        GROUP BY b.id, b.name
       HAVING count(*) FILTER (WHERE r.last_called_at >= $2 AND r.last_called_at < $3 OR (r.converted_at >= $2 AND r.converted_at < $3 AND r.converted_by = b.id)) > 0
        ORDER BY converted DESC, worked DESC, b.name`,
      [agencyId, since.toISOString(), until.toISOString()]
    )
  ]).catch(() => [{ rows: [{ worked: 0, callbacks: 0, converted: 0 }] }, { rows: [] }]);
  const cc = ccAgg[0] || { worked: 0, callbacks: 0, converted: 0 };
  const coldCalls = {
    worked: Number(cc.worked) || 0,
    callbacks: Number(cc.callbacks) || 0,
    converted: Number(cc.converted) || 0,
    conversionPct: cc.worked > 0 ? Math.round((Number(cc.converted) * 100) / Number(cc.worked)) : 0,
    byCaller: ccCallers
  };
  return {
    mode,
    reports,
    intake,
    disciplineSummary,
    coldCalls,
    days: period,
    window: { from: since.toISOString(), to: until.toISOString() },
    weekly,
    weeklyRanges,
    ...(trends ? { trends } : {}),
    unassignedScope: "agency",
    sources: reports.sources ? sources : [],
    team: mode === "solo" ? [] : team.rows,
    brokerId: who,
    teamLeads: mode === "solo" ? [] : teamLeads,
    teamLeadId: lead ? lead.id : null,
    teamName: lead ? lead.name : null,
    pipeline,
    ...un[0],
    overdueViewings,
    noAnswer,
    units: units[0],
    deals: { n: dealRows[0].n, commission: Number(dealRows[0].commission), expected: money?.estimates.owed ?? 0, value: Number(dealRows[0].value) },
    ...(money ? { commission: { summary: money.summary, estimates: money.estimates, counts: money.counts, noRate: money.noRate, late: money.late, months: money.months, teams, ads } } : {}),
    leads,
    conversion: { total: leads, won: cohortWon, rate: cohortConversion },
    previous,
    board: mode === "solo" ? [] : board
  };
}

/** Saturday 00:00 Cairo of the week containing `at`. */
function weekStart(at) {
  return Stages.cairoDayAt(at, -Stages.cairoWeekBackDays(at), 0);
}

/** SQL: the Saturday (YYYY-MM-DD) of a timestamp's Cairo week; date_trunc's own week starts Monday. */
const weekBucket = (col) => `to_char(date_trunc('week', (${col}) AT TIME ZONE 'Africa/Cairo' + INTERVAL '2 days') - INTERVAL '2 days', 'YYYY-MM-DD')`;

/** The newest demo requests, and the trial requests from before sign-up opened an agency by itself (owner only). */
async function demoRequests(pool) {
  const { rows: trials } = await pool.query("SELECT id, name, agency_name, phone_e164, team_size, created_at FROM demo_requests WHERE kind = 'trial' ORDER BY created_at DESC LIMIT 20");
  const { rows: demos } = await pool.query(
    "SELECT id, name, agency_name, phone_e164, team_size, created_at, pilot_agency_id FROM demo_requests WHERE kind = 'demo' ORDER BY created_at DESC LIMIT 30"
  );
  return { demos, trials };
}

/**
 * The owner's dashboard: weekly active agencies and brokers (anyone who used the bot or the website), units, leads and
 * deals created per week; AI calls and cost per agency for the last 30 days; errors and bug reports. Owner only.
 */
async function ownerDashboard(pool, broker, { weeks = 8, now = new Date(), config = getConfig() } = {}) {
  if (!isOwner(broker, config)) return null;
  const first = new Date(weekStart(now).getTime() - (weeks - 1) * 7 * DAY);
  // The week as text ("2026-11-09"): a timestamp without a zone would be read in the server's own time zone and miss the week it belongs to.
  const weekly = async (sql, extra = []) => (await pool.query(sql, [first.toISOString(), ...extra])).rows;
  const activity = await weekly(
    `SELECT ${weekBucket("created_at")} AS week, count(DISTINCT agency_id)::int AS agencies, count(DISTINCT broker_id)::int AS brokers
       FROM operation_logs WHERE created_at >= $1 AND ${activeLog("", "$2")} AND ${notTest("operation_logs.agency_id")} GROUP BY 1`,
    [ownerIds(config)]
  );
  const created = async (table, col = "created_at", extra = "") => weekly(`SELECT ${weekBucket(col)} AS week, count(*)::int AS n FROM ${table} WHERE ${col} >= $1 ${extra} GROUP BY 1`);
  const units = await created("listings", "created_at", `AND ${notTest("listings.agency_id")}`);
  const leads = await created("leads", "created_at", `AND ${notTest("leads.agency_id")}`);
  const deals = await created("deals d", DealCounted.countedAt("d"), `AND ${DealCounted.counted("d")} AND ${notTest("d.agency_id")}`);
  const errors = await weekly(
    `SELECT ${weekBucket("created_at")} AS week, count(*) FILTER (WHERE kind = 'error')::int AS errors, count(*) FILTER (WHERE kind = 'report')::int AS reports
       FROM error_events WHERE created_at >= $1 AND ${notTest("error_events.agency_id")} GROUP BY 1`
  );
  const key = (d) => new Date(d).toISOString().slice(0, 10);
  const rows = [];
  for (let i = 0; i < weeks; i++) {
    const start = new Date(first.getTime() + i * 7 * DAY);
    rows.push({ week: Stages.toCairoLocal(start).slice(0, 10), agencies: 0, brokers: 0, units: 0, leads: 0, deals: 0, errors: 0, reports: 0 });
  }
  const byWeek = new Map(rows.map((r) => [r.week, r]));
  const fill = (list, fields) => {
    for (const r of list) {
      const row = byWeek.get(key(r.week));
      if (row) for (const [from, to] of fields) row[to] = Number(r[from]) || 0;
    }
  };
  fill(activity, [["agencies", "agencies"], ["brokers", "brokers"]]);
  fill(units, [["n", "units"]]);
  fill(leads, [["n", "leads"]]);
  fill(deals, [["n", "deals"]]);
  fill(errors, [["errors", "errors"], ["reports", "reports"]]);

  const since30 = new Date(now.getTime() - 30 * DAY).toISOString();
  const { rows: ai } = await pool.query(
    `SELECT a.id, a.name, count(o.*)::int AS calls, count(o.*) FILTER (WHERE o.status = 'failed')::int AS failed,
            coalesce(sum(o.estimated_cost_usd), 0)::float AS usd
       FROM agencies a LEFT JOIN operation_logs o ON o.agency_id = a.id AND o.created_at >= $1 AND o.model_used IS NOT NULL
      WHERE NOT a.is_test GROUP BY a.id, a.name ORDER BY usd DESC, a.name`,
    [since30]
  );
  // Calls with no agency (owner tests, system jobs) still cost money: one extra row so the total matches the board.
  const { rows: [sys] } = await pool.query(
    `SELECT count(*)::int AS calls, count(*) FILTER (WHERE status = 'failed')::int AS failed, coalesce(sum(estimated_cost_usd), 0)::float AS usd
       FROM operation_logs WHERE agency_id IS NULL AND created_at >= $1 AND model_used IS NOT NULL`,
    [since30]
  );
  const { rows: people } = await pool.query(
    `SELECT a.id, count(b.*) FILTER (WHERE b.is_active)::int AS brokers,
            count(b.*) FILTER (WHERE b.is_active AND b.telegram_chat_id IS NOT NULL)::int AS telegram,
            ${require("./adminBoard").lastUseSql("a.id", "$1")} AS last_active
       FROM agencies a LEFT JOIN brokers b ON b.agency_id = a.id GROUP BY a.id`,
    [ownerIds(config)]
  );
  const peopleBy = new Map(people.map((p) => [p.id, p]));
  const agencies = ai.map((a) => ({ ...a, usd: Number(a.usd), ...(peopleBy.get(a.id) ? { brokers: peopleBy.get(a.id).brokers, telegram: peopleBy.get(a.id).telegram, lastActive: peopleBy.get(a.id).last_active } : {}) }));
  if (sys.calls > 0) agencies.push({ id: null, name: null, system: true, calls: sys.calls, failed: sys.failed, usd: Number(sys.usd) });
  const { rows: topErrors } = await pool.query(
    `SELECT fingerprint, kind, source, max(message) AS message, count(*)::int AS n, max(created_at) AS last, max(id) AS last_id
       FROM error_events WHERE created_at >= $1 AND resolved_at IS NULL GROUP BY fingerprint, kind, source ORDER BY n DESC, last DESC LIMIT 10`,
    [new Date(now.getTime() - 7 * DAY).toISOString()]
  );
  // The log the owner reads to understand a failure: the latest errors and reports with their time, place and stack
  // (the stack and message are masked when stored, lib/errorReports.js).
  const { rows: recentErrors } = await pool.query(
    `SELECT e.id, e.kind, e.source, e.message, left(e.stack, 3000) AS stack, e.path, e.created_at, e.agency_id, e.broker_id, e.resolved_at,
            (SELECT count(*)::int FROM error_events x WHERE x.fingerprint = e.fingerprint AND x.created_at >= $1) AS n
       FROM error_events e WHERE e.created_at >= $1 ORDER BY e.created_at DESC, e.id DESC LIMIT 50`,
    [new Date(now.getTime() - 7 * DAY).toISOString()]
  );
  const { rows: jobs } = await pool.query("SELECT name, last_status, last_finished_at, last_error FROM crm_jobs ORDER BY name");
  const delivery = await deliveryHealth(pool, now);
  const { trials, demos } = await demoRequests(pool);
  return { weeks: rows, agencies, topErrors, recentErrors, jobs, delivery, trials, demos, totalUsd: agencies.reduce((s, a) => s + a.usd, 0) };
}

/**
 * How notifications are going out (owner board): the last 7 Cairo days by status, the last 24 hours by channel, today's
 * morning brief and evening digest, what is waiting or stuck now, and the latest failures. Counts and error codes only:
 * no titles, names or client data.
 */
async function deliveryHealth(pool, now = new Date()) {
  const real = notTest("notifications.agency_id");
  const day = "to_char(created_at AT TIME ZONE 'Africa/Cairo', 'YYYY-MM-DD')";
  const since7 = new Date(now.getTime() - 7 * DAY).toISOString();
  const since1 = new Date(now.getTime() - DAY).toISOString();
  const [days, channels, daily, now_, failures] = await Promise.all([
    pool.query(
      `SELECT ${day} AS day, count(*) FILTER (WHERE status = 'sent')::int AS sent, count(*) FILTER (WHERE status = 'failed')::int AS failed,
              count(*) FILTER (WHERE status = 'skipped')::int AS skipped, count(*) FILTER (WHERE attempts > 1 AND status = 'sent')::int AS retried_ok
         FROM notifications WHERE created_at >= $1 AND ${real} GROUP BY 1 ORDER BY 1 DESC`,
      [since7]
    ),
    pool.query(`SELECT coalesce(channel, '—') AS channel, count(*)::int AS n FROM notifications WHERE created_at >= $1 AND status = 'sent' AND ${real} GROUP BY 1 ORDER BY n DESC`, [since1]),
    pool.query(
      `SELECT kind, count(*) FILTER (WHERE status = 'sent')::int AS sent, count(*) FILTER (WHERE status = 'failed')::int AS failed,
              count(*) FILTER (WHERE status = 'skipped')::int AS skipped, count(*) FILTER (WHERE status IN ('pending', 'queued', 'held'))::int AS waiting
         FROM notifications WHERE kind IN ('daily_brief', 'daily_digest') AND ${day} = to_char($1::timestamptz AT TIME ZONE 'Africa/Cairo', 'YYYY-MM-DD') AND ${real} GROUP BY kind ORDER BY kind`,
      [now.toISOString()]
    ),
    pool.query(
      `SELECT count(*) FILTER (WHERE status = 'queued' AND reason = 'retry')::int AS retrying,
              count(*) FILTER (WHERE (status = 'pending' AND created_at < $1) OR (status IN ('held', 'queued') AND deliver_after < $2))::int AS stuck
         FROM notifications WHERE created_at >= $3 AND ${real}`,
      [new Date(now.getTime() - 15 * 60000).toISOString(), new Date(now.getTime() - 30 * 60000).toISOString(), since7]
    ),
    pool.query(
      `SELECT kind, coalesce(last_error, '—') AS error, attempts, created_at FROM notifications WHERE status = 'failed' AND created_at >= $1 AND ${real} ORDER BY created_at DESC, id DESC LIMIT 10`,
      [since7]
    )
  ]);
  return { days: days.rows, channels: channels.rows, daily: daily.rows, retrying: now_.rows[0].retrying, stuck: now_.rows[0].stuck, failures: failures.rows };
}

/** The app in one period (owner only): active agencies and brokers, new units, leads, deals, errors and reports; and the period before. */
async function ownerPeriod(pool, broker, p, config = getConfig()) {
  if (!isOwner(broker, config)) return null;
  const one = async (from, to) => {
    const args = [from, to];
    const n = async (sql, extra = []) => (await pool.query(sql, [...args, ...extra])).rows[0];
    const [act, units, leads, deals, errs] = await Promise.all([
      n(`SELECT count(DISTINCT agency_id)::int AS agencies, count(DISTINCT broker_id)::int AS brokers FROM operation_logs WHERE created_at >= $1 AND created_at < $2 AND ${activeLog("", "$3")} AND ${notTest("operation_logs.agency_id")}`, [ownerIds(config)]),
      n(`SELECT count(*)::int AS n FROM listings WHERE created_at >= $1 AND created_at < $2 AND ${Vis.units("listings")} AND ${notTest("listings.agency_id")}`),
      n(`SELECT count(*)::int AS n FROM leads WHERE created_at >= $1 AND created_at < $2 AND ${Vis.leads("leads")} AND ${notTest("leads.agency_id")}`),
      n(`SELECT count(*)::int AS n FROM deals d WHERE ${DealCounted.countedIn("d", "$1", "$2")} AND ${notTest("d.agency_id")}`),
      n(`SELECT count(*) FILTER (WHERE kind = 'error')::int AS errors, count(*) FILTER (WHERE kind = 'report')::int AS reports FROM error_events WHERE created_at >= $1 AND created_at < $2 AND ${notTest("error_events.agency_id")}`)
    ]);
    return { agencies: act.agencies, brokers: act.brokers, units: units.n, leads: leads.n, deals: deals.n, errors: errs.errors, reports: errs.reports };
  };
  const [now, before] = await Promise.all([one(p.from, p.to), one(p.prevFrom, p.prevTo)]);
  return { now, before };
}

/**
 * Manager visibility into neglected leads, future opportunities, reopened leads, and lost reasons (agency-scoped, no PII).
 */
async function recoverySummary(pool, manager, { since = null, until = null, now = new Date(), brokerId = null, teamLeadId = null } = {}) {
  if (!isManager(manager)) return null;
  const staleBefore = new Date(now.getTime() - 14 * 86_400_000).toISOString();
  // The dashboard's broker or team filter (ids agencyDashboard already checked); every query stays inside the agency.
  const ids = brokerId ? [brokerId] : teamLeadId ? await teamIds(pool, manager.agency_id, teamLeadId) : null;
  const build = (...first) => {
    const params = [manager.agency_id, ...first];
    const scope = ids ? ` AND leads.assigned_broker_id = ANY($${params.push(ids)}::uuid[])` : "";
    const period = (col) => [since && `${col} >= $${params.push(new Date(since).toISOString())}`, until && `${col} < $${params.push(new Date(until).toISOString())}`]
      .filter(Boolean).map((x) => ` AND ${x}`).join("");
    return { params, scope, period };
  };
  // A lost lead belongs to the period it was lost in (its stage event), not the one it was last edited in.
  const lostAt = `coalesce((SELECT max(e.created_at) FROM lead_events e WHERE e.agency_id = leads.agency_id AND e.lead_id = leads.id
      AND e.kind = 'stage' AND e.data->>'to' = 'lost' AND e.undone_at IS NULL), leads.created_at)`;
  const c = build(staleBefore);
  const lostCountsWhere = c.period(lostAt);
  const l = build();
  const lostReasonWhere = l.period(lostAt);
  const e = build();
  const reopenWhere = e.period("e.created_at");

  const [counts, reasons, reopened] = await Promise.all([
    pool.query(
      `SELECT count(*) FILTER (WHERE stage = 'lost'${lostCountsWhere})::int AS lost_total,
              count(*) FILTER (WHERE stage = 'future_opportunity')::int AS future_opportunity,
              count(*) FILTER (WHERE stage NOT IN ${Stages.CLOSED_SQL} AND follow_up_status IS DISTINCT FROM 'open' AND last_activity_at < $2)::int AS neglected
         FROM leads WHERE ${Vis.leads("leads")} AND agency_id = $1${c.scope}`,
      c.params
    ),
    pool.query(
      `SELECT COALESCE(NULLIF(trim(lost_reason), ''), 'unspecified') AS reason, count(*)::int AS count
         FROM leads WHERE ${Vis.leads("leads")} AND agency_id = $1 AND stage = 'lost'${l.scope}${lostReasonWhere}
        GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 10`,
      l.params
    ),
    pool.query(
      `SELECT count(*)::int AS n FROM lead_events e JOIN leads ON leads.id = e.lead_id AND leads.agency_id = e.agency_id
        WHERE ${Vis.leads("leads")} AND leads.agency_id = $1 AND e.agency_id = $1 AND e.kind = 'stage'
          AND e.data->>'from' IN ('lost', 'junk')
          AND e.data->>'to' NOT IN ${Stages.CLOSED_SQL}
          AND e.undone_at IS NULL${e.scope}${reopenWhere}`,
      e.params
    )
  ]);
  const r = counts.rows[0] || {};
  return {
    lostTotal: r.lost_total || 0,
    futureOpportunity: r.future_opportunity || 0,
    neglected: r.neglected || 0,
    reopened: reopened.rows[0]?.n || 0,
    lostReasons: reasons.rows
  };
}

module.exports = { drillScope, staleUnitsSql, activeLog, ownerIds, deliveryHealth, ownerPeriod, PERIODS, periodInterval, previousInterval, isOwner, isManager, brokerActivity, agencyDashboard, demoRequests, ownerDashboard, recoverySummary, weekStart, weekBucket };
