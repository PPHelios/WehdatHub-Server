// services/today.js — The one Today for the app and the website: the broker's tasks (services/dailyDigest.js briefData) plus
// the soon-ending leases and the cards each role needs (old units, target, ops, commissions, approvals). A card with nothing in it is null, so
// Today stays short. Everything reads behind lib/visibility; unit status is never changed here (the person edits it or uses
// the unit's own buttons).
"use strict";

const Swallow = require("../lib/swallow");

const Digest = require("./dailyDigest");
const Leases = require("./leases");
const Owners = require("./unitOwners");
const Intake = require("./leadIntake");
const Urgency = require("../domain/urgency");
const Segments = require("../domain/segments");
const Describe = require("../domain/describe");
const Vis = require("../lib/visibility");
const Stages = require("../domain/leadStages");
const Authz = require("../lib/authz");
const { refLabel } = require("../domain/leadCard");

const MAX_TASKS = 20;
const CARD_ITEMS = 5;
const OLD_AFTER_DAYS = 21; // the "Still available?" question starts here (services/unitChecks.js)
const DAY = 24 * 3600 * 1000;
const VOUCHED = "COALESCE(l.confirmed_at, l.updated_at, l.created_at)";
const digits = (p) => String(p || "").replace(/[^0-9]/g, "");

function tasksOf(d) {
  const seen = new Set();
  const out = [];
  const add = (r, kind, extra = {}) => {
    if (!r || seen.has(r.ref)) return;
    seen.add(r.ref);
    out.push({ ref: refLabel(r.ref), name: r.name || null, kind, at: r.next_follow_up_at || null, unitCode: r.unit_code || null, phone: digits(r.phone_e164) || null, matches: r.n || null, ...extra });
  };
  for (const r of d.overdue) add(r, "late");
  for (const r of d.viewings) add(r, "viewing");
  for (const r of d.hot) add(r, "hot");
  for (const r of d.calls) add(r, "call");
  for (const r of d.matches) add(r, "matches");
  return out;
}

/** Who a person's cards cover: null = the agency, else the broker ids (a team lead: themselves and their team; a broker: themselves). */
async function scopeIds(pool, v) {
  if (Authz.isManager(v) || Authz.isDataEntry(v)) return null;
  if (Authz.isTeamLead(v)) {
    const { rows } = await pool.query("SELECT id FROM brokers WHERE agency_id = $1 AND team_lead_id = $2", [v.agency_id, v.id]);
    return [v.id, ...rows.map((r) => r.id)];
  }
  return [v.id];
}

/** Units nobody has confirmed for 21 days (asked or auto-hidden by the check), oldest first. */
async function oldUnits(pool, v, ids, now, limit = CARD_ITEMS, offset = 0) {
  const args = [v.agency_id, new Date(now.getTime() - OLD_AFTER_DAYS * DAY).toISOString(), limit];
  if (ids) args.push(ids);
  const page = args.push(offset);
  const { rows } = await pool.query(
    `SELECT l.*, ${VOUCHED} AS vouched, count(*) OVER()::int AS total FROM listings l
      WHERE ${Vis.units("l")} AND l.agency_id = $1 AND l.inventory_type IS DISTINCT FROM 'developer_model'
        AND ((l.status = 'active' AND ${VOUCHED} < $2) OR (l.status = 'archived' AND l.stale_hidden_at IS NOT NULL AND l.stale_asked_at >= ${VOUCHED}))${ids ? " AND l.broker_id = ANY($4::uuid[])" : ""}
      ORDER BY ${VOUCHED}, l.code LIMIT $3 OFFSET $${page}`,
    args
  );
  if (!rows.length) return null;
  const lang = v.preferred_lang === "en" ? "en" : "ar";
  return {
    total: rows[0].total,
    items: rows.map((u) => ({ code: u.code, line: Describe.compactLine(u, lang).replace(/\x60/g, ""), days: Math.floor((now.getTime() - new Date(u.vouched).getTime()) / DAY), hidden: u.status === "archived" }))
  };
}

/** Leads nobody holds, nobody contacted for a day, and overdue follow-ups: the agency (manager, owner) or the team (team lead). */
async function opsCard(pool, v, now, scope) {
  if (Authz.isDataEntry(v) || (!Authz.isManager(v) && !Authz.isTeamLead(v))) return null;
  if (scope === "team") {
    const counts = await require("./leads").countTabs(pool, v, homeLeadScope(v, scope), {
      uncontactedOld: { queue: "delayed-first-contact" }, overdue: { overdue: true, callsOnly: true }
    }, { now });
    return counts.overdue || counts.uncontactedOld ? { ...counts, team: true, membersOnly: true } : null;
  }
  const o = await Digest.opsFor(pool, Authz.isManager(v) ? { ...v, role: "manager" } : v, now);
  if (!o || !(o.unassigned || o.uncontactedOld || o.overdue)) return null;
  return { unassigned: o.unassigned, uncontactedOld: o.uncontactedOld, overdue: o.overdue, team: o.team };
}

/** Private-details requests and owner name changes waiting for a manager or the agency owner. */
async function approvalsCard(pool, v) {
  if (!Authz.isManager(v)) return null;
  const accessAllowed = !v.workspace || Segments.allows(v.workspace, "accessRequests");
  const [{ rows }, names] = await Promise.all([
    accessAllowed
      ? pool.query(
        `SELECT count(*)::int AS n FROM unit_access_requests r JOIN listings l ON l.id = r.listing_id WHERE ${Vis.units("l")} AND r.agency_id = $1 AND r.status = 'pending'`,
        [v.agency_id]
      )
      : Promise.resolve({ rows: [{ n: 0 }] }),
    Owners.pendingFor(pool, v).catch(() => [])
  ]);
  const access = rows[0].n;
  return access || names.length ? { access, names: names.length } : null;
}

/** The agency's "still available?" check (notify policy unit_check, services/unitChecks.js): the data entry units card follows it. */
async function unitCheckOn(pool, agencyId) {
  const { rows } = await pool.query("SELECT notify_policy FROM agencies WHERE id = $1", [agencyId]);
  return rows[0]?.notify_policy?.unit_check?.on !== false;
}

/** Cold call rows with status = call_back due today or overdue, assigned to the viewer. */
async function coldCallCallbacksFor(pool, viewer, now) {
  const dayEnd = Stages.cairoDayAt(now, 1, 0);
  const { callSlotSql } = require("./coldCalls");
  // Only callbacks with a number still worth dialling; show that number.
  const { rows } = await pool.query(
    `SELECT *, count(*) OVER ()::int AS total FROM (SELECT r.id, r.sheet_id, s.title AS sheet_title, r.name, r.callback_at, r.version,
            CASE ${callSlotSql("r")} WHEN 1 THEN r.phone_e164 WHEN 2 THEN r.phone2_e164 END AS phone_e164
       FROM cold_call_rows r
       JOIN cold_call_sheets s ON s.id = r.sheet_id AND s.agency_id = r.agency_id
      WHERE r.agency_id = $1 AND r.assigned_broker_id = $2 AND r.status = 'call_back'
        AND r.callback_at IS NOT NULL AND r.callback_at < $3 AND s.status = 'active') due
      WHERE phone_e164 IS NOT NULL
      ORDER BY callback_at ASC
      LIMIT 20`,
    [viewer.agency_id, viewer.id, dayEnd.toISOString()]
  );
  // total counts every due callback; the list itself is capped at 20.
  return { total: rows[0]?.total || 0, items: rows.map((r) => ({
    id: r.id,
    sheetId: r.sheet_id,
    sheetTitle: r.sheet_title,
    name: r.name || null,
    phone: digits(r.phone_e164) || null,
    callbackAt: r.callback_at ? new Date(r.callback_at).toISOString() : null,
    overdue: Boolean(r.callback_at && new Date(r.callback_at) < now),
    version: r.version
  })) };
}

/** Resolve Home scope before loading any performance metrics. */
/** The home scopes a viewer may switch between, the default first. */
function homeScopes(viewer) {
  const manager = Authz.isManager(viewer);
  const teamLead = Authz.isTeamLead(viewer);
  const solo = Authz.isAgencyOwner(viewer) && viewer.workspace?.mode === "solo";
  return solo ? ["me"] : manager ? ["agency", "me"] : teamLead ? ["team", "me"] : ["me"];
}

function homeScope(viewer, asked) {
  const allowed = homeScopes(viewer);
  return allowed.includes(asked) ? asked : allowed[0];
}

const scopeName = (scope, en) => scope === "agency" ? (en ? "Agency" : "الشركة") : scope === "team" ? (en ? "Team" : "الفريق") : (en ? "Me" : "أنا");

const homeLeadScope = (viewer, scope) => scope === "me" ? { brokerId: viewer.id } : scope === "team" ? { teamLeadId: "members" } : {};

function homeShowings(pool, viewer, asked, viewingTab, now, brokerId = null, limit = null) {
  return require("./leads").listLeads(pool, viewer, {
    // One broker replaces the scope (the team scope would ignore it); listLeads still limits what the viewer sees.
    ...(brokerId ? { brokerId } : homeLeadScope(viewer, homeScope(viewer, asked))), viewingTab, showingRows: true, limit
  }, { now });
}

/**
 * The home's numbers for one scope and window, each the list count behind its tap (services/leads.js listLeads), so they match.
 * Disjoint by design: unassigned; waiting over 1 h (assigned, no first contact); calls still ahead today; overdue calls from any day.
 * newLeads = uncontacted leads created in the window (not a tile; the brief and the mobile client still read it).
 */
/**
 * The "what needs attention" counts for a scope: one definition for the app's home (homeCounts) and the website's Today
 * list (web/todayCards.js), so both always show the same numbers.
 */
async function attentionCounts(pool, viewer, now, scope) {
  const Leads = require("./leads");
  const [tabs, quiet] = await Promise.all([Leads.countTabs(pool, viewer, homeLeadScope(viewer, scope), {
    calls_today: Leads.HOME_CALL_TABS.calls_today,
    overdue_calls: Leads.HOME_CALL_TABS.overdue_calls,
    unassigned: { queue: "unassigned" },
    waiting: { queue: "waiting-over-1h" },
    waitingOver24h: { queue: "delayed-first-contact" },
    viewings_today: Leads.HOME_CALL_TABS.viewings_today,
    overdue_viewings: Leads.HOME_CALL_TABS.overdue_viewings,
    uncontacted: { queue: "uncontacted" },
    no_next_step: { noNextStep: true },
    hot: Leads.HOME_CALL_TABS.hot,
    after_viewing: { afterViewing: true }
  }, { now }), quietBrokers(pool, viewer, now, scope)]);
  return { ...tabs, quiet_brokers: quiet };
}

/**
 * Brokers in the viewer's scope (the agency for managers, a team lead's members) who logged no lead update in 48 hours.
 * Only for those who look after others, on the agency or team view; 0 otherwise. Same update kinds as the dashboard.
 */
async function quietBrokers(pool, viewer, now, scope) {
  if (scope === "me") return 0;
  return (await quietBrokerNames(pool, viewer, now)).length;
}

/** Who those brokers are. */
async function quietBrokerNames(pool, viewer, now = new Date()) {
  const manager = Authz.isManager(viewer);
  if (!manager && !Authz.isTeamLead(viewer)) return [];
  const Discipline = require("../domain/discipline");
  const team = manager ? "" : "AND b.team_lead_id = $4";
  const args = [viewer.agency_id, new Date(now.getTime() - 48 * 3600 * 1000).toISOString(), Discipline.UPDATE_EVENT_KINDS, ...(manager ? [] : [viewer.id])];
  const { rows } = await pool.query(
    `SELECT b.name FROM brokers b
      WHERE b.agency_id = $1 AND b.is_active AND b.role = 'broker' ${team}
        AND EXISTS (SELECT 1 FROM leads l WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND l.assigned_broker_id = b.id AND l.stage NOT IN ${Stages.CLOSED_SQL})
        AND NOT EXISTS (SELECT 1 FROM lead_events e WHERE e.agency_id = $1 AND e.broker_id = b.id AND e.undone_at IS NULL
                         AND e.created_at >= $2 AND e.kind = ANY($3::text[])) ORDER BY b.name`,
    args
  );
  return rows.map((r) => r.name);
}

/** The lead counts behind the Home tiles, with the oldest item of the ones that show an age. */
function tileTabs() {
  const T = require("./leads").HOME_CALL_TABS;
  return {
    tabs: {
      overdue_calls: T.overdue_calls, calls_today: T.calls_today, viewings_today: T.viewings_today, overdue_viewings: T.overdue_viewings,
      hot: T.hot, after_viewing: { afterViewing: true }, no_next_step: { noNextStep: true },
      unassigned: { queue: "unassigned" }, waiting: { queue: "waiting-over-1h" }, waitingOverDay: { queue: "delayed-first-contact" },
      new_leads: { queue: "new-under-1h" }, stuck: { queue: "stuck" }, tomorrow: { queue: "viewings-tomorrow" }
    },
    oldest: { overdue_calls: "next_follow_up_at", after_viewing: "next_follow_up_at", hot: "hot_at", stuck: "last_activity_at", unassigned: "created_at", waiting: "created_at", new_leads: "created_at" }
  };
}

/** The app Home's lead counts, read once for both the tiles and the numbers: { tabs (as homeTiles reads them), quiet, kpi }. */
async function homeCounts(pool, viewer, now, window, scope) {
  const Leads = require("./leads");
  const { tabs, oldest } = tileTabs();
  const [t, quiet] = await Promise.all([
    Leads.countTabs(pool, viewer, homeLeadScope(viewer, scope), {
      ...tabs, uncontacted: { queue: "uncontacted" }, windowUncontacted: { queue: "uncontacted", ...Leads.windowFilter(window, now) }
    }, { now, oldest }),
    quietBrokers(pool, viewer, now, scope)
  ]);
  return { tabs: t, quiet, kpi: {
    calls: t.calls_today, overdue: t.overdue_calls, unassigned: t.unassigned, waiting: t.waiting, waitingOver24h: t.waitingOverDay, viewingsToday: t.viewings_today,
    overdueViewings: t.overdue_viewings, uncontacted: t.uncontacted, noNextStep: t.no_next_step, newLeads: t.windowUncontacted,
    hot: t.hot, afterViewing: t.after_viewing, quietBrokers: quiet
  } };
}

// Use the calendar's one-row-per-lead rule before paging the web agenda.
// A separate call can coexist with a calendar booking for the same person.
async function agendaTasks(pool, viewer, now, d, filter) {
  const empty = { overdue: [], viewings: [], hot: [], calls: [], matches: [] };
  if (filter === "calls") {
    return tasksOf({ ...empty, calls: d.calls, overdue: d.overdue.filter(r => r.follow_up_kind !== "viewing") });
  }
  const { rows } = await require("./leads").listLeads(pool, viewer, {
    brokerId: viewer.id, viewingTab: "today", showingRows: "agenda"
  }, { now });
  const upcoming = rows.map(r => ({ ...r, next_follow_up_at: r.at }));
  const past = d.viewings.filter(r => new Date(r.next_follow_up_at) < now);
  const viewings = tasksOf({ ...empty, viewings: [...upcoming, ...past] });
  if (upcoming.length) viewings[0].nextViewing = true;
  if (filter === "viewings") return viewings;
  const seen = new Set(viewings.map(t => t.ref));
  const others = tasksOf({ ...d, viewings: [] }).filter(t => !seen.has(t.ref) || t.kind === "call" || t.kind === "late");
  const timed = [...viewings, ...others.filter(t => t.kind === "call")];
  timed.sort((a, b) => new Date(a.at) - new Date(b.at));
  return [...timed, ...others.filter(t => t.kind !== "call")];
}

/** Today for one person: { counts, tasks, moreTasks, cards, coldCallCallbacks }. The app (api/today.js) and the website (web/routes/home.js) both use it. */
/** The sections of Today/Home that load separately; `failed` lists the ones that could not load, in this order. */
const SECTIONS = ["agenda", "ops", "approvals", "leases", "money", "oldUnits", "coldCalls"];

async function build(pool, viewer, now = new Date(), { taskOffset = 0, taskLimit = MAX_TASKS, agenda, scope } = {}) {
  const dataEntry = Authz.isDataEntry(viewer);
  // Each section loads on its own: one that fails is logged and named in `failed`, so the screen says so instead of looking empty.
  const failedSet = new Set();
  const part = (name, run, fallback) => Promise.resolve().then(run).catch((err) => {
    failedSet.add(name);
    return Swallow.logged(pool, `today.${name}`, fallback)(err);
  });
  const EMPTY = { viewings: [], calls: [], overdue: [], matches: [], hot: [], uncontacted: 0, target: null, commissions: null };
  const d = dataEntry ? EMPTY : await part("agenda", () => Digest.briefData(pool, viewer, now), EMPTY);
  const personal = agenda && scope === "me" && homeScope(viewer) !== "me";
  const ids = await scopeIds(pool, viewer);
  const Results = require("./coldCallResults");
  const [old, ops, approvals, leases, coldCallCallbacks, money, coldCallDue, coldCallCampaigns, tasks] = await Promise.all([
    dataEntry && (await unitCheckOn(pool, viewer.agency_id)) ? part("oldUnits", () => oldUnits(pool, viewer, ids, now), null) : null,
    personal ? null : part("ops", () => opsCard(pool, viewer, now, scope), null),
    personal ? null : part("approvals", () => approvalsCard(pool, viewer), null),
    part("leases", () => Leases.list(pool, viewer, { soon: true, now, page: { limit: 5, offset: 0 } }), []),
    part("coldCalls", () => coldCallCallbacksFor(pool, viewer, now), { total: 0, items: [] }),
    dataEntry ? null : part("money", () => require("./dealMoney").monthlySummary(pool, viewer, now), null),
    part("coldCalls", () => Results.dueCallsFor(pool, viewer, now), null),
    personal ? null : part("coldCalls", () => Results.campaignCards(pool, viewer, now), null),
    part("agenda", () => (agenda && !dataEntry ? agendaTasks(pool, viewer, now, d, agenda) : tasksOf(d)), [])
  ]);
  const failed = SECTIONS.filter((k) => failedSet.has(k));
  const t = d.target;
  const com = d.commissions;
  return {
    failed,
    counts: { followUpsToday: d.calls.length + d.viewings.length, viewings: d.viewings.length, newLeads: d.uncontacted, coldCallCallbacks: coldCallCallbacks.total },
    tasks: tasks.slice(taskOffset, taskOffset + taskLimit),
    coldCallCallbacks: coldCallCallbacks.items,
    // Counts and campaign names only: no client names or phones.
    coldCallDue,
    coldCallCampaigns,
    // Leases ending within 3 months and not yet handled (services/leases.js list); the Leases page has the rest.
    leases: leases.slice(0, 5).map((r) => ({ code: r.code, tenant: r.tenant_name, end: r.end.toISOString().slice(0, 10), daysLeft: r.daysLeft })),
    moreTasks: Math.max(0, tasks.length - taskOffset - taskLimit),
    cards: {
      oldUnits: old,
      target: t ? { deals: t.deals, commission: t.commission, targetDeals: t.target_deals, targetCommission: t.target_commission, daysLeft: t.month.days - t.month.dayOf + 1 } : null,
      ops,
      commissions: com && (com.overdue.length || com.registrations.length) ? { overdue: com.overdue.length, registrations: com.registrations.length } : null,
      approvals,
      money: money && !(personal && money.scope === "agency") && (money.paid.original.length || money.received?.original.length) ? money : null,
      moneyFollowUps: d.moneyFollowUps || [],
      moneyPayouts: d.moneyPayouts || [],
      moneyHandovers: d.moneyHandovers || []
    }
  };
}

/** Just the old units card (a data entry person's Units page shows it above the list). */
async function oldUnitsFor(pool, viewer, now = new Date()) {
  // Muting unit-check reminders hides the Home card, not the review list on the Units page.
  return oldUnits(pool, viewer, await scopeIds(pool, viewer), now);
}

/** The manager's agency lead queues (the home's agency items): each count and its split by broker (services/leads.js queueByBroker). */
async function agencyQueues(pool, viewer, now) {
  const Leads = require("./leads");
  const queues = { waiting: "waiting-over-1h", newUnder1h: "new-under-1h" };
  // Overdue is the same list as the "Overdue calls" tile: its card and breakdown join that tile.
  const filters = [...Object.entries(queues).map(([k, queue]) => [k, { queue }]), ["overdue", Leads.HOME_CALL_TABS.overdue_calls]];
  const entries = await Promise.all(filters.map(async ([k, f]) => [k, await Leads.queueByBroker(pool, viewer, f, { now })]));
  return Object.fromEntries(entries);
}

/** One queue's count and split, only for the given brokers (a team lead's team section: their own leads are left out). */
const ofBrokers = (q, brokerIds) => {
  const byBroker = q.byBroker.filter((b) => brokerIds.includes(b.id));
  return { total: byBroker.reduce((n, b) => n + b.count, 0), byBroker };
};

function summarizeIntake(channels = []) {
  const active = channels.filter((ch) => !ch.revoked_at);
  const down = active.filter((ch) => ch.status === "disconnected")
    .map((ch) => ({ id: ch.id, name: ch.name || ch.page_name, reason: ch.disconnect_reason || "token_invalid" }));
  const failedChannels = active.filter((ch) => ch.status !== "disconnected" && Number(ch.failed_recent) > 0)
    .map((ch) => ({ id: ch.id, name: ch.name, count: Number(ch.failed_recent) }));
  return { disconnected: down.length, failed: failedChannels.reduce((n, ch) => n + ch.count, 0), channels: down, ...(failedChannels.length ? { failedChannels } : {}) };
}

// Home cards that are one lead queue: the list that card opens, so the top lead is the first one of that list.
const QUEUE_OF = { unassigned: { queue: "unassigned" }, "waiting-over-1h": { queue: "waiting-over-1h" }, "uncontacted-old": { queue: "delayed-first-contact" }, "new-leads": { queue: "new-under-1h" } };

/**
 * Adds canNudge / canAssign (same rules as the assistant cards) and the oldest lead to the app's tiles that are a lead queue.
 * One lead per tile, in the Home's scope (lens); a late-calls nudge needs one held by someone else (the tile's byBroker).
 */
async function withLeadActions(pool, viewer, items, now, lens = {}) {
  const Leads = require("./leads");
  const LeadRules = require("./leadRules");
  const lead = Authz.isManager(viewer) || Authz.isTeamLead(viewer);
  const canAssign = lead && (!viewer.workspace || Segments.allows(viewer.workspace, "assignLeads"));
  const canNudge = lead && (!viewer.workspace || Segments.allows(viewer.workspace, "seeAll"));
  let brokers = null;
  const recommend = async (holderId) => {
    if (!canAssign) return null;
    brokers ||= (await LeadRules.routingList(pool, viewer.agency_id)).brokers;
    const nowMs = now.getTime();
    const ok = brokers.filter((b) => (!b.away_until || new Date(b.away_until).getTime() <= nowMs) && (!Authz.isTeamLead(viewer) || Authz.isManager(viewer) || b.id === viewer.id || b.team_lead_id === viewer.id));
    const pick = (ok.filter((b) => b.id !== holderId).length ? ok.filter((b) => b.id !== holderId) : ok)
      .sort((a, b) => Number(a.open_leads || 0) - Number(b.open_leads || 0) || a.name.localeCompare(b.name))[0];
    return pick ? { id: pick.id, name: pick.name } : null;
  };
  const stamps = ["follow_up_reminded_at", "nudged_at", "interest_nudged_at", "post_viewing_nudged_at", "link_silence_nudged_at", "sla_warning_sent_at"];
  return Promise.all(items.map(async (p) => {
    const q = p.id === "overdue" ? { ...Leads.HOME_CALL_TABS.overdue_calls, oldestFirst: "next_follow_up_at" } : QUEUE_OF[p.id];
    if (!q) return p;
    const { rows } = await Leads.listLeads(pool, viewer, { oldestFirst: true, ...lens, ...q, limit: 1, noTotal: true }, { now });
    const l = rows?.[0];
    const times = l ? stamps.map((k) => l[k]).filter(Boolean).map((d) => new Date(d).getTime()) : [];
    const rec = p.id === "unassigned" && l ? await recommend(l.assigned_broker_id) : null;
    const othersHold = p.byBroker ? p.byBroker.some((b) => b.id !== viewer.id) : Boolean(l?.assigned_broker_id && l.assigned_broker_id !== viewer.id);
    return {
      ...p,
      // Your own leads are never nudged, so "nudge all" needs a late follow-up held by someone else.
      canNudge: canNudge && (p.id !== "overdue" || othersHold),
      canAssign,
      ...(l ? { lead: { ref: refLabel(l.ref), version: Number(l.version || 1), assigneeId: (l.assigned_broker_id !== viewer.id && l.assigned_broker_id) || null, dueAt: l.next_follow_up_at ? new Date(l.next_follow_up_at).toISOString() : null, lastAutoReminderAt: times.length ? new Date(Math.max(...times)).toISOString() : null, recommendedBroker: rec } } : {})
    };
  }));
}

/** The list each tile opens, before the scope is added (the clients add mine/team as the scope says). */
const TILE_OPEN = {
  intake: { screen: "sources" },
  intake_failed: { screen: "sources", anchor: "intake-failures" },
  unassigned: { leads: { queue: "unassigned" } },
  claimable: { leads: { queue: "unassigned" } },
  waiting: { leads: { queue: "waiting-over-1h" } },
  new_leads: { leads: { queue: "new-under-1h" } },
  overdue_calls: { leads: { tab: "overdue_calls" } },
  calls_today: { leads: { tab: "calls_today" } },
  hot: { leads: { tab: "hot" } },
  after_viewing: { leads: { tab: "after_viewing" } },
  stuck: { leads: { queue: "stuck" } },
  no_next_step: { leads: { tab: "no_next_step" } },
  overdue_viewings: { calendar: "overdue" },
  viewings_today: { calendar: "today" },
  tomorrow: { leads: { queue: "viewings-tomorrow" } },
  quiet_brokers: { screen: "team" },
  approvals: { screen: "access-requests" },
  owner_names: { screen: "owners" },
  commissions: { screen: "commissions" },
  leases: { leases: { expired: { status: "expired" }, soon: { status: "soon" }, unassigned: { unassigned: true } } }
};

/**
 * The Home tiles for one scope: the only source for web and app (domain/urgency.js homeTiles decides the order and words).
 * Every count is the total of the list its tile opens, in the same scope. → { urgent, rest }
 * pre: what home() already read for this viewer (tabs, quiet, approvals, channels, leases, commissions), so it is not read twice.
 */
async function homeTiles(pool, viewer, now = new Date(), asked = null, pre = {}) {
  const Leads = require("./leads");
  const lang = viewer.preferred_lang === "en" ? "en" : "ar";
  const scope = homeScope(viewer, asked);
  const solo = viewer.workspace?.mode === "solo";
  const column = Urgency.homeColumn({ role: viewer.role, scope, solo });
  const evening = Digest.cairoDay(now).hour >= 17;
  if (column === "entry") {
    const [names, leases] = await Promise.all([Owners.pendingFor(pool, viewer), Leases.summary(pool, viewer, now)]);
    return Urgency.homeTiles({ column, counts: { owner_names: names.length }, leases: leaseTile(leases), open: TILE_OPEN, now, lang });
  }
  const manager = Authz.isManager(viewer);
  const lens = homeLeadScope(viewer, scope);
  const company = column === "company";
  const canTake = column === "me" && !manager && viewer.workspace?.brokersWorkSharedLeads === true
    && Authz.canClaimLead(viewer, { agency_id: viewer.agency_id, assigned_broker_id: null, stage: "new", is_private: false });
  const sourcesAllowed = (company || solo) && manager && (!viewer.workspace || Segments.allows(viewer.workspace, "sources"));
  const [tabs, claimable, quiet, approvals, channels, leaseSummary, commissions] = await Promise.all([
    pre.tabs !== undefined ? pre.tabs : Leads.countTabs(pool, viewer, lens, tileTabs().tabs, { now, oldest: tileTabs().oldest }),
    canTake ? Leads.countTabs(pool, viewer, {}, { claimable: { queue: "unassigned" } }, { now, oldest: { claimable: "created_at" } }) : null,
    pre.quiet !== undefined ? pre.quiet : quietBrokers(pool, viewer, now, scope),
    company ? (pre.approvals !== undefined ? pre.approvals : approvalsCard(pool, viewer)) : null,
    sourcesAllowed ? (pre.channels !== undefined ? pre.channels : Intake.listForAgency(pool, viewer.agency_id)) : [],
    pre.leases !== undefined ? pre.leases : Leases.summary(pool, viewer, now, scope === "agency" || solo ? "agency" : scope),
    (company || solo) && manager ? (pre.commissions !== undefined ? pre.commissions : require("./commissions").briefItems(pool, viewer.agency_id, { now })) : null
  ]);
  // A late showing's age comes from the first row of its own list (a min() there would repeat a costly subquery).
  // Agency-wide leases nobody follows show in company and solo only.
  const leases = { ...leaseSummary, unassignedLeases: company || solo ? leaseSummary.unassignedLeases : 0 };
  const lateShowing = tabs.overdue_viewings ? (await homeShowings(pool, viewer, scope, "overdue", now, null, 1)).rows?.[0] : null;
  const intake = summarizeIntake(channels || []);
  const counts = {
    ...tabs,
    unassigned: company ? tabs.unassigned : 0,
    claimable: claimable?.claimable || 0,
    quiet_brokers: quiet,
    approvals: approvals?.access || 0,
    owner_names: approvals?.names || 0,
    intake: intake.disconnected,
    intake_failed: intake.failed,
    commissions: Number(commissions?.overdue?.length || 0) + Number(commissions?.registrations?.length || 0)
  };
  const oldest = {
    overdue_calls: tabs.overdue_callsOldest, after_viewing: tabs.after_viewingOldest, hot: tabs.hotOldest, stuck: tabs.stuckOldest,
    unassigned: tabs.unassignedOldest, waiting: tabs.waitingOldest, new_leads: tabs.new_leadsOldest, claimable: claimable?.claimableOldest,
    overdue_viewings: lateShowing?.at || null
  };
  for (const k of Object.keys(oldest)) if (!oldest[k]) delete oldest[k];
  return Urgency.homeTiles({ column, counts, oldest, leases: leaseTile(leases), waitingOverDay: tabs.waitingOverDay > 0, canTake, evening, open: TILE_OPEN, now, lang });
}

/** Leases are urgent when one expired or ends within 7 days; their three numbers stay apart. */
const leaseTile = (l) => l ? { expired: l.expiredLeases || 0, soon: l.leasesSoon || 0, unassigned: l.unassignedLeases || 0, endingWithin7: l.nearestLeaseDays !== null && l.nearestLeaseDays !== undefined && l.nearestLeaseDays <= 7 } : null;

/**
 * The viewer's own next showing from now to an hour ahead (both ends included), soonest first, across midnight; shown on Team
 * and Company, which have no agenda. → { ref, name, at } | null
 */
async function reminderFor(pool, viewer, now = new Date()) {
  const { rows } = await require("./leads").listLeads(pool, viewer, { brokerId: viewer.id, viewingTab: "soon", showingRows: true, limit: 1 }, { now });
  const r = rows?.[0];
  return r ? { ref: refLabel(r.ref), name: r.name || null, at: new Date(r.at).toISOString() } : null;
}

/** Search home, scoped independently of the displayed mobile role. */
async function home(pool, viewer, now = new Date(), { window = "week", scope: asked = null } = {}) {
  const { hour } = Digest.cairoDay(now);
  const evening = hour >= 17;
  const since = Stages.cairoDayAt(now, 0, 0).toISOString();
  const tomorrow = Stages.cairoDayAt(now, 1, 0).toISOString();
  const ids = await scopeIds(pool, viewer);
  const lang = viewer.preferred_lang === "en" ? "en" : "ar";
  if (Authz.isDataEntry(viewer)) {
    const from = require("./leads").windowFilter(window, now).windowFrom;
    const [units, recent, coldCallDue, added, coldOutputs, renames] = await Promise.all([
      (await unitCheckOn(pool, viewer.agency_id)) ? oldUnits(pool, viewer, ids, now, 3) : null,
      evening ? pool.query(
        `SELECT count(DISTINCT listing_code)::int AS n FROM operation_logs
          WHERE agency_id = $1 AND broker_id = $2 AND created_at >= $3 AND created_at < $4
            AND status = 'success' AND operation_type IN ('app_unit_edit', 'listing_confirmed', 'listing_status_active', 'listing_status_sold', 'listing_status_archived')`,
        [viewer.agency_id, viewer.id, since, tomorrow]
      ) : null,
      require("./coldCallResults").dueCallsFor(pool, viewer, now),
      pool.query(
        "SELECT count(*)::int AS n FROM listings l WHERE " + Vis.units("l") +
        " AND l.agency_id = $1 AND l.broker_id = $2 AND l.status = 'active' AND l.created_at >= $3 AND l.created_at < $4",
        [viewer.agency_id, viewer.id, from, now.toISOString()]
      ),
      require("./homePerformance").coldOutputs(pool, viewer, "me", { from, to: now.toISOString() }),
      Owners.pendingFor(pool, viewer)
    ]);
    void renames;
    const tiles = await homeTiles(pool, viewer, now).catch(Swallow.logged(pool, "today.tiles", null));
    // The leases assigned to them, so an ended one still has a way in.
    const { leasesSoon, expiredLeases, nearestLeaseDays } = await require("./leases").summary(pool, viewer, now);
    return { hour, units, tiles, failed: tiles ? [] : ["tiles"], leasesSoon, expiredLeases, nearestLeaseDays, coldCallDue, coldOutputs, unitsAdded: { from, to: now.toISOString(), total: added.rows[0].n }, completed: recent?.rows[0].n };
  }

  const manager = Authz.isManager(viewer);
  const teamLead = Authz.isTeamLead(viewer);
  // The lone owner (lib/workspace.js mode "solo") gets one list. A team lead's team section is the members' leads: their own are in mine.
  const solo = viewer.workspace?.mode === "solo";
  const memberIds = teamLead ? ids.filter((x) => x !== viewer.id) : null;
  const sectionIds = teamLead ? memberIds : ids;
  const scope = homeScope(viewer, asked);
  const sourcesAllowed = manager && (!viewer.workspace || Segments.allows(viewer.workspace, "sources"));
  const Leads = require("./leads");
  const [personal, ops, approvals, leaseSummary, intakeChannels, progress, nextDay, lists, newLeadsSeries] = await Promise.all([
    Digest.briefData(pool, viewer, now),
    opsCard(pool, viewer, now),
    approvalsCard(pool, viewer),
    Leases.summary(pool, viewer, now, scope),
    sourcesAllowed ? Intake.listForAgency(pool, viewer.agency_id).catch(() => []) : [],
    evening ? (
      manager
        ? pool.query(
          `SELECT count(*)::int AS n FROM deals d LEFT JOIN leads l ON l.id = d.lead_id AND l.agency_id = d.agency_id WHERE ${Vis.leads("l")} AND d.agency_id = $1 AND ${require("../lib/dealCounted").countedIn("d", "$2", "$3")}`,
          [viewer.agency_id, since, tomorrow]
        )
        : pool.query(
          `SELECT count(*)::int AS n FROM lead_events e JOIN leads l ON l.id = e.lead_id AND l.agency_id = e.agency_id
            WHERE ${Vis.leads("l")} AND e.agency_id = $1 AND COALESCE((e.data->>'credit')::uuid, e.broker_id) = ANY($2::uuid[])
              AND e.created_at >= $3 AND e.created_at < $4 AND e.kind = 'follow_up_done' AND e.undone_at IS NULL`,
          [viewer.agency_id, ids, since, tomorrow]
        )
    ) : null,
    evening ? pool.query(
      `SELECT count(*)::int AS n FROM leads l
        WHERE ${Vis.leads("l")} AND l.agency_id = $1
          AND ($2::uuid[] IS NULL OR l.assigned_broker_id = ANY($2::uuid[]))
          AND l.stage NOT IN ${Stages.CLOSED_SQL} AND l.follow_up_status = 'open' AND l.follow_up_kind = 'viewing'
          AND l.next_follow_up_at >= $3 AND l.next_follow_up_at < $4`,
      [viewer.agency_id, sectionIds, tomorrow, Stages.cairoDayAt(now, 2, 0).toISOString()]
    ) : null,
    // On Me the tiles are the viewer's own: no agency or team split.
    (manager || teamLead) && scope !== "me" ? agencyQueues(pool, viewer, now) : null,
    leadSeries(pool, viewer, scope === "agency" ? null : scope === "team" ? memberIds : [viewer.id], now)
  ]);
  const nextViewing = tasksOf({ ...personal, overdue: [] }).find((task) => task.kind === "viewing" && task.at && new Date(task.at) >= now) || null;
  // The home tiles are the list counts behind each tap (services/leads.js listLeads), so they match the list.
  // "Me" is the broker's view: its live card is the viewer's own new leads, not the ones waiting for a broker.
  const [counts, liveLeads, reminder] = await Promise.all([
    homeCounts(pool, viewer, now, window, scope),
    require("./liveLeads").forHome(pool, viewer, now, { own: scope === "me" && !solo }),
    scope === "me" ? null : reminderFor(pool, viewer, now).catch(Swallow.logged(pool, "today.reminder", null))
  ]);
  const { kpi } = counts;
  const tomorrowViewings = nextDay?.rows[0].n;
  const intake = summarizeIntake(intakeChannels);
  const com = personal.commissions;
  const commissions = com && (com.overdue.length || com.registrations.length)
    ? { overdue: com.overdue.length, registrations: com.registrations.length }
    : null;
  const { leasesSoon, expiredLeases, nearestLeaseDays, unassignedLeases } = leaseSummary;
  // The lead queues: the agency's for managers (and the solo owner), the team members' for a team lead; each carries its split by broker.
  const queues = teamLead && lists ? Object.fromEntries(Object.entries(lists).map(([k, q]) => [k, ofBrokers(q, memberIds)])) : lists;
  const agencyItems = queues && !solo ? {
    "waiting-over-1h": queues.waiting,
    overdue: queues.overdue,
    "new-leads": queues.newUnder1h
  } : {};
  // The tiles: one list decided here for web and app (homeTiles). A failure is named in `failed`, never an empty "all clear".
  // The same leases scope homeTiles would ask for (the solo owner's tiles read the agency's).
  const pre = { tabs: counts.tabs, quiet: counts.quiet, approvals, channels: intakeChannels, commissions: manager ? personal.commissions : null, ...(solo && scope !== "agency" ? {} : { leases: leaseSummary }) };
  const tiles = await homeTiles(pool, viewer, now, scope, pre).catch(Swallow.logged(pool, "today.tiles", null));
  const ACTION_ID = { unassigned: "unassigned", waiting: "waiting-over-1h", new_leads: "new-leads", overdue_calls: "overdue" };
  const actionItems = tiles ? [...tiles.urgent, ...tiles.rest].filter((t) => ACTION_ID[t.key])
    .map((t) => ({ id: ACTION_ID[t.key], key: t.key, byBroker: agencyItems[ACTION_ID[t.key]]?.byBroker })) : [];
  const { leadStages, advisoryTarget, closingSeries, developerPerformance, cashActivity, bookedCommission, personalCommission, coldOutputs } = require("./homePerformance");
  const range = scope === "agency" ? { since: new Date(Leads.windowFilter(window, now).windowFrom), until: now } : null;
  const commissionScope = scope === "agency" || solo ? { closingScope: "agency" } : scope === "me" ? { shareOnly: true } : null;
  const commissionTrends = commissionScope && (commissionScope.shareOnly || Authz.isAgencyOwner(viewer))
    ? Promise.all([{ bookedOnly: true }, { market: "primary", dealType: "sale" }].map((filter) =>
      require("./deals").commissionFigure(pool, viewer, { ...newLeadsSeries[window], ...commissionScope, ...filter }, window)))
      .then(([resale, primary]) => ({ resale, primary }))
    : null;
  const [tileActions, pipeline, leadCohort, targetProgress, closings, coldCallDue, coldCallCampaigns, developer, cash, booked, coldOutput, commissionTrendsResult] = await Promise.all([
    withLeadActions(pool, viewer, actionItems, now, homeLeadScope(viewer, scope)),
    range ? leadStages(pool, viewer, { now }) : null,
    range ? leadStages(pool, viewer, { created: range, now }) : null,
    advisoryTarget(pool, viewer, scope, now),
    closingSeries(pool, viewer, scope, newLeadsSeries[window]),
    scope === "me" ? require("./coldCallResults").dueCallsFor(pool, viewer, now) : null,
    scope === "agency" ? require("./coldCallResults").campaignCards(pool, viewer, now) : null,
    scope === "agency" ? developerPerformance(pool, viewer, { from: range.since.toISOString(), to: range.until.toISOString() }, now) : null,
    scope === "agency" ? cashActivity(pool, viewer, { from: range.since.toISOString(), to: range.until.toISOString() }) : null,
    scope === "agency" || solo ? bookedCommission(pool, viewer, newLeadsSeries[window])
      : scope === "me" ? personalCommission(pool, viewer, newLeadsSeries[window]) : null,
    coldOutputs(pool, viewer, scope, newLeadsSeries[window]),
    commissionTrends
  ]);
  // The app's inline actions (assign, nudge) ride on their tiles.
  const actionOf = Object.fromEntries(tileActions.map((a) => [a.key, a]));
  const decorate = (t) => {
    const a = actionOf[t.key];
    if (!a) return t;
    const byBroker = agencyItems[ACTION_ID[t.key]]?.byBroker;
    return { ...t, canNudge: a.canNudge, canAssign: a.canAssign, ...(a.lead ? { lead: a.lead } : {}), ...(byBroker ? { byBroker } : {}) };
  };
  const attention = { scope, scopeName: scopeName(scope, lang === "en"), scopes: homeScopes(viewer) };
  return {
    tiles: tiles ? { urgent: tiles.urgent.map(decorate), rest: tiles.rest.map(decorate) } : null,
    failed: tiles ? [] : ["tiles"],
    attention,
    reminder,
    liveLeads,
    hour, ops, tomorrowViewings, completed: progress?.rows[0].n,
    overdue: kpi.overdue, calls: kpi.calls, unassigned: kpi.unassigned, waitingOver1h: kpi.waiting, waitingOver24h: kpi.waitingOver24h, viewingsToday: kpi.viewingsToday, overdueViewings: kpi.overdueViewings, newLeads: kpi.newLeads, uncontacted: kpi.uncontacted, noNextStep: kpi.noNextStep, scope, nextViewing,
    intake, approvals, commissions, leasesSoon,
    newLeadsSeries,
    targetProgress,
    developer,
    cash,
    booked,
    commissionTrends: commissionTrendsResult,
    closings,
    expiredLeases,
    nearestLeaseDays,
    unassignedLeases,
    coldCallDue,
    coldCallCampaigns,
    coldOutputs: coldOutput,
    leadStages: range ? { pipeline, cohort: leadCohort, from: range.since.toISOString(), to: range.until.toISOString() } : null
  };
}

/** Time-series buckets of newly created leads (today = 6x4h, week = Saturday..Friday, month = 4 weeks from 1st of month) for the Home chart. */
async function leadSeries(pool, viewer, scopeBrokerIds, now, selected = null) {
  const todayStart = new Date(Stages.cairoDayAt(now, 0, 0));
  const weekStart = new Date(Stages.cairoDayAt(now, -Stages.cairoWeekBackDays(now), 0)); // Saturday, like the assistant's "this week"
  const monthStart = Stages.cairoMonthStart(now);
  const scopeSql = scopeBrokerIds ? " AND l.assigned_broker_id = ANY($6::uuid[])" : "";
  // Counts per bucket are grouped in SQL: only the bucket counts come back, never every lead row.
  const bucketCounts = async (from, widthSec, buckets) => {
    const args = [viewer.agency_id, from.toISOString(), widthSec, buckets, now.toISOString(), ...(scopeBrokerIds ? [scopeBrokerIds] : [])];
    const { rows } = await pool.query(
      `SELECT least($4::int - 1, floor(extract(epoch FROM (l.created_at AT TIME ZONE 'Africa/Cairo') - ($2::timestamptz AT TIME ZONE 'Africa/Cairo')) / $3)::int) AS b, count(*)::int AS n
         FROM leads l
        WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND l.created_at >= $2 AND l.created_at < $5${scopeSql}
        GROUP BY 1`,
      args
    );
    const out = Array(buckets).fill(0);
    for (const r of rows) out[r.b] += r.n;
    return out;
  };
  const [todayBuckets, weekBuckets, monthBuckets] = await Promise.all([
    !selected || selected === "today" ? bucketCounts(todayStart, 4 * 3600, 6) : [],
    !selected || selected === "week" ? bucketCounts(weekStart, 86400, 7) : [],
    !selected || selected === "month" ? bucketCounts(monthStart, 7 * 86400, 4) : []
  ]);
  const dayNames = viewer.preferred_lang === "en"
    ? ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
    : ["أحد", "إثنين", "ثلاثاء", "أربعاء", "خميس", "جمعة", "سبت"];
  const weekLabels = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(Stages.cairoDayAt(now, i - Stages.cairoWeekBackDays(now), 0));
    const wd = new Date(d.toLocaleString("en-US", { timeZone: "Africa/Cairo" })).getDay();
    return dayNames[wd];
  });
  const monthLabels = viewer.preferred_lang === "en" ? ["W1", "W2", "W3", "W4"] : ["أ١", "أ٢", "أ٣", "أ٤"];
  return {
    today: { from: todayStart.toISOString(), to: now.toISOString(), labels: ["00", "04", "08", "12", "16", "20"], values: todayBuckets, total: todayBuckets.reduce((a, b) => a + b, 0) },
    week: { from: weekStart.toISOString(), to: now.toISOString(), labels: weekLabels, values: weekBuckets, total: weekBuckets.reduce((a, b) => a + b, 0) },
    month: { from: monthStart.toISOString(), to: now.toISOString(), labels: monthLabels, values: monthBuckets, total: monthBuckets.reduce((a, b) => a + b, 0) }
  };
}

// Web Home renders one window at a time, without loading the full mobile brief.
async function performance(pool, viewer, now, scope, window) {
  const ids = scope === "agency" ? null : scope === "team" ? (await scopeIds(pool, viewer)).filter(id => id !== viewer.id) : [viewer.id];
  const range = { from: require("./leads").windowFilter(window, now).windowFrom, to: now.toISOString() };
  const [series, closings] = await Promise.all([
    leadSeries(pool, viewer, ids, now, window),
    require("./homePerformance").closingSeries(pool, viewer, scope, range)
  ]);
  return { leads: series[window], ...closings };
}

async function overduePage(pool, viewer, offset) {
  if (!(await unitCheckOn(pool, viewer.agency_id))) return { total: 0, items: [] };
  return await oldUnits(pool, viewer, await scopeIds(pool, viewer), new Date(), 20, offset) || { total: 0, items: [] };
}

module.exports = { quietBrokerNames, homeTiles, reminderFor, summarizeIntake, homeScope, homeScopes, scopeName, homeLeadScope, attentionCounts, build, SECTIONS, tasksOf, oldUnitsFor, oldUnits, scopeIds, home, homeShowings, performance, overduePage, OLD_AFTER_DAYS };
