"use strict";

const Authz = require("../lib/authz");
const Vis = require("../lib/visibility");
const DealCounted = require("../lib/dealCounted");
const Stages = require("../domain/leadStages");
const { allows } = require("../domain/segments");
const { isId } = require("../lib/dealScope");
const { MAX_RANGE_DAYS, DAY_MS } = require("../domain/assistantRouter");

const { callEventSql } = require("../lib/callEvents");

const PAGE = 20;
const RESPONSE_FROM = `leads l LEFT JOIN LATERAL (
  SELECT e.created_at AS at, e.broker_id FROM lead_events e
   WHERE e.lead_id = l.id AND e.agency_id = l.agency_id AND e.kind = 'contacted' AND e.undone_at IS NULL
   ORDER BY e.created_at, e.id LIMIT 1
) fc ON true`;
const RESPONSE_BROKER = "coalesce(fc.broker_id, l.assigned_broker_id)";
const RESPONSE_AT = "coalesce(fc.at, l.last_contact_at)";
const RESPONSE_MINS = `GREATEST(0, extract(epoch FROM (${RESPONSE_AT} - l.created_at)) / 60)`;
const RESPONSE_COHORT = `${RESPONSE_AT} >= l.created_at`;
const RESPONSE_ROWS = {
  from: RESPONSE_FROM, agency: "l.agency_id", broker: RESPONSE_BROKER,
  columns: `l.id, l.ref, l.name, ${RESPONSE_AT} AS at, round(${RESPONSE_MINS})::int AS minutes`,
  order: "at DESC, id DESC"
};
const SOURCES = {
  response: { ...RESPONSE_ROWS, at: "l.created_at", where: `${RESPONSE_BROKER} IS NOT NULL AND ${RESPONSE_COHORT}` },
  response_activity: { ...RESPONSE_ROWS, at: RESPONSE_AT, where: `${RESPONSE_BROKER} IS NOT NULL` },
  deals: {
    from: "deals d LEFT JOIN leads l ON l.id = d.lead_id AND l.agency_id = d.agency_id", // vis:exempt: queryParts adds Vis.leads("l")
    agency: "d.agency_id", broker: "d.closing_broker_id", at: DealCounted.countedAt("d"),
    where: DealCounted.counted("d"),
    columns: `d.id, d.ref, d.unit_code AS name, ${DealCounted.countedAt("d")} AS at, d.status, d.price AS value, d.commission_total AS commission`,
    order: "at DESC, id DESC"
  },
  created: {
    from: "leads l", agency: "l.agency_id", broker: "l.created_by_broker_id", at: "l.created_at",
    columns: "l.id, l.ref, l.name, l.created_at AS at", order: "at DESC, id DESC"
  },
  assigned: {
    from: "leads l", agency: "l.agency_id", broker: "l.assigned_broker_id",
    optionalAt: "l.created_at", // with from/to: only the ones that arrived in that window
    columns: "l.id, l.ref, l.name, l.created_at AS at", order: "at DESC, id DESC"
  },
  open: {
    from: "leads l", agency: "l.agency_id", broker: "l.assigned_broker_id",
    where: `l.stage NOT IN ${Stages.CLOSED_SQL}`,
    columns: "l.id, l.ref, l.name, l.created_at AS at", order: "at DESC, id DESC"
  },
  followed_up: {
    from: "lead_events e JOIN leads l ON l.agency_id = e.agency_id AND l.id = e.lead_id", // vis:exempt: queryParts adds Vis.leads("l")
    agency: "e.agency_id", broker: "coalesce((e.data->>'credit')::uuid, e.broker_id)", at: "e.created_at",
    where: "e.kind = 'follow_up_done' AND e.undone_at IS NULL",
    columns: "e.id, l.ref, l.name, e.created_at AS at", order: "at DESC, id DESC"
  }
};

// One row per counted event, the same rules as dashboards.brokerActivity: calls = contacted + done follow-ups that are not showings.
const ACTIVITY_ROWS = { ...SOURCES.followed_up, where: null };
SOURCES.calls_made = { ...ACTIVITY_ROWS, where: callEventSql("e") };
SOURCES.showings_done = { ...ACTIVITY_ROWS, where: "e.undone_at IS NULL AND ((e.kind = 'follow_up_done' AND e.data->>'kind' = 'viewing' AND e.data->>'came' IS DISTINCT FROM 'false'))" };
const OWN_KINDS = new Set(["calls_made", "showings_done"]);

function sourceFor(filter) {
  const kind = filter.kind === "followed_up_leads" ? "followed_up" : filter.kind;
  return Object.hasOwn(SOURCES, kind) ? SOURCES[kind] : null;
}

function queryParts(actor, filter) {
  const source = sourceFor(filter);
  const ids = actor.workspace && !allows(actor.workspace, "seeAll") ? [actor.id] : filter.ids;
  const params = [actor.agency_id, ids];
  const predicates = [`${source.agency} = $1`, `($2::uuid[] IS NULL OR ${source.broker} = ANY($2::uuid[]))`, Vis.leads("l")];
  if (source.where) predicates.push(source.where);
  const at = source.at || (filter.from ? source.optionalAt : null);
  if (at) {
    params.push(filter.from, filter.to);
    predicates.push(`${at} >= $3 AND ${at} < $4`);
  }
  return { source, params, from: `FROM ${source.from} WHERE ${predicates.join(" AND ")}` };
}

async function totals(pool, actor, filter) {
  const { from, params } = queryParts(actor, filter);
  const columns = filter.kind === "deals"
    ? "count(*)::int AS deals, coalesce(sum(d.price), 0) AS value, coalesce(sum(d.commission_total), 0) AS commission"
    : filter.kind === "followed_up"
      ? "count(*)::int AS n, count(DISTINCT l.id)::int AS clients"
      : filter.kind === "assigned"
        ? `count(*)::int AS total, count(*) FILTER (WHERE l.stage NOT IN ${Stages.CLOSED_SQL})::int AS open`
        : "count(*)::int AS n";
  return (await pool.query(`SELECT ${columns} ${from}`, params)).rows[0];
}

async function page(pool, actor, filter, offset) {
  // A broker may open the rows behind their own calls and showings, nothing else.
  const own = OWN_KINDS.has(filter?.kind) && Array.isArray(filter.ids) && filter.ids.length === 1 && filter.ids[0] === actor.id;
  if (!Authz.isManager(actor) && !own) return { status: 403, error: "forbidden" };
  const source = filter && typeof filter.kind === "string" && sourceFor(filter);
  if (!source || !Number.isSafeInteger(offset) || offset < 0 ||
      !(filter.ids === null || (Array.isArray(filter.ids) && filter.ids.every((id) => typeof id === "string" && isId(id))))) {
    return { status: 422, error: "invalid_filter" };
  }
  if (source.at || (source.optionalAt && filter.from)) {
    const start = typeof filter.from === "string" ? Date.parse(filter.from) : NaN;
    const end = typeof filter.to === "string" ? Date.parse(filter.to) : NaN;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || (!OWN_KINDS.has(filter.kind) && end - start > MAX_RANGE_DAYS * DAY_MS)) { // calls and showings can be all time
      return { status: 422, error: "invalid_filter" };
    }
    filter = { ...filter, from: new Date(start).toISOString(), to: new Date(end).toISOString() };
  }
  const { from, params } = queryParts(actor, filter);
  const unique = filter.kind === "followed_up_leads";
  const select = unique
    ? `SELECT l.id, l.ref, l.name, max(e.created_at) AS at ${from} GROUP BY l.id, l.ref, l.name`
    : `SELECT ${source.columns} ${from}`;
  const { rows } = await pool.query(`${select} ORDER BY ${source.order} LIMIT ${PAGE + 1} OFFSET $${params.push(offset)}`, params);
  return {
    items: rows.slice(0, PAGE).map((row) => ({
      ...row,
      ref: filter.kind === "deals" ? require("./deals").refLabel(row.ref) : `L-${String(row.ref).padStart(4, "0")}`
    })),
    nextOffset: rows.length > PAGE ? offset + PAGE : null
  };
}

module.exports = { totals, page, RESPONSE_FROM, RESPONSE_BROKER, RESPONSE_AT, RESPONSE_MINS, RESPONSE_COHORT };
