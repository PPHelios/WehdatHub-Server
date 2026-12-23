// services/leadRules.js — Lead response rules and the team's availability (Release A, R3). Managers switch the rule on
// per agency with the waiting minutes and working hours (domain/leadRules.js). A lead someone else gave a broker
// carries a deadline (leads.response_due_at); a scheduler job moves a lead still uncontacted at its deadline to the
// next available broker (fewest open leads, rotation breaks ties, never one who already let it
// pass), tells the new broker, the old one and the managers, and stops after max_jumps (the managers decide then).
// Also: a broker's "away until" date, the managers' per-broker notification switches, and speed-to-lead per broker.
"use strict";

const Rules = require("../domain/leadRules");
const Card = require("../domain/leadCard");
const Notifications = require("../lib/notifications");
const { MANAGER_ROLES } = require("../lib/authz");
const Vis = require("../lib/visibility");
const Stages = require("../domain/leadStages");

const BATCH = 100;
const DAY = 24 * 3600 * 1000;
const BROKER_COLS = "id, agency_id, name, role, is_active, preferred_lang, phone_number, phone_normalized, notify_prefs, away_until, team_lead_id";
const SWITCHABLE = [...Notifications.KINDS, ...Notifications.DAILY_KINDS];

const isManager = (b) => MANAGER_ROLES.includes(String(b?.role || "").toLowerCase());
const en = (b) => b?.preferred_lang === "en";
const L = (b, ar, eng) => (en(b) ? eng : ar);
const leadUrl = (lead) => `/app/leads/${Card.refLabel(lead.ref)}`;

async function getRules(db, agencyId) {
  const { rows } = await db.query("SELECT lead_rules FROM agencies WHERE id = $1", [agencyId]);
  return Rules.rulesOf(rows[0]?.lead_rules);
}

/** Saves the managers' form: { ok, rules } | { error, field }. */
async function saveRules(pool, manager, input) {
  if (!isManager(manager)) return { error: "forbidden" };
  const denied = await require("../lib/entitlements").assertAllowed(pool, manager, "leadRules");
  if (denied) return denied;
  const r = Rules.rulesFields(input);
  if (r.error) return r;
  await pool.query("UPDATE agencies SET lead_rules = $2::jsonb WHERE id = $1", [manager.agency_id, JSON.stringify(r.fields)]);
  // Switching off drops the open deadlines, so nothing jumps later from an old setting.
  if (!r.fields.enabled) await pool.query("UPDATE leads SET response_due_at = NULL WHERE agency_id = $1 AND response_due_at IS NOT NULL", [manager.agency_id]);
  return { ok: true, rules: Rules.rulesOf(r.fields) };
}

/** The deadline for a lead assigned now, or null when the agency's rule is off. */
async function deadlineFor(db, agencyId, now = new Date()) {
  const rules = await getRules(db, agencyId);
  return rules.enabled ? Rules.dueAt(rules, now) : null;
}

/** Cairo midnight at the start of "YYYY-MM-DD" (Egypt has summer time, so the offset is read for that day). */
function cairoMidnight(day) {
  const utc = Date.parse(`${day}T00:00:00Z`);
  const offset = Rules.cairo(new Date(utc)).hour; // 2 or 3
  return new Date(utc - offset * 3600 * 1000);
}

/** A manager marks one of their brokers away until a day (back that day), or clears it with an empty day. */
async function setAway(pool, manager, brokerId, day, { now = new Date() } = {}) {
  if (!isManager(manager)) return { error: "forbidden" };
  const denied = await require("../lib/entitlements").assertAllowed(pool, manager, "leadRouting");
  if (denied) return denied;
  let until = null;
  if (day) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day)) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) return { error: "away_date" };
    until = cairoMidnight(String(day));
    if (until.getTime() <= now.getTime() || until.getTime() > now.getTime() + 366 * DAY) return { error: "away_date" };
  }
  if (!UUID_RE.test(String(brokerId || ""))) return { error: "not_found" };
  const rank = await require("../lib/authz").memberDenied(pool, manager, brokerId);
  if (rank) return rank;
  const { rows } = await pool.query("UPDATE brokers SET away_until = $3 WHERE id = $1 AND agency_id = $2 AND is_active RETURNING id, name, away_until", [
    brokerId,
    manager.agency_id,
    until ? until.toISOString() : null
  ]);
  return rows[0] ? { ok: true, broker: rows[0] } : { error: "not_found" };
}

/** The managers' switches: kinds a broker gets in the inbox only (never sent). */
async function setSwitches(pool, manager, brokerId, off) {
  if (!isManager(manager)) return { error: "forbidden" };
  if (!UUID_RE.test(String(brokerId || ""))) return { error: "not_found" };
  const rank = await require("../lib/authz").memberDenied(pool, manager, brokerId);
  if (rank) return rank;
  const clean = [...new Set([].concat(off ?? []).filter((k) => SWITCHABLE.includes(k)))];
  const { rows } = await pool.query(
    "UPDATE brokers SET notify_prefs = notify_prefs || jsonb_build_object('off', $3::jsonb) WHERE id = $1 AND agency_id = $2 RETURNING id, name",
    [brokerId, manager.agency_id, JSON.stringify(clean)]
  );
  return rows[0] ? { ok: true, broker: rows[0], off: clean } : { error: "not_found" };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** P2: the agency's lead routing: { round_robin, order: [broker ids], last }. */
async function routingOf(db, agencyId) {
  const { rows } = await db.query("SELECT lead_routing FROM agencies WHERE id = $1", [agencyId]);
  const r = rows[0]?.lead_routing || {};
  return { round_robin: r.round_robin !== false, order: Array.isArray(r.order) ? r.order.filter((id) => UUID_RE.test(id)) : [], last: UUID_RE.test(r.last || "") ? r.last : null };
}

/** The managers' switch and order (broker ids, first gets the next lead). */
async function saveRouting(pool, manager, { roundRobin, order }) {
  if (!isManager(manager)) return { error: "forbidden" };
  const denied = await require("../lib/entitlements").assertAllowed(pool, manager, "leadRouting");
  if (denied) return denied;
  const { rows } = await pool.query("SELECT id, role FROM brokers WHERE agency_id = $1 AND is_active", [manager.agency_id]);
  // Only brokers and team leads can be in the rotation; managers and the owner never are.
  const known = new Set(rows.filter((r) => !MANAGER_ROLES.includes(String(r.role || "").toLowerCase())).map((r) => r.id));
  const clean = [...new Set([].concat(order ?? []).filter((id) => known.has(id)))];
  const now = await routingOf(pool, manager.agency_id);
  const routing = { round_robin: Boolean(roundRobin), order: clean, last: now.last };
  await pool.query("UPDATE agencies SET lead_routing = $2::jsonb WHERE id = $1", [manager.agency_id, JSON.stringify(routing)]);
  return { ok: true, routing };
}

const OPEN_LOAD = `(SELECT count(*)::int FROM leads l WHERE ${Vis.leads("l")}
  AND l.assigned_broker_id = b.id AND l.agency_id = b.agency_id AND l.stage NOT IN ${Stages.CLOSED_SQL})`;
/** Active brokers in routing order with their open leads (stage not won or lost): the managers' list. */
async function routingList(db, agencyId) {
  const routing = await routingOf(db, agencyId);
  const { rows } = await db.query(
    `SELECT b.id, b.name, b.role, b.team_lead_id, b.away_until,
            ${OPEN_LOAD} AS open_leads
       FROM brokers b WHERE b.agency_id = $1 AND b.is_active AND lower(b.role) IN ('broker', 'team_lead')
      ORDER BY (lower(b.role) = 'broker') DESC, b.name, b.id`,
    [agencyId]
  );
  const pos = new Map(routing.order.map((id, i) => [id, i]));
  rows.sort((a, b) => (pos.has(a.id) ? pos.get(a.id) : 1e6) - (pos.has(b.id) ? pos.get(b.id) : 1e6));
  return { routing, brokers: rows };
}

/** Least open leads among eligible brokers. Break ties by configured rotation, or by longest since last lead. */
async function nextBroker(db, agencyId, { exclude = [], now = new Date(), advance = false } = {}) {
  const routing = await routingOf(db, agencyId);
  if (!routing.round_robin) return null;
  // The rotation takes brokers and team leads only: managers and the agency owner never get leads from it.
  const { rows } = await db.query(
    `SELECT ${BROKER_COLS}, ${OPEN_LOAD} AS open_leads FROM brokers b
      WHERE agency_id = $1 AND is_active AND NOT (id = ANY($2::uuid[])) AND (away_until IS NULL OR away_until <= $3)
        AND lower(role) IN ('broker', 'team_lead')
      ORDER BY open_leads, (lower(role) = 'broker') DESC, last_lead_at NULLS FIRST, name, id`,
    [agencyId, exclude, now.toISOString()]
  );
  let pick = rows[0] || null;
  if (routing.order.length && rows.length) {
    const pos = new Map(routing.order.map((id, i) => [id, i]));
    const ordered = [...rows].sort((a, b) => (pos.has(a.id) ? pos.get(a.id) : 1e6 + rows.indexOf(a)) - (pos.has(b.id) ? pos.get(b.id) : 1e6 + rows.indexOf(b)));
    const all = [...routing.order, ...ordered.filter((b) => !pos.has(b.id)).map((b) => b.id)];
    const start = routing.last ? all.indexOf(routing.last) + 1 : 0;
    const eligible = new Map(ordered.filter((b) => b.open_leads === rows[0].open_leads).map((b) => [b.id, b]));
    for (let i = 0; i < all.length; i++) {
      const id = all[(start + i) % all.length];
      if (eligible.has(id)) {
        pick = eligible.get(id);
        break;
      }
    }
  }
  if (pick && advance) await db.query("UPDATE agencies SET lead_routing = lead_routing || jsonb_build_object('last', $2::text) WHERE id = $1", [agencyId, pick.id]);
  return pick && { ...pick, routing_reason: "fewest_open" };
}

/** A broker's own rotation pointer: moved only when a lead really went to them (intake and ad leads). */
async function advanceRotation(db, agencyId, brokerId) {
  if (brokerId) await db.query("UPDATE agencies SET lead_routing = lead_routing || jsonb_build_object('last', $2::text) WHERE id = $1", [agencyId, brokerId]);
}

/**
 * The escalation step for a lead nobody has contacted in time: first the other brokers of the holder's team, then the
 * team lead, then nobody (null: the lead goes back to the managers). A holder with no team moves to the agency's next
 * broker (round robin), then nobody. A team lead holding a lead goes straight back to the managers. Managers and the
 * owner never take a lead through this step.
 */
async function nextStep(db, lead, { exclude = [], now = new Date() } = {}) {
  const holder = lead.assigned_broker_id ? await brokerOf(db, lead.agency_id, lead.assigned_broker_id) : null;
  if (!holder || isTeamLeadRole(holder)) return null;
  const free = `is_active AND NOT (id = ANY($2::uuid[])) AND (away_until IS NULL OR away_until <= $3)`;
  if (!holder.team_lead_id) return nextBroker(db, lead.agency_id, { exclude, now, advance: true });
  const { rows } = await db.query(
    `SELECT ${BROKER_COLS}, ${OPEN_LOAD} AS open_leads FROM brokers b WHERE agency_id = $1 AND team_lead_id = $4 AND lower(role) = 'broker' AND ${free}
      ORDER BY ${OPEN_LOAD}, last_lead_at NULLS FIRST, name, id LIMIT 1`,
    [lead.agency_id, exclude, now.toISOString(), holder.team_lead_id]
  );
  if (rows[0]) return { ...rows[0], routing_reason: "fewest_open_team" };
  const { rows: tl } = await db.query(`SELECT ${BROKER_COLS} FROM brokers WHERE agency_id = $1 AND id = $4 AND lower(role) = 'team_lead' AND ${free}`, [
    lead.agency_id,
    exclude,
    now.toISOString(),
    holder.team_lead_id
  ]);
  return tl[0] ? { ...tl[0], routing_reason: "team_lead_fallback" } : null;
}

const isTeamLeadRole = (b) => String(b?.role || "").toLowerCase() === "team_lead";

/** Scheduler step: moves every lead past its deadline. → { moved, stopped } */
async function moveOverdue(pool, { now = new Date(), limit = BATCH } = {}) {
  // The move and its messages are written together; sending is after the commit (Notifications.withOutbox).
  const out = await Notifications.withOutbox(pool, now, async (client, tell) => {
    const { rows } = await client.query(
      `SELECT * FROM leads
        WHERE ${Vis.leads("leads")} AND response_due_at IS NOT NULL AND response_due_at <= $1
        ORDER BY response_due_at, id LIMIT $2 FOR UPDATE SKIP LOCKED`,
      [now.toISOString(), limit]
    );
    const moved = [];
    const stopped = [];
    const rulesBy = new Map();
    for (const lead of rows) {
      const clear = () => client.query("UPDATE leads SET response_due_at = NULL WHERE id = $1", [lead.id]);
      // Contacted, moved on, or unassigned since: nothing to do.
      if (lead.stage !== "new" || lead.last_contact_at || !lead.assigned_broker_id) {
        await clear();
        continue;
      }
      if (!rulesBy.has(lead.agency_id)) rulesBy.set(lead.agency_id, await getRules(client, lead.agency_id));
      const rules = rulesBy.get(lead.agency_id);
      if (!rules.enabled) {
        await clear();
        continue;
      }
      const { rows: past } = await client.query(
        "SELECT DISTINCT data->>'from' AS id FROM lead_events WHERE lead_id = $1 AND agency_id = $2 AND kind = 'assigned' AND data->>'reason' = 'no_response'",
        [lead.id, lead.agency_id]
      );
      const exclude = [lead.assigned_broker_id, ...past.map((r) => r.id).filter(Boolean)];
      // The escalation chain: the team's other brokers, the team lead, then back to the managers (no next = unassigned).
      const next = await nextStep(client, lead, { exclude, now });
      const due = next ? Rules.dueAt(rules, now) : null;
      const { rows: upd } = await client.query(
        `UPDATE leads SET assigned_broker_id = $2, assigned_at = $3, response_due_at = $4, response_jumps = response_jumps + 1,
                follow_up_reminded_at = NULL, updated_at = $5, version = version + 1
          WHERE id = $1 RETURNING *`,
        [lead.id, next?.id || null, next ? now.toISOString() : null, due ? due.toISOString() : null, now.toISOString()]
      );
      if (next) await client.query("UPDATE brokers SET last_lead_at = $2 WHERE id = $1", [next.id, now.toISOString()]);
      await client.query(
        `INSERT INTO lead_events (agency_id, lead_id, broker_id, kind, data, created_at)
         VALUES ($1, $2, NULL, 'assigned', $3, $4)`,
        [lead.agency_id, lead.id, JSON.stringify({ from: lead.assigned_broker_id, to: next?.id || null, to_name: next?.name || null, reason: "no_response", wait_minutes: rules.wait_minutes, routing_reason: next?.routing_reason, open_leads: next?.open_leads }), now.toISOString()]
      );
      if (next) moved.push({ lead: upd[0], from: lead.assigned_broker_id, to: next, rules });
      else stopped.push({ lead: upd[0], reason: "back", from: lead.assigned_broker_id });
    }
    for (const m of moved) await tellMove(client, tell, m);
    for (const s of stopped) await tellStop(client, tell, s);
    return { moved, stopped };
  });
  return { moved: out.moved.length, stopped: out.stopped.length };
}

async function brokerOf(pool, agencyId, id) {
  const { rows } = await pool.query(`SELECT ${BROKER_COLS} FROM brokers WHERE id = $1 AND agency_id = $2`, [id, agencyId]);
  return rows[0] || null;
}

async function tellMove(pool, tell, { lead, from, to, rules }) {
  const ref = Card.refLabel(lead.ref);
  const old = await brokerOf(pool, lead.agency_id, from);
  const mins = rules.wait_minutes;
  await tell(to, {
    kind: "assignment",
    dedupeKey: `lead_assigned:${lead.id}:${to.id}:${lead.version}`,
    title: L(to, `🧑‍💼 ليد جديد ليك: ${Card.displayName(lead, "ar")} · ${ref}`, `🧑‍💼 New lead for you: ${Card.displayName(lead, "en")} · ${ref}`),
    body: [Card.card(lead, { lang: en(to) ? "en" : "ar" }), L(to, `⏱️ كلّمه في خلال ${mins} دقيقة شغل، وإلا هيتحول لزميل.`, `⏱️ Contact them within ${mins} working minutes, or they move to a colleague.`)].join("\n"),
    url: leadUrl(lead),
    leadId: lead.id,
    push: { buttons: Notifications.leadButtons(to, lead) }
  });
  if (old) {
    await tell(old, {
      kind: "assignment",
      dedupeKey: `lead_moved:${lead.id}:${old.id}:${lead.version}`,
      title: L(old, `↪️ ${ref} اتحول لزميل`, `↪️ ${ref} moved to a colleague`),
      body: L(old, `محدش كلّمه في ${mins} دقيقة.`, `Nobody contacted them within ${mins} minutes.`),
      url: "/app/leads"
    });
  }
  for (const m of await Notifications.managersOf(pool, lead.agency_id)) {
    await tell(m, {
      kind: "manager_alert",
      dedupeKey: `lead_jump:${lead.id}:${lead.version}`,
      title: L(m, `↪️ ${ref} اتحول من ${old?.name || "—"} لـ ${to.name}`, `↪️ ${ref} moved from ${old?.name || "—"} to ${to.name}`),
      body: L(m, `مكلّمهوش في ${mins} دقيقة شغل.`, `Not contacted within ${mins} working minutes.`),
      url: leadUrl(lead),
      leadId: lead.id
    });
  }
}

async function tellStop(pool, tell, { lead, reason, from = null }) {
  const ref = Card.refLabel(lead.ref);
  const holder = await brokerOf(pool, lead.agency_id, from || lead.assigned_broker_id);
  if (reason === "back") {
    for (const m of await Notifications.managersOf(pool, lead.agency_id)) {
      await tell(m, {
        kind: "manager_alert",
        dedupeKey: `lead_back:${lead.id}:${lead.version}`,
        title: L(m, `↩️ ${ref} رجع للمدير: محدش كلّمه`, `↩️ ${ref} is back with managers: nobody contacted it`),
        body: L(m, `كان مع ${holder?.name || "—"} وفريقه. مش متسلم لحد دلوقتي.`, `It was with ${holder?.name || "—"} and their team. Unassigned for now.`),
        url: leadUrl(lead),
        leadId: lead.id
      });
    }
    return;
  }
  for (const m of await Notifications.managersOf(pool, lead.agency_id)) {
    await tell(m, {
      kind: "manager_alert",
      dedupeKey: `lead_jump_stop:${lead.id}:${lead.version}`,
      title: L(m, `⚠️ ${ref} لسه محدش كلّمه`, `⚠️ Nobody has contacted ${ref} yet`),
      body:
        reason === "max"
          ? L(m, `اتحول ${lead.response_jumps} مرات ولسه مع ${holder?.name || "—"}. حوّله بنفسك أو كلّمه.`, `It moved ${lead.response_jumps} times and is still with ${holder?.name || "—"}. Reassign or call them yourself.`)
          : L(m, `مفيش زميل متاح ياخده (الكل في إجازة أو اتجرب). لسه مع ${holder?.name || "—"}.`, `No colleague is available to take it (everyone is away or has tried). Still with ${holder?.name || "—"}.`),
      url: leadUrl(lead),
      leadId: lead.id
    });
  }
}

/**
 * Midway SLA warning (Phase 4): once an uncontacted new lead passes 50% of its response_due_at window
 * (and before it jumps), warn the current holder once with 1-tap [Called], [Follow-up], and [Status note] buttons.
 * Skipped if the broker already logged any update/activity since assignment.
 */
async function warnMidwaySla(pool, { now = new Date(), limit = BATCH } = {}) {
  // The stamp and its messages are written together; sending is after the commit (Notifications.withOutbox).
  return Notifications.withOutbox(pool, now, async (client, tell) => {
    const { rows } = await client.query(
      `SELECT l.*, a.lead_rules AS _lead_rules FROM leads l
         JOIN agencies a ON a.id = l.agency_id
        WHERE ${Vis.leads("l")}
          AND l.stage = 'new'
          AND l.last_contact_at IS NULL
          AND l.assigned_broker_id IS NOT NULL
          AND l.response_due_at IS NOT NULL
          AND l.response_due_at > $1
          AND l.sla_warning_sent_at IS NULL
          AND l.follow_up_status IS DISTINCT FROM 'open'
          AND coalesce(a.lead_rules->>'enabled', 'false') = 'true'
        ORDER BY l.response_due_at, l.id LIMIT $2 FOR UPDATE OF l SKIP LOCKED`,
      [now.toISOString(), limit]
    );
    const dueIds = [];
    for (const lead of rows) {
      const rules = Rules.rulesOf(lead._lead_rules);
      if (!Rules.inWorkHours(rules, now)) continue;
      const startAt = lead.assigned_at || lead.created_at;
      const startMs = new Date(startAt).getTime();
      const dueMs = new Date(lead.response_due_at).getTime();
      if (!(dueMs > startMs)) continue;
      if (lead.last_activity_at && new Date(lead.last_activity_at).getTime() > startMs) continue;
      const workElapsed = Rules.workMinutesBetween(rules, startAt, now);
      const workLeft = Rules.workMinutesBetween(rules, now, lead.response_due_at);
      const totalWork = workElapsed + workLeft;
      if (totalWork > 0 && workElapsed / totalWork >= 0.5) {
        lead._workLeft = workLeft;
        dueIds.push(lead);
      }
    }
    if (!dueIds.length) return { warned: 0 };
    await client.query("UPDATE leads SET sla_warning_sent_at = $2 WHERE id = ANY($1::uuid[])", [dueIds.map((r) => r.id), now.toISOString()]);
    let warned = 0;
    for (const lead of dueIds) {
      const holder = await brokerOf(client, lead.agency_id, lead.assigned_broker_id);
      if (!holder || !holder.is_active || Rules.awayNow(holder, now)) continue;
      const ref = Card.refLabel(lead.ref);
      const minsLeft = Math.max(1, lead._workLeft ?? Rules.minutesBetween(now, lead.response_due_at));
      await tell(holder, {
        kind: "assignment",
        dedupeKey: `sla_warn:${lead.id}:${lead.version}`,
        title: L(holder, `⏳ تذكير سريع: ${Card.displayName(lead, "ar")} (${ref}) هيتحوّل بعد ~${minsLeft} د`, `⏳ Quick heads-up: ${Card.displayName(lead, "en")} (${ref}) moves in ~${minsLeft}m`),
        body: L(holder, "لسه متسجّلش تواصل أو تحديث. اتصرف دلوقتي قبل التحويل:", "No call or update logged yet. Act now before auto-reassignment:"),
        url: leadUrl(lead),
        leadId: lead.id,
        push: { buttons: Notifications.leadButtons(holder, lead) },
        urgent: false
      });
      warned++;
    }
    return { warned };
  });
}

// The last warning comes this many working minutes before the move (or at once, when less is left by the time it runs).
const LAST_WARNING_MINUTES = 5;

/**
 * Last warning: a few working minutes before an uncontacted new lead moves to a colleague, its holder is told once more,
 * so the lead is never lost without a final heads-up. Same skips as the midway warning, plus away or switched-off holders.
 */
async function warnLastSla(pool, { now = new Date(), limit = BATCH } = {}) {
  return Notifications.withOutbox(pool, now, async (client, tell) => {
    const { rows } = await client.query(
      `SELECT l.*, a.lead_rules AS _lead_rules FROM leads l
         JOIN agencies a ON a.id = l.agency_id
        WHERE ${Vis.leads("l")}
          AND l.stage = 'new'
          AND l.last_contact_at IS NULL
          AND l.assigned_broker_id IS NOT NULL
          AND l.response_due_at IS NOT NULL
          AND l.response_due_at > $1
          AND l.sla_last_warning_sent_at IS NULL
          AND l.follow_up_status IS DISTINCT FROM 'open'
          AND coalesce(a.lead_rules->>'enabled', 'false') = 'true'
        ORDER BY l.response_due_at, l.id LIMIT $2 FOR UPDATE OF l SKIP LOCKED`,
      [now.toISOString(), limit]
    );
    const due = [];
    for (const lead of rows) {
      const rules = Rules.rulesOf(lead._lead_rules);
      if (!Rules.inWorkHours(rules, now)) continue;
      const startAt = lead.assigned_at || lead.created_at;
      if (lead.last_activity_at && new Date(lead.last_activity_at).getTime() > new Date(startAt).getTime()) continue;
      const workLeft = Rules.workMinutesBetween(rules, now, lead.response_due_at);
      if (workLeft > LAST_WARNING_MINUTES) continue;
      lead._workLeft = workLeft;
      due.push(lead);
    }
    if (!due.length) return { warned: 0 };
    // Stamped with the midway warning too: a short window never sends both one minute apart.
    await client.query("UPDATE leads SET sla_last_warning_sent_at = $2, sla_warning_sent_at = coalesce(sla_warning_sent_at, $2) WHERE id = ANY($1::uuid[])", [due.map((r) => r.id), now.toISOString()]);
    let warned = 0;
    for (const lead of due) {
      const holder = await brokerOf(client, lead.agency_id, lead.assigned_broker_id);
      if (!holder || !holder.is_active || Rules.awayNow(holder, now)) continue;
      const ref = Card.refLabel(lead.ref);
      const minsLeft = Math.max(1, lead._workLeft);
      await tell(holder, {
        kind: "assignment",
        dedupeKey: `sla_last:${lead.id}:${lead.version}`,
        title: L(holder, `⏰ آخر تنبيه: ${Card.displayName(lead, "ar")} (${ref}) هيروح لزميل بعد ${minsLeft} د`, `⏰ Last warning: ${Card.displayName(lead, "en")} (${ref}) moves to a colleague in ${minsLeft} min`),
        body: L(holder, "اتصل دلوقتي أو سجّل إنك كلّمته عشان يفضل معاك.", "Call now, or mark that you reached them, to keep this lead."),
        url: leadUrl(lead),
        leadId: lead.id,
        push: { buttons: Notifications.leadButtons(holder, lead) },
        urgent: true
      });
      warned++;
    }
    return { warned };
  });
}

/** The scheduler job entry (lib/jobs.js). */
const responseJob = () => ({
  name: "lead_response",
  everyMs: 60 * 1000,
  run: async ({ pool, now }) => {
    const d = new Date(now);
    const last = await warnLastSla(pool, { now: d });
    const w = await warnMidwaySla(pool, { now: d });
    const m = await moveOverdue(pool, { now: d });
    return { counts: { ...m, warned: w.warned, lastWarned: last.warned } };
  }
});

/**
 * Hourly: when an agency has leads nobody holds, its managers get one line with the count and the oldest. Jobs have no viewer, so private leads never count. → { agencies }
 */
async function unassignedDigest(pool, { now = new Date() } = {}) {
  const { rows } = await pool.query(
    `SELECT l.agency_id, count(*) FILTER (WHERE l.assigned_broker_id IS NULL)::int AS unassigned,
            count(*) FILTER (WHERE l.assigned_broker_id IS NOT NULL)::int AS uncontacted,
            min(l.created_at) FILTER (WHERE l.assigned_broker_id IS NULL) AS oldest
       FROM leads l
      WHERE ${Vis.leads("l")} AND l.stage NOT IN ${Stages.CLOSED_SQL}
        AND (l.assigned_broker_id IS NULL OR (${Stages.neverTriedSql("l.")}))
      GROUP BY l.agency_id`
  );
  // Keyed by the Cairo day and the two counts: the hourly job repeats an unchanged digest at most once a day, and a changed count sends at once.
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(now);
  let sent = 0;
  for (const r of rows) {
    const unassigned = r.unassigned || 0;
    if (!unassigned) continue; // no unassigned leads, no digest
    const oldest = r.oldest ? new Date(r.oldest).toISOString().slice(0, 10) : null;
    for (const m of await Notifications.managersOf(pool, r.agency_id)) {
      await Notifications.notifyBroker(pool, m, {
        kind: "manager_alert",
        dedupeKey: `unassigned_digest:${r.agency_id}:${day}:${unassigned}:${r.uncontacted || 0}`,
        title: L(m, `📥 ليدز مفيش حد مسكهم: ${unassigned} · لسه محدش كلّمهم: ${r.uncontacted}`, `📥 Unassigned leads: ${unassigned} · not contacted yet: ${r.uncontacted}`),
        body: oldest ? L(m, `الأقدم من ${oldest}.`, `Oldest from ${oldest}.`) : "",
        url: "/app/leads?tab=overdue",
        now
      });
      sent++;
    }
  }
  return { agencies: rows.length, sent };
}

/** The scheduler job entry: hourly. */
const unassignedJob = () => ({ name: "lead_unassigned_digest", everyMs: 60 * 60 * 1000, run: async ({ pool, now }) => ({ counts: await unassignedDigest(pool, { now: new Date(now) }) }) });

/**
 * Speed-to-lead per broker over the last `days`: leads contacted after someone gave them one (count, median minutes,
 * how many within the waiting minutes) and leads that moved away unanswered. → Map(broker_id → stats)
 */
async function speedToLead(pool, agencyId, { days = 30, since: sinceOpt = null, until = null, now = new Date(), waitMinutes = null } = {}) {
  const end = until ? new Date(until) : new Date(now);
  const sinceIso = (sinceOpt ? new Date(sinceOpt) : new Date(end.getTime() - days * DAY)).toISOString();
  const untilIso = end.toISOString();
  const wait = waitMinutes ?? (await getRules(pool, agencyId)).wait_minutes;
  const { rows } = await pool.query(
    `SELECT broker_id, count(*)::int AS n,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY (data->>'response_min')::numeric) AS median,
            count(*) FILTER (WHERE (data->>'response_min')::numeric <= $3)::int AS on_time
       FROM lead_events
      WHERE agency_id = $1 AND kind = 'contacted' AND undone_at IS NULL AND created_at >= $2 AND created_at < $4 AND data ? 'response_min' AND broker_id IS NOT NULL
      GROUP BY broker_id`,
    [agencyId, sinceIso, wait, untilIso]
  );
  const { rows: missed } = await pool.query(
    `SELECT data->>'from' AS broker_id, count(*)::int AS n FROM lead_events
      WHERE agency_id = $1 AND kind = 'assigned' AND data->>'reason' = 'no_response' AND created_at >= $2 AND created_at < $3 GROUP BY 1`,
    [agencyId, sinceIso, untilIso]
  );
  const out = new Map();
  const get = (id) => {
    if (!out.has(id)) out.set(id, { responded: 0, median: null, on_time: 0, missed: 0 });
    return out.get(id);
  };
  for (const r of rows) Object.assign(get(r.broker_id), { responded: r.n, median: r.median === null ? null : Math.round(Number(r.median)), on_time: r.on_time });
  for (const r of missed) if (r.broker_id) get(r.broker_id).missed = r.n;
  return out;
}

module.exports = { warnLastSla, SWITCHABLE, getRules, saveRules, deadlineFor, setAway, setSwitches, nextBroker, nextStep, advanceRotation,
  routingOf,
  saveRouting,
  routingList, warnMidwaySla, moveOverdue, responseJob, unassignedDigest, unassignedJob, speedToLead, cairoMidnight };
