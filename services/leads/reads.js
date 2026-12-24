// services/leads/reads.js — part of services/leads.js (moved unchanged; use services/leads.js from outside).
"use strict";

const Phone = require("../../domain/phone");
const Stages = require("../../domain/leadStages");
const { callEventSql } = require("../../lib/callEvents");
const Card = require("../../domain/leadCard");
const { wordPatterns, foldName, foldNameSql } = require("../../domain/searchText");
const Authz = require("../../lib/authz");
const Vis = require("../../lib/visibility");
const LeadScope = require("../leadScope");
const { loadLead } = require("./base");
const { LEAD_COLS, FROM_LEADS, UUID, PAGE, OPEN_VIEWING } = require("./shared");

async function getLead(pool, actor, key) {
  const lead = await loadLead(pool, actor.agency_id, key);
  return lead && Authz.canViewLead(actor, lead, await LeadScope.open(pool, actor)) ? lead : null;
}

/**
 * "Who is calling?": the lead with this number, if the broker may see it.
 * @returns {Promise<{ lead: Object|null, elsewhere: boolean, invalid?: true }>} elsewhere: a colleague's lead
 */
async function findByPhone(pool, actor, raw) {
  const e164 = Phone.toE164(raw);
  if (!e164) return { lead: null, elsewhere: false, invalid: true };
  const { rows } = await pool.query(`SELECT ${LEAD_COLS} ${FROM_LEADS} WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND l.phones @> ARRAY[$2]::text[] LIMIT 1`, [actor.agency_id, e164]);
  const lead = rows[0];
  if (!lead) return { lead: null, elsewhere: false };
  return Authz.canViewLead(actor, lead, await LeadScope.open(pool, actor)) ? { lead, elsewhere: false } : { lead: null, elsewhere: true };
}

/** The agency and who-sees-which-leads part of a lead filter: { where, args, add(sql, value, into = where) }. */
function scopeWhere(actor, seeAll, f) {
  const where = ["l.agency_id = $1"];
  const args = [actor.agency_id];
  const add = (sql, v, into = where) => {
    args.push(v);
    into.push(sql.replace("?", `$${args.length}`));
  };
  if (f.teamLeadId === "members") {
    if (Authz.isTeamLead(actor)) add("a.team_lead_id = ? AND l.assigned_broker_id <> a.team_lead_id", actor.id);
    else where.push("FALSE");
  } else if (seeAll) {
    // The agency owner let brokers see every lead: all of them, or only their own with the "mine" filter.
    if (f.mine) add("l.assigned_broker_id = ?", actor.id);
    else if (f.brokerId === "none") where.push("l.assigned_broker_id IS NULL");
    else if (f.brokerId && UUID.test(f.brokerId)) add("l.assigned_broker_id = ?", f.brokerId);
    else if (f.teamLeadId && UUID.test(f.teamLeadId)) {
      args.push(f.teamLeadId);
      where.push(`(l.assigned_broker_id = $${args.length} OR a.team_lead_id = $${args.length})`);
    }
  } else if (Authz.isTeamLead(actor)) {
    // A team lead's list: their own leads and the leads of brokers in their team.
    args.push(actor.id);
    where.push(`(l.assigned_broker_id = $${args.length} OR a.team_lead_id = $${args.length})`);
    if (f.brokerId && UUID.test(f.brokerId)) add("l.assigned_broker_id = ?", f.brokerId);
  } else if (!Authz.isManager(actor)) add("l.assigned_broker_id = ?", actor.id);
  else if (f.brokerId === "none") where.push("l.assigned_broker_id IS NULL");
  else if (f.brokerId && UUID.test(f.brokerId)) add("l.assigned_broker_id = ?", f.brokerId);
  else if (f.teamLeadId && UUID.test(f.teamLeadId)) {
    args.push(f.teamLeadId);
    where.push(`(l.assigned_broker_id = $${args.length} OR a.team_lead_id = $${args.length})`);
  }
  return { where, args, add };
}

// A calendar booking takes precedence over a viewing follow-up on the same lead.
const HOME_SHOWING_AT = `COALESCE(
      (SELECT min(v.starts_at) FROM viewings v WHERE v.agency_id = l.agency_id AND v.lead_id = l.id
        AND v.status IN ('proposed', 'confirmed', 'reschedule')
        AND NOT EXISTS (SELECT 1 FROM lead_events e WHERE e.agency_id = l.agency_id AND e.lead_id = l.id AND e.kind = 'follow_up_done'
          AND e.undone_at IS NULL AND e.data->>'kind' = 'viewing' AND e.created_at >= v.created_at)),
      CASE WHEN l.follow_up_status = 'open' AND l.follow_up_kind = 'viewing' AND l.stage NOT IN ${Stages.CLOSED_SQL}
        THEN l.next_follow_up_at END)`;

// The same moment worked out once per lead (OFFSET 0 keeps Postgres from copying it into every place that reads sh.at).
const SHOWING_ONCE = ` LEFT JOIN LATERAL (SELECT ${HOME_SHOWING_AT} AS at OFFSET 0) sh ON TRUE`;

/** FROM_LEADS, with sh.at when one of the filters is a showing tab (tabWhere reads it). */
const fromLeads = (...filters) => FROM_LEADS + (filters.some((f) => f?.viewingTab) ? SHOWING_ONCE : "");

async function openShowingAt(pool, agencyId, leadId) {
  const { rows: [row] } = await pool.query(
    `SELECT ${HOME_SHOWING_AT} AS at FROM leads l WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND l.id = $2`,
    [agencyId, leadId]
  );
  return row?.at ?? null;
}

/** Named leads the actor can see, newest activity first. */
async function visibleNames(pool, actor) {
  const { where, args } = scopeWhere(actor, await LeadScope.open(pool, actor), {});
  const { rows } = await pool.query(
    `SELECT l.id, l.ref, l.name, l.stage, a.name AS assignee_name
      ${FROM_LEADS} WHERE ${Vis.leads("l")} AND ${where.join(" AND ")} AND l.name IS NOT NULL
      ORDER BY l.last_activity_at DESC, l.ref DESC`, args
  );
  return rows;
}

async function findByName(pool, actor, name) {
  return require("../../domain/assistantRouter").findMatchingBrokers(await visibleNames(pool, actor), name);
}

/** The tab part of a lead filter (stage, no next step, overdue, due today), added to `where`. A viewingTab needs fromLeads(f). */
function tabWhere(f, now, where, add) {
  if (f.viewingTab) {
    if (f.viewingTab === "today") {
      add("sh.at >= ?", now.toISOString(), where);
      add("sh.at < ?", Stages.cairoDayAt(now, 1, 0).toISOString(), where);
    } else if (f.viewingTab === "soon") {
      // The next hour, both ends included (the Home reminder).
      add("sh.at >= ?", now.toISOString(), where);
      add("sh.at <= ?", new Date(now.getTime() + 60 * 60_000).toISOString(), where);
    } else add("sh.at < ?", now.toISOString(), where); // "overdue", and any other value
  }
  // Viewing follow-ups belong to the viewing tabs, so the call and follow-up tabs keep only call follow-ups.
  if (f.callsOnly || ((f.overdue || f.dueToday) && !f.anyKind && !f.followKind)) where.push("COALESCE(l.follow_up_kind, 'call') = 'call'");
  if (f.followKind === "viewing") where.push("l.follow_up_kind = 'viewing'");
  // Today as a Cairo-day range on created_at (indexable) and the outer query's agency ($1), so the subquery is not re-run per lead.
  const todayRange = () => {
    const r = [];
    add("e.created_at >= ?", Stages.cairoDayAt(now, 0, 0).toISOString(), r);
    add("e.created_at < ?", Stages.cairoDayAt(now, 1, 0).toISOString(), r);
    return r.join(" AND ");
  };
  if (f.callsMadeToday) {
    // performer: the leads that person called today (the event's broker), not the leads they hold.
    const base = `l.id IN (SELECT e.lead_id FROM lead_events e WHERE e.agency_id = $1 AND ${callEventSql("e")} AND ${todayRange()}`;
    if (!f.performer) where.push(`${base})`);
    else if (UUID.test(String(f.performer))) add(`${base} AND e.broker_id = ?)`, String(f.performer), where);
    else where.push("FALSE");
  }
  if (f.enteredStage) add(`l.id IN (SELECT e.lead_id FROM lead_events e WHERE e.agency_id = $1 AND e.kind = 'stage' AND e.undone_at IS NULL AND ${todayRange()} AND e.data->>'to' = ?)`, f.enteredStage, where);
  if (f.stage && Stages.STAGES.includes(f.stage)) add("l.stage = ?", f.stage, where);
  if (f.noNextStep) where.push(`l.follow_up_status IS DISTINCT FROM 'open' AND l.stage NOT IN ${Stages.CLOSED_SQL}`);
  if (f.rotation) where.push(`l.response_due_at IS NOT NULL AND ${Stages.neverTriedSql("l.")}`);
  if (f.notAfterViewing) where.push("l.stage <> 'viewing'");
  if (f.hot) add(`l.hot_at >= ? AND l.stage NOT IN ${Stages.CLOSED_SQL} AND (l.last_contact_at IS NULL OR l.last_contact_at < l.hot_at)`, new Date(now.getTime() - 48 * 3600 * 1000).toISOString(), where);
  if (f.afterViewing) add("l.stage = 'viewing' AND l.follow_up_status = 'open' AND l.next_follow_up_at IS NOT NULL AND l.next_follow_up_at < ?", now.toISOString(), where);
  if (f.noAnswer) where.push(`l.last_call_outcome IN (${Stages.UNREACHED_OUTCOMES.map((o) => `'${o}'`).join(", ")}) AND l.stage NOT IN ${Stages.CLOSED_SQL}`);
  // windowFrom (a home window) moves the lower bound of the follow-up tabs: due from that day on.
  if (f.overdue) {
    add(`l.stage NOT IN ${Stages.CLOSED_SQL} AND l.follow_up_status = 'open' AND l.next_follow_up_at < ?`, now.toISOString(), where);
    if (f.windowFrom && !f.callsOnly) add("l.next_follow_up_at >= ?", f.windowFrom, where);
  }
  // upcoming: open follow-ups still ahead of now (any day). The late tab is the past part, so the two never overlap.
  if (f.upcoming) add(`l.stage NOT IN ${Stages.CLOSED_SQL} AND l.follow_up_status = 'open' AND l.next_follow_up_at >= ?`, now.toISOString(), where);
  if (f.dueToday) {
    add(`l.stage NOT IN ${Stages.CLOSED_SQL} AND l.follow_up_status = 'open' AND l.next_follow_up_at >= ?`, (!f.callsOnly && f.windowFrom) || Stages.cairoDayAt(now, 0, 0).toISOString(), where);
    add("l.next_follow_up_at < ?", Stages.cairoDayAt(now, 1, 0).toISOString(), where);
  }
}

/**
 * The home window (today, week = last 7 Cairo days, month = current Cairo calendar month) as one list filter, windowFrom:
 * for the uncontacted queue it is when the lead was created, for the follow-up tabs when the follow-up is due. Unknown window → no window.
 */
const WINDOW_BACK_DAYS = { today: () => 0, week: Stages.cairoWeekBackDays }; // week = Saturday to today (Cairo)

function windowFilter(window, now = new Date()) {
  if (window === "month") return { windowFrom: Stages.cairoMonthStart(now).toISOString() };
  if (!Object.hasOwn(WINDOW_BACK_DAYS, window)) return {};
  return { windowFrom: new Date(Stages.cairoDayAt(now, -WINDOW_BACK_DAYS[window](now), 0)).toISOString() };
}

/** The search-text part of a lead filter (L- ref, phone digits or name), added to `where`. */
function searchWhere(f, where, add, now, slaOn = false) {
  // Dashboard period (created in [since, until)) and the home window for the uncontacted queue (created since windowFrom).
  if (f.created?.since) add("l.created_at >= ?", f.created.since.toISOString());
  if (f.created?.until) add("l.created_at < ?", f.created.until.toISOString());
  if (f.windowFrom && f.queue === "uncontacted") add("l.created_at >= ?", f.windowFrom);
  // Contacted, still open, nothing done for 14+ days (the home's stuck-leads card).
  if (f.queue === "stuck") add(`(l.stage <> 'new' OR l.last_contact_at IS NOT NULL OR l.last_call_outcome IS NOT NULL) AND l.stage NOT IN ${Stages.CLOSED_SQL} AND l.last_activity_at < ?`, new Date(now.getTime() - 14 * 86_400_000).toISOString(), where);
  if (f.queue === "unassigned") where.push(`l.assigned_broker_id IS NULL AND l.stage NOT IN ${Stages.CLOSED_SQL}`);
  if (f.queue === "uncontacted") where.push(Stages.neverTriedSql("l."));
  if (f.queue === "delayed-first-contact") {
    add(`l.assigned_broker_id IS NOT NULL AND ${Stages.neverTriedSql("l.")} AND l.created_at < ?`, new Date(now.getTime() - 86_400_000).toISOString());
  }
  if (f.queue === "waiting-over-1h") {
    add(`l.assigned_broker_id IS NOT NULL AND ${Stages.neverTriedSql("l.")} AND l.created_at < ?`, new Date(now.getTime() - 3_600_000).toISOString());
  }
  // The other side of waiting-over-1h: assigned new leads under an hour old (the home's agency "new leads" card).
  if (f.queue === "new-under-1h") {
    add(`l.assigned_broker_id IS NOT NULL AND ${Stages.neverTriedSql("l.")} AND l.created_at >= ?`, new Date(now.getTime() - 3_600_000).toISOString());
  }
  if (f.queue === "late-response") add(`${Stages.neverTriedSql("l.")} AND l.response_due_at <= ?`, now.toISOString());
  if (f.queue === "viewings-tomorrow") {
    add("l.follow_up_status = 'open' AND l.follow_up_kind = 'viewing' AND l.next_follow_up_at >= ?", Stages.cairoDayAt(now, 1, 0).toISOString());
    add("l.next_follow_up_at < ?", Stages.cairoDayAt(now, 2, 0).toISOString());
  }
  if (f.queue === "overdue") tabWhere({ overdue: true }, now, where, add);
  // The assistant's "approaching SLA" and "offer link opened, no follow-up" cards tap through to exactly these lists.
  if (f.queue === "approaching-sla") {
    if (slaOn) {
      add(`${Stages.neverTriedSql("l.")} AND l.response_due_at > ?`, now.toISOString(), where);
      add("l.response_due_at <= ?", new Date(now.getTime() + 1_800_000).toISOString(), where);
    } else {
      add(`l.assigned_broker_id IS NOT NULL AND ${Stages.neverTriedSql("l.")} AND l.created_at > ?`, new Date(now.getTime() - 3_600_000).toISOString(), where);
      add("l.created_at <= ?", new Date(now.getTime() - 2_400_000).toISOString(), where);
    }
  }
  if (f.queue === "opened-no-followup") {
    where.push(`l.stage NOT IN ${Stages.CLOSED_SQL} AND l.follow_up_status IS DISTINCT FROM 'open'`);
    add(
      `EXISTS (SELECT 1 FROM share_links s JOIN listings u ON u.id = s.listing_id AND u.agency_id = s.agency_id
                WHERE s.lead_id = l.id AND s.agency_id = l.agency_id AND ${Vis.units("u")}
                  AND s.revoked_at IS NULL AND s.expires_at > ? AND s.open_count > 0)`,
      now.toISOString(),
      where
    );
  }
  if (f.assignedLastMonth) {
    const thisMonth = "date_trunc('month', NOW() AT TIME ZONE 'Africa/Cairo')";
    where.push(`l.assigned_at >= ((${thisMonth} - interval '1 month') AT TIME ZONE 'Africa/Cairo')`,
      `l.assigned_at < (${thisMonth} AT TIME ZONE 'Africa/Cairo')`);
  }
  const q = String(f.q || "").trim();
  if (!q) return;
  const { ref, refText } = refSearch(q);
  const digits = Phone.toAsciiDigits(q).replace(/\D/g, "").replace(/^0+/, "");
  const phoneLike = digits.length >= 4 && /^[\d\s+\-().٠-٩]+$/.test(q);
  // The padded number as shown (L-0042), so part of it matches; 5+ digit refs are not cut.
  const inRef = "lpad(l.ref::text, greatest(4, length(l.ref::text)), '0') LIKE '%' || ? || '%'";
  if (Card.parseRef(q)) add(`(l.ref = ${ref} OR ${inRef})`, refText, where);
  else {
    // Name words in any order (a middle name may be skipped). normalize_search also drops % and _ so they cannot act as wildcards.
    const name = phoneLike
      ? "EXISTS (SELECT 1 FROM unnest(l.phones) p WHERE p LIKE '%' || ? || '%')"
      : `${foldNameSql("l.name")} LIKE ALL(?::text[])`;
    const value = phoneLike ? digits : wordPatterns(foldName(q));
    if (!refText) add(name, value, where);
    else {
      // Digits only: the phone (or name) or part of the client number. add() takes one value, so the number is inlined (digits only).
      add(`(${name} OR ${inRef.replace("?", `'${refText}'`)})`, value, where);
    }
  }
}

/** "L-42", "#0042" or bare digits (≤7) → { ref: the number, refText: the digits as typed }. */
function refSearch(q) {
  const m = Phone.toAsciiDigits(q).trim().match(/^(?:#?\s*(?:L|ل)\s*-?\s*)?(\d+)$/i);
  // Extra leading zeros are dropped, as Card.parseRef does; more than 7 other digits is a phone, not a client number.
  const text = m ? m[1].replace(/^0+(?=\d{7})/, "") : "";
  return text && text.length <= 7 ? { ref: Number(text), refText: text } : { ref: null, refText: "" };
}

/** Whether the agency's response SLA is on (only the "approaching-sla" queue needs it). */
async function slaOn(pool, actor, f) {
  return f.queue === "approaching-sla" && (await require("../leadRules").getRules(pool, actor.agency_id)).enabled;
}

/**
 * One lead queue's count and its split by broker: the same filters as listLeads (scope, tab, search), grouped by the
 * assigned broker. Unassigned leads have the filter id "none".
 * @returns {Promise<{ total: number, byBroker: Array<{ id, name, count }> }>} byBroker: count > 0, most first, then by name
 */
async function queueByBroker(pool, actor, f, { now = new Date() } = {}) {
  const { where, args, add } = scopeWhere(actor, await LeadScope.open(pool, actor), f);
  tabWhere(f, now, where, add);
  searchWhere(f, where, add, now, false);
  const { rows } = await pool.query(
    `SELECT l.assigned_broker_id AS id, a.name, count(*)::int AS count ${fromLeads(f)} WHERE ${Vis.leads("l")} AND ${where.join(" AND ")}
      GROUP BY l.assigned_broker_id, a.name`,
    args
  );
  const byBroker = rows.filter((r) => r.count > 0).sort((x, y) => Number(!x.id) - Number(!y.id) || y.count - x.count || String(x.name).localeCompare(String(y.name)))
    .map((r) => ({ id: r.id || "none", name: r.name, count: r.count }));
  return { total: rows.reduce((n, r) => n + r.count, 0), byBroker };
}

/** "—" is the source report's "no source" row. */
function sourceWhere(f, where, add) {
  if (f.source === "—") where.push("COALESCE(l.source, '') = ''");
  else if (f.source) add("l.source = ?", String(f.source));
}

/**
 * The number on every tab in one statement: the same filters as listLeads({ countOnly }) per tab.
 * @param {Object} f - { q, brokerId }
 * @param {Object} tabs - { [tab]: tab filter ({ stage, dueToday, overdue, noNextStep }) }
 * @returns {Promise<Object>} { [tab]: count }
 */
/** Columns a tab's oldest item may be measured from (code only, never from the request). */
const OLDEST_COLUMNS = new Set(["created_at", "next_follow_up_at", "hot_at", "last_activity_at"]);

/**
 * Counts per tab in one statement. With `oldest: { tab: column }` it also returns `${tab}Oldest`: the earliest value of that
 * column among the tab's own rows, from the same statement.
 */
async function countTabs(pool, actor, f, tabs, { now = new Date(), oldest = null } = {}) {
  const { where, args, add } = scopeWhere(actor, await LeadScope.open(pool, actor), f);
  if (f.kind && Stages.KINDS.includes(f.kind)) add("l.kind = ?", f.kind);
  sourceWhere(f, where, add);
  if (f.createdBy && UUID.test(String(f.createdBy))) add("l.created_by_broker_id = ?", String(f.createdBy));
  searchWhere(f, where, add, now, await slaOn(pool, actor, f));
  const names = Object.keys(tabs);
  const cols = names.map((t, i) => {
    const tw = [];
    // Bind queue predicates to the individual count, not the whole dashboard.
    if (tabs[t].queue) searchWhere({ queue: tabs[t].queue, windowFrom: tabs[t].windowFrom }, tw, (sql, value) => add(sql, value, tw), now);
    tabWhere({ ...tabs[t], windowFrom: f.windowFrom }, now, tw, add);
    const cond = tw.length ? tw.join(" AND ") : "TRUE";
    const col = oldest?.[t];
    if (col && !OLDEST_COLUMNS.has(col)) throw new Error(`countTabs: unknown oldest column ${col}`);
    return `count(*) FILTER (WHERE ${cond})::int AS t${i}${col ? `, min(l.${col}) FILTER (WHERE ${cond}) AS o${i}` : ""}`;
  });
  const { rows } = await pool.query(`SELECT ${cols.join(", ")} ${fromLeads(...Object.values(tabs))} WHERE ${Vis.leads("l")} AND ${where.join(" AND ")}`, args);
  const out = Object.fromEntries(names.map((t, i) => [t, rows[0][`t${i}`]]));
  if (oldest) names.forEach((t, i) => { if (oldest[t]) out[`${t}Oldest`] = rows[0][`o${i}`] ? new Date(rows[0][`o${i}`]).toISOString() : null; });
  return out;
}

/**
 * Pages of 20, newest activity first. Brokers see only their own leads; managers all, with a broker filter.
 * @param {Object} f - { noTotal: skip the count when only the rows are read; q (name, phone digits or L- ref), stage, kind, source, brokerId ("none" = unassigned), noNextStep, overdue, dueToday, offset, limit }
 */
async function listLeads(pool, actor, f = {}, { now = new Date() } = {}) {
  const { where, args, add } = scopeWhere(actor, await LeadScope.open(pool, actor), f);
  if (f.kind && Stages.KINDS.includes(f.kind)) add("l.kind = ?", f.kind);
  sourceWhere(f, where, add);
  if (f.createdBy && UUID.test(String(f.createdBy))) add("l.created_by_broker_id = ?", String(f.createdBy));
  if (f.private && Authz.isAgencyOwner(actor)) where.push("l.is_private");
  tabWhere(f, now, where, add);
  searchWhere(f, where, add, now, await slaOn(pool, actor, f));
  if (f.showingRows && f.viewingTab) {
    const size = Math.min(100, Math.max(1, Number.parseInt(f.limit, 10) || PAGE));
    const paging = f.limit ? ` LIMIT $${args.push(size + 1)} OFFSET $${args.push(Math.max(0, Number.parseInt(f.offset, 10) || 0))}` : "";
    const openParam = `$${args.push(OPEN_VIEWING)}`;
    const { rows } = await pool.query(
      `SELECT l.ref, l.name, l.stage, l.version, l.assigned_broker_id, a.name AS broker_name,
              ${f.showingRows === "agenda" && f.brokerId === actor.id ? "l.phone_e164," : ""}
              sh.at AS at,
              sv.id AS viewing_id, sv.status AS viewing_status, sv.place AS viewing_place, su.code AS viewing_unit_code
       ${fromLeads(f)}
       LEFT JOIN LATERAL (
         SELECT v.id, v.status, v.place, v.listing_id FROM viewings v
          WHERE v.agency_id = l.agency_id AND v.lead_id = l.id AND v.status = ANY(${openParam}::text[])
          ORDER BY v.starts_at LIMIT 1
       ) sv ON TRUE
       LEFT JOIN listings su ON su.id = sv.listing_id AND su.agency_id = l.agency_id AND ${Vis.units("su")}
       WHERE ${Vis.leads("l")} AND ${where.join(" AND ")} ORDER BY at, l.ref${paging}`,
      args
    );
    if (f.limit) return { rows: rows.slice(0, size), more: rows.length > size };
    return { rows, total: rows.length };
  }
  // Counts only (the app's tab numbers): the same filters, no rows.
  if (f.countOnly) {
    const { rows } = await pool.query(`SELECT count(*)::int AS n ${fromLeads(f)} WHERE ${Vis.leads("l")} AND ${where.join(" AND ")}`, args);
    return { total: rows[0].n };
  }
  // Every matching lead id, no page cap: for counts that join other tables (helperAnswers).
  if (f.idsOnly) {
    const { rows } = await pool.query(`SELECT l.id ${fromLeads(f)} WHERE ${Vis.leads("l")} AND ${where.join(" AND ")}`, args);
    return { ids: rows.map((r) => r.id) };
  }
  const limit = Math.min(Math.max(parseInt(f.limit, 10) || PAGE, 1), 100);
  const offset = Math.max(parseInt(f.offset, 10) || 0, 0);
  const order = f.oldestFirst
    // A late list's oldest is its oldest follow-up; the caller names that column (code only, never the request).
    ? (f.queue === "overdue" || f.oldestFirst === "next_follow_up_at" ? "l.next_follow_up_at, l.ref" : "l.created_at, l.ref")
    : "l.last_activity_at DESC, l.ref DESC";
  // A search by client number lists that client first (the number is parsed digits, safe to inline).
  const exact = !f.oldestFirst && refSearch(String(f.q || "")).ref;
  const { rows } = await pool.query(
    `SELECT ${LEAD_COLS} ${fromLeads(f)} WHERE ${Vis.leads("l")} AND ${where.join(" AND ")} ORDER BY ${exact ? `(l.ref = ${exact}) DESC, ` : ""}${order} LIMIT ${limit + 1} OFFSET ${offset}`,
    args
  );
  if (f.noTotal) return { rows: rows.slice(0, limit), more: rows.length > limit };
  const total = (await pool.query(`SELECT count(*)::int AS n ${fromLeads(f)} WHERE ${Vis.leads("l")} AND ${where.join(" AND ")}`, args)).rows[0].n;
  return { rows: rows.slice(0, limit), more: rows.length > limit, total };
}

/** True when the agency has a lead with this reference (visible or not): "not yours" rather than "no such lead". */
async function refExists(pool, actor, ref) {
  const { rows } = await pool.query("SELECT 1 FROM leads WHERE " + Vis.leads("leads") + " AND agency_id = $1 AND ref = $2", [actor.agency_id, ref]);
  return rows.length > 0;
}

/** «متابعات»: the broker's own open follow-ups, soonest first, and how many there are. */
async function dueFollowUps(pool, actor, { limit = 5 } = {}) {
  const { rows } = await pool.query(
    `SELECT ${LEAD_COLS}, count(*) OVER () AS total ${FROM_LEADS}
      WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND l.assigned_broker_id = $2 AND l.follow_up_status = 'open'
      ORDER BY l.next_follow_up_at LIMIT $3`,
    [actor.agency_id, actor.id, limit]
  );
  return { rows, total: rows[0]?.total || 0 };
}

/** Managers' pipeline: leads per stage and overdue follow-ups per broker (null for a broker). */
async function pipeline(pool, actor, { now = new Date() } = {}) {
  if (!Authz.canManageLeads(actor)) return null;
  const stages = await pool.query("SELECT stage, count(*)::int AS n FROM leads WHERE " + Vis.leads("leads") + " AND agency_id = $1 GROUP BY stage", [actor.agency_id]);
  const overdue = await pool.query(
    `SELECT l.assigned_broker_id AS broker_id, b.name, count(*)::int AS n
       FROM leads l LEFT JOIN brokers b ON b.id = l.assigned_broker_id AND b.agency_id = l.agency_id
      WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND l.stage NOT IN ${Stages.CLOSED_SQL} AND COALESCE(l.follow_up_kind, 'call') = 'call' AND l.follow_up_status = 'open' AND l.next_follow_up_at < $2
      GROUP BY l.assigned_broker_id, b.name ORDER BY n DESC`,
    [actor.agency_id, now.toISOString()]
  );
  const byStage = Object.fromEntries(Stages.STAGES.map((s) => [s, 0]));
  for (const r of stages.rows) byStage[r.stage] = r.n;
  // The VIP and Portal cards: VIP leads the viewer can see, and Portal enquiries nobody has taken yet.
  const vip = await pool.query("SELECT count(*)::int AS n FROM leads WHERE " + Vis.leads("leads") + " AND agency_id = $1 AND is_private", [actor.agency_id]);
  const portal = await pool.query("SELECT count(*)::int AS n FROM portal_enquiries WHERE agency_id = $1 AND assigned_broker_id IS NULL AND lead_id IS NULL", [actor.agency_id]);
  return { stages: byStage, overdue: overdue.rows, vip: vip.rows[0].n, portal: portal.rows[0].n };
}

/** Distinct lead sources for filter dropdowns (built-in + intake + cold call sheets). */
async function distinctSources(pool, agencyId) {
  const builtIn = Stages.SOURCES.map(([enName]) => enName);
  const [intakeSources, sheetSources] = await Promise.all([
    require("../leadIntake").sourcesFor(pool, agencyId).catch(() => []),
    pool.query("SELECT DISTINCT source_label FROM cold_call_sheets WHERE agency_id = $1 AND source_label IS NOT NULL ORDER BY source_label", [agencyId]).then((r) => r.rows.map((x) => x.source_label)).catch(() => [])
  ]);
  return [...new Set([...builtIn, ...intakeSources, ...sheetSources].filter(Boolean))];
}

/** Active brokers for the assign lists: open clients (stage not won or lost) and when they are away until. */
async function brokersWithLoad(pool, agencyId) {
  const { rows } = await pool.query(
    `SELECT b.id, b.name, b.team_lead_id, b.away_until,
            (SELECT count(*)::int FROM leads l WHERE ${Vis.leads("l")} AND l.agency_id = b.agency_id AND l.assigned_broker_id = b.id AND l.stage NOT IN ${Stages.CLOSED_SQL}) AS open_leads
       FROM brokers b WHERE b.agency_id = $1 AND b.is_active AND lower(b.role) <> 'data_entry' ORDER BY b.name`, [agencyId]);
  return rows;
}

/** Active agency members who can be selected in the "Added by" filter. */
async function creatorsFor(pool, agencyId) {
  const { rows } = await pool.query("SELECT id, name, role FROM brokers WHERE agency_id = $1 AND is_active ORDER BY name, id", [agencyId]);
  return rows;
}

module.exports = { getLead, findByPhone, scopeWhere, HOME_SHOWING_AT, openShowingAt, visibleNames, findByName, windowFilter, queueByBroker, countTabs, listLeads, refExists, dueFollowUps, pipeline, distinctSources, brokersWithLoad, creatorsFor };
