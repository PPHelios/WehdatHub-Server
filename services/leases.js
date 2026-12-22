// services/leases.js — Rental leases and renewals. A rented unit's lease (one per unit) is added right after a rent deal closes (or from the
// unit) by whoever may edit the unit, with the tenant (a lead) and the unit's owner linked. Reminders are automatic: 3 and 2 months before the
// end (to the broker, the broker's team lead and the managers) and 30 days before each yearly increase, until someone marks the lease handled
// (renewed, leaving, re-list). The `lease_reminders` job runs hourly and sends each reminder once (leases.reminded). Everyone sees the ones
// ending soon on Today, and the Leases list. The rules are in domain/leases.js.
"use strict";

const Lz = require("../domain/leases");
const Describe = require("../domain/describe");
const Notifications = require("../lib/notifications");
const Card = require("../domain/leadCard");
const { canEdit, canViewLead, isManager, isDataEntry, isTeamLead, MANAGER_ROLES } = require("../lib/authz");
const Vis = require("../lib/visibility");
const Phone = require("../domain/phone");
const { hidesAvatar } = require("../domain/avatars");
// Who acts on a lease: managers, the assigned person (data entry only this way), that person's team lead.
// A lease with nobody assigned falls back to whoever may edit the unit.
const canManage = (actor, listing, brokerId, teamLeadId = null) => Boolean(listing && listing.agency_id === actor.agency_id &&
  (isManager(actor) || (brokerId ? brokerId === actor.id || (isTeamLead(actor) && teamLeadId === actor.id) : !isDataEntry(actor) && canEdit(actor, listing))));

const teamLeadOf = async (db, agencyId, brokerId) => brokerId
  ? (await db.query("SELECT team_lead_id FROM brokers WHERE id = $1 AND agency_id = $2", [brokerId, agencyId])).rows[0]?.team_lead_id || null
  : null;

const mayManage = async (db, actor, listing, lease) => canManage(actor, listing, lease?.broker_id, isTeamLead(actor) ? await teamLeadOf(db, actor.agency_id, lease?.broker_id) : null);

async function canRead(db, actor, listing, lease) {
  if (!listing || listing.agency_id !== actor.agency_id) return false;
  if (!lease) return !isDataEntry(actor);
  return mayManage(db, actor, listing, lease);
}

const cairoDay = (d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

async function forListing(db, listing) {
  const { rows } = await db.query("SELECT * FROM leases WHERE listing_id = $1 AND agency_id = $2", [listing.id, listing.agency_id]);
  return rows[0] || null;
}

async function save(db, actor, listing, form) {
  if (!listing || listing.agency_id !== actor.agency_id) return { error: "forbidden" };
  if (listing.listing_type !== "rent") return { error: "not_rent" };
  const f = Lz.fromForm(form);
  if (f.error) return f;
  f.remind = true; // reminders are automatic: 3 and 2 months before the end
  let brokerId = actor.id;
  let dealLeadId = null;
  const existing = await forListing(db, listing);
  const attributed = form.dealId !== undefined && form.dealId !== null;
  if (attributed) {
    if (typeof form.dealId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(form.dealId)) return { error: "bad_deal" };
    const deal = (await db.query(`SELECT closing_broker_id, lead_id FROM deals WHERE id = $1 AND agency_id = $2 AND listing_id = $3
      AND deal_type = 'rent' AND status <> 'cancelled'`, [form.dealId, actor.agency_id, listing.id])).rows[0];
    if (!deal?.closing_broker_id || (!isManager(actor) && deal.closing_broker_id !== actor.id)) return { error: "bad_deal" };
    brokerId = deal.closing_broker_id;
    dealLeadId = deal.lead_id;
  } else if (existing ? !await mayManage(db, actor, listing, existing) : isDataEntry(actor) || !canEdit(actor, listing)) {
    return { error: "forbidden" };
  }
  // F10: "L-0042" (or "L-0042 Ahmed") names one of the agency's leads; the lead's name is kept as the tenant name.
  let tenantLeadId = null;
  const ref = f.tenant_name ? Card.parseRef(f.tenant_name.split(/\s/)[0]) : null;
  if (ref) {
    const lead = (await db.query(`SELECT l.id, l.name, l.ref, l.agency_id, l.assigned_broker_id, a.team_lead_id AS assignee_team_lead_id
      FROM leads l LEFT JOIN brokers a ON a.id = l.assigned_broker_id WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND l.ref = $2`, [actor.agency_id, ref])).rows[0];
    // Same answer for "no such lead" and "not yours", so a ref never reveals another broker's client.
    const allowed = lead && (lead.id === dealLeadId || lead.id === existing?.tenant_lead_id || canViewLead(actor, lead, await require("./leadScope").open(db, actor)));
    if (!allowed) return { error: "bad_tenant" };
    tenantLeadId = lead.id;
    f.tenant_name = `${Card.refLabel(lead.ref)}${lead.name ? ` ${lead.name}` : ""}`.slice(0, 120);
  }
  const typed = String(form.tenant_phone || "").trim();
  const digits = typed ? Phone.normalizePhone(typed) : null;
  if (typed && !digits) return { error: "tenant_phone" };
  // An untouched field keeps the saved number.
  const tenantPhone = form.tenant_phone === undefined ? existing?.tenant_phone || null : digits ? `+${digits}` : null;
  if (!tenantLeadId && !tenantPhone && !await ownerPhone(db, actor, listing)) return { error: "need_phone" };
  const { rows } = await db.query(
    `INSERT INTO leases (agency_id, listing_id, broker_id, tenant_name, start_date, months, rent, increase_pct, remind, tenant_lead_id, tenant_phone, deal_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $16, $18)
     ON CONFLICT (listing_id) DO UPDATE SET tenant_name = EXCLUDED.tenant_name, tenant_lead_id = EXCLUDED.tenant_lead_id, tenant_phone = EXCLUDED.tenant_phone, start_date = EXCLUDED.start_date,
       months = EXCLUDED.months, rent = EXCLUDED.rent, increase_pct = EXCLUDED.increase_pct, remind = EXCLUDED.remind,
       broker_id = CASE WHEN $11 THEN EXCLUDED.broker_id ELSE leases.broker_id END,
       deal_id = CASE WHEN $11 THEN EXCLUDED.deal_id WHEN leases.start_date = EXCLUDED.start_date THEN leases.deal_id ELSE NULL END,
       reminded = CASE WHEN leases.start_date = EXCLUDED.start_date AND leases.months = EXCLUDED.months THEN leases.reminded ELSE '{}' END,
       done_at = CASE WHEN leases.start_date = EXCLUDED.start_date AND leases.months = EXCLUDED.months THEN leases.done_at ELSE NULL END,
       done_kind = CASE WHEN leases.start_date = EXCLUDED.start_date AND leases.months = EXCLUDED.months THEN leases.done_kind ELSE NULL END,
       done_note = CASE WHEN leases.start_date = EXCLUDED.start_date AND leases.months = EXCLUDED.months THEN leases.done_note ELSE NULL END,
       updated_at = now()
     WHERE leases.agency_id = EXCLUDED.agency_id AND ($12 OR (NOT $11 AND leases.broker_id IS NOT DISTINCT FROM $17::uuid) OR leases.broker_id = $13 OR (leases.broker_id IS NULL AND $14)
       OR ($11 AND (leases.done_at IS NOT NULL OR (leases.start_date + leases.months * interval '1 month')::date < $15::date)))
     RETURNING *`,
    [actor.agency_id, listing.id, brokerId, f.tenant_name, f.start_date, f.months, f.rent, f.increase_pct, f.remind, tenantLeadId, attributed, isManager(actor), actor.id, canEdit(actor, listing), cairoDay(), tenantPhone, existing?.broker_id || null, attributed ? form.dealId : null]
  );
  if (!rows[0]) return { error: "forbidden" };
  // A new term replaces the row: keep the old one.
  if (existing && Lz.ymd(existing.start_date) !== f.start_date) {
    await db.query("INSERT INTO lease_history (agency_id, listing_id, data) VALUES ($1, $2, $3)", [actor.agency_id, listing.id, JSON.stringify({ ...existing, start_date: Lz.ymd(existing.start_date) })]);
  }
  await tellDataEntryChange(db, actor, listing, rows[0]);
  return { ok: true, lease: rows[0] };
}

/** F10: the leases where this lead is the tenant: [{ code, start_date, months, end }]. */
// Lead refs a broker can pick as a tenant: managers see the agency, brokers their own leads.
async function tenantChoices(db, broker) {
  const mgr = isManager(broker);
  const { rows } = await db.query(
    `SELECT ref, name FROM leads WHERE ${Vis.leads("leads")} AND agency_id = $1 ${mgr ? "" : "AND assigned_broker_id = $2"}
      ORDER BY (kind = 'tenant') DESC, last_activity_at DESC LIMIT 200`,
    mgr ? [broker.agency_id] : [broker.agency_id, broker.id]
  );
  return rows.map((r) => ({ label: `${Card.refLabel(r.ref)}${r.name ? ` ${r.name}` : ""}` }));
}

async function forTenant(db, agencyId, leadId) {
  const { rows } = await db.query(
    `SELECT z.*, l.code FROM leases z JOIN listings l ON l.id = z.listing_id WHERE ${Vis.units("l")} AND z.agency_id = $1 AND z.tenant_lead_id = $2 ORDER BY z.start_date DESC`,
    [agencyId, leadId]
  );
  return rows.map((r) => ({ ...r, end: Lz.endDate(r) }));
}

async function remove(db, actor, listing) {
  const lease = listing ? await forListing(db, listing) : null;
  // Removing is permanent: not for data entry.
  if (isDataEntry(actor) || !await mayManage(db, actor, listing, lease)) return { error: "forbidden" };
  await db.query("DELETE FROM leases WHERE listing_id = $1 AND agency_id = $2 AND broker_id IS NOT DISTINCT FROM $3::uuid", [listing.id, actor.agency_id, lease?.broker_id || null]);
  return { ok: true };
}

/** Lease ends in the next `days` days for the agency (managers): [{ code, tenant_name, end, broker_name, remind }]. */
async function upcoming(db, manager, { days = 90, now = new Date(), brokerId = null, teamLeadId = null } = {}) {
  if (!isManager(manager)) return null;
  const params = [manager.agency_id];
  const filter = personFilter(params, { brokerId, teamLeadId });
  const { rows } = await db.query(
    `SELECT z.*, l.code, b.name AS broker_name FROM leases z JOIN listings l ON l.id = z.listing_id LEFT JOIN brokers b ON b.id = z.broker_id
      WHERE ${Vis.units("l")} AND l.status <> 'deleted' AND z.agency_id = $1 AND z.done_at IS NULL ${filter}`,
    params
  );
  const today = Date.parse(`${cairoDay(now)}T00:00:00Z`);
  return rows
    .map((r) => ({ code: r.code, tenant_name: r.tenant_name, broker_id: r.broker_id, broker_name: r.broker_name, remind: r.remind, rent: r.rent === null ? null : Number(r.rent), end: Lz.endDate(r) }))
    .filter((r) => r.end.getTime() >= today && r.end.getTime() <= today + days * 24 * 3600 * 1000)
    .sort((a, b) => a.end - b.end);
}

function reminderText(lease, r, lang) {
  const en = lang === "en";
  const date = Lz.ymd(r.date);
  if (r.kind === "end") {
    return {
      title: en ? `🏠 ${lease.code}: lease ends ${date} (${r.days} days)` : `🏠 ${lease.code}: الإيجار بيخلص ${date} (بعد ${r.days} يوم)`,
      body: en ? `${r.key === "end60" ? "No action recorded yet. " : ""}Open the lease to message the tenant or the owner, then mark it handled.` : `${r.key === "end60" ? "لسه مفيش إجراء متسجل. " : ""}افتح العقد وابعت للمستأجر أو المالك على واتساب، وبعدين علّمه تمام.`
    };
  }
  const pct = lease.increase_pct === null ? null : Number(lease.increase_pct);
  const next = pct !== null && lease.rent !== null ? Math.round(Number(lease.rent) * Math.pow(1 + pct / 100, Number(r.key.slice(3)))) : null;
  return {
    title: en ? `📈 ${lease.code}: yearly rent increase on ${date}` : `📈 ${lease.code}: الزيادة السنوية للإيجار يوم ${date}`,
    body: pct !== null
      ? en
        ? `Increase ${pct}%${next ? `: new rent ${Describe.money(next, "en")}` : ""}. Remind the tenant and the owner.`
        : `زيادة ${pct}%${next ? `: الإيجار الجديد ${Describe.money(next, "ar")}` : ""}. فكّر المستأجر والمالك.`
      : en
        ? "Agree the new rent with the owner and the tenant."
        : "اتفق على الإيجار الجديد مع المالك والمستأجر."
  };
}

/** Who hears about a lease: its broker, that broker's team lead, and the agency's managers (all active). */
async function recipients(db, z) {
  const { rows } = await db.query(
    `SELECT id, agency_id, name, role, preferred_lang, phone_number, phone_normalized, notify_prefs, telegram_chat_id FROM brokers
      WHERE agency_id = $1 AND is_active AND (id = $2 OR lower(role) = ANY($3::text[]) OR id = (SELECT team_lead_id FROM brokers WHERE id = $2))`,
    [z.agency_id, z.broker_id, MANAGER_ROLES]
  );
  return z.is_private ? rows.filter((b) => String(b.role).toLowerCase() === "owner") : rows;
}

/** Sends the due reminders once (to the broker, the team lead and the managers). */
async function remindDue(db, { now = new Date() } = {}) {
  const { rows } = await db.query(
    `SELECT z.*, z.start_date::text AS start_key, l.code, l.status, l.is_private FROM leases z JOIN listings l ON l.id = z.listing_id WHERE ${Vis.allUnits()} AND l.status <> 'deleted' AND z.remind AND z.done_at IS NULL`
  );
  const today = cairoDay(now);
  let sent = 0;
  for (const z of rows) {
    for (const r of Lz.dueReminders(z, today)) {
      sent += await Notifications.withOutbox(db, now, async (client, tell) => {
        const to = await recipients(client, z);
        if (!to.length) return 0; // nobody to tell: leave it unclaimed for the next run
        // Claim first, so two instances never send twice, and only while the lease is still what was read above
        // (not extended, closed, handed to someone else or made private in the meantime).
        const claim = await client.query(
          `UPDATE leases z SET reminded = array_append(z.reminded, $2)
            WHERE z.id = $1 AND NOT ($2 = ANY(z.reminded)) AND z.remind AND z.done_at IS NULL
              AND z.start_date::text = $3 AND z.months = $4 AND z.broker_id IS NOT DISTINCT FROM $5
              AND EXISTS (SELECT 1 FROM listings l WHERE ${Vis.allUnits()} AND l.id = z.listing_id AND l.status <> 'deleted' AND l.is_private IS NOT DISTINCT FROM $6)
            RETURNING z.id`,
          [z.id, r.key, z.start_key, z.months, z.broker_id, z.is_private]
        );
        if (!claim.rows[0]) return 0;
        for (const broker of to) {
          const t = reminderText(z, r, broker.preferred_lang === "en" ? "en" : "ar");
          await tell(broker, { kind: "follow_up", dedupeKey: `lease:${z.id}:${Lz.ymd(Lz.endDate(z))}:${r.key}`, title: t.title, body: t.body, url: `/app/units/${encodeURIComponent(z.code)}#lease`, urgent: r.kind === "end" });
        }
        return to.length;
      }).catch((err) => {
        console.warn("Lease reminder not written:", err.message);
        return 0;
      });
    }
  }
  await alertUnassigned(db, now);
  return { sent };
}

/** After a rent deal closes: what the "Add lease" step starts with, or null (not a rent deal, no unit, or a lease already exists). */
async function promptFor(db, actor, deal) {
  if (!deal || deal.deal_type !== "rent" || deal.status === "cancelled" || !deal.unit_code) return null;
  const listing = await require("../lib/listingStore").findByCode(db, actor.agency_id, deal.unit_code);
  if (!listing || listing.listing_type !== "rent" || isDataEntry(actor) || !(isManager(actor) || deal.closing_broker_id === actor.id)) return null;
  const lease = await forListing(db, listing);
  // A lease that is handled or already ended does not block the prompt for the next rent deal on the unit.
  if (lease && !lease.done_at && Lz.endDate(lease).getTime() >= Date.parse(`${cairoDay()}T00:00:00Z`)) return null;
  return { code: listing.code, dealId: deal.id, tenant: deal.lead_ref ? Card.refLabel(deal.lead_ref) : deal.client_name || null, startDate: cairoDay(deal.closed_at ? new Date(deal.closed_at) : new Date()), rent: deal.price === null || deal.price === undefined ? null : Number(deal.price) };
}

const KINDS = ["renewed", "leaving", "relist", "dismissed"];
const validEnd = (end) => typeof end === "string" && /^\d{4}-\d{2}-\d{2}$/.test(end) && !Number.isNaN(Date.parse(end)) && Lz.ymd(end) === end;
const endMatch = "(start_date + months * interval '1 month')::date";
/** Marks a lease handled (reminders stop): the unit's editors and managers. */
async function done(db, actor, listing, kind, { note, end } = {}) {
  const lease = listing ? await forListing(db, listing) : null;
  if (!await mayManage(db, actor, listing, lease)) return { error: "forbidden" };
  if (!lease) return { error: "no_lease" };
  if (!KINDS.includes(kind)) return { error: "kind" };
  if ((kind === "dismissed" || end !== undefined) && !validEnd(end)) return { error: "end" };
  if (kind === "dismissed" && (typeof note !== "string" || !note.trim() || note.trim().length > 500)) return { error: "note" };
  const r = await db.query(`UPDATE leases SET done_at = now(), done_kind = $3, done_note = $4, updated_at = now()
    WHERE listing_id = $1 AND agency_id = $2 AND ($5::date IS NULL OR ${endMatch} = $5::date)
      AND broker_id IS NOT DISTINCT FROM $6::uuid RETURNING id`,
    [listing.id, actor.agency_id, kind, kind === "dismissed" ? note.trim() : null, end || null, lease.broker_id]);
  if (!r.rows[0]) return { error: await forListing(db, listing) ? "stale" : "no_lease" };
  await tellDataEntryChange(db, actor, listing, lease);
  return { ok: true };
}

async function extend(db, actor, listing, { months, end } = {}) {
  const current = listing ? await forListing(db, listing) : null;
  if (!await mayManage(db, actor, listing, current)) return { error: "forbidden" };
  if (!current) return { error: "no_lease" };
  if (!Number.isInteger(months) || months < 1 || months > 120) return { error: "months" };
  if (!validEnd(end)) return { error: "end" };
  const r = await db.query(`UPDATE leases SET months = months + $3, reminded = '{}', done_at = NULL,
    done_kind = NULL, done_note = NULL, remind = true, updated_at = now()
    WHERE listing_id = $1 AND agency_id = $2 AND months + $3 <= 120 AND ${endMatch} = $4::date
      AND broker_id IS NOT DISTINCT FROM $5::uuid RETURNING id`,
    [listing.id, actor.agency_id, months, end, current.broker_id]);
  if (r.rows[0]) {
    await tellDataEntryChange(db, actor, listing, current);
    return { ok: true };
  }
  const lease = await forListing(db, listing);
  return { error: !lease ? "no_lease" : Lz.ymd(Lz.endDate(lease)) !== end ? "stale" : "months" };
}

// The dashboard's broker or team filter, shared by the card, the insight and the list so their numbers agree. $1 is the agency.
function personFilter(params, { brokerId, teamLeadId }) {
  if (brokerId) return `AND z.broker_id = $${params.push(brokerId)}`;
  if (!teamLeadId) return "";
  const n = params.push(teamLeadId);
  return `AND z.broker_id IN (SELECT id FROM brokers WHERE agency_id = $1 AND (id = $${n} OR team_lead_id = $${n}))`;
}

function listScope(actor, scope) {
  const mgr = isManager(actor);
  const scoped = scope === "me" || scope === "team";
  const params = mgr && !scoped ? [actor.agency_id] : [actor.agency_id, actor.id];
  const scopeFilter = scope === "me" ? "AND z.broker_id = $2" : scope === "team" ? "AND b.team_lead_id = $2" : mgr ? "" : isTeamLead(actor) ? "AND (z.broker_id = $2 OR b.team_lead_id = $2)" : "AND z.broker_id = $2";
  const endDate = "(z.start_date + z.months * interval '1 month')::date";
  return { params, scopeFilter, endDate };
}

// Nobody to follow up: no broker, or the broker was deactivated.
const UNASSIGNED = "(z.broker_id IS NULL OR NOT COALESCE(b.is_active, false))";

async function unassignedCount(db, actor) {
  if (!isManager(actor)) return 0;
  const { rows } = await db.query(
    `SELECT count(*)::int AS n FROM leases z JOIN listings l ON l.id = z.listing_id AND l.agency_id = z.agency_id
       LEFT JOIN brokers b ON b.id = z.broker_id AND b.agency_id = z.agency_id
      WHERE ${Vis.units("l")} AND l.status <> 'deleted' AND z.agency_id = $1 AND z.done_at IS NULL AND ${UNASSIGNED}`, [actor.agency_id]);
  return rows[0].n;
}

// Home counts both buckets in one pass, without fetching names or photos.
async function summary(db, actor, now, scope) {
  if (scope === "team" && !isTeamLead(actor)) return { expiredLeases: 0, leasesSoon: 0, nearestLeaseDays: null, unassignedLeases: 0 };
  const { params, scopeFilter, endDate } = listScope(actor, scope);
  const day = `$${params.push(cairoDay(now))}::date`;
  const { rows } = await db.query(
    `SELECT count(*) FILTER (WHERE days < 0)::int AS "expiredLeases",
            count(*) FILTER (WHERE days BETWEEN 0 AND 90)::int AS "leasesSoon",
            min(days) FILTER (WHERE days BETWEEN 0 AND 90) AS "nearestLeaseDays"
       FROM (SELECT ${endDate} - ${day} AS days
               FROM leases z JOIN listings l ON l.id = z.listing_id AND l.agency_id = z.agency_id
               LEFT JOIN brokers b ON b.id = z.broker_id AND b.agency_id = z.agency_id
              WHERE ${Vis.units("l")} AND l.status <> 'deleted' AND z.agency_id = $1 AND z.done_at IS NULL ${scopeFilter}) pending`, params);
  return { ...rows[0], unassignedLeases: await unassignedCount(db, actor) };
}

/**
 * The leases this person tracks, soonest end first: the broker's own, a team lead's team, all for managers.
 * [{ code, tenant_name, tenant_ref, broker_name, rent, end, daysLeft, done, doneKind }]; `soon` keeps only the ones ending within 90 days and not handled.
 */
async function list(db, actor, { soon = false, expired = false, days = 90, now = new Date(), page, scope, unassigned = false, brokerId = null, teamLeadId = null } = {}) {
  if (unassigned && !isManager(actor)) return [];
  if (scope === "team" && !isTeamLead(actor)) return [];
  const day = cairoDay(now);
  const { params, scopeFilter, endDate } = listScope(actor, scope);
  // Only a manager may look at another person's leases; anyone else keeps their own scope.
  const person = isManager(actor) ? personFilter(params, { brokerId, teamLeadId }) : "";
  const dayParam = soon || expired ? `$${params.push(day)}::date` : null;
  const dateFilter = expired ? `${endDate} < ${dayParam}` : soon ? `${endDate} BETWEEN ${dayParam} AND ${dayParam} + $${params.push(days)}::int` : null;
  const paging = page ? `LIMIT $${params.push(page.limit)} OFFSET $${params.push(page.offset)}` : "";
  const { rows } = await db.query(
    `SELECT z.start_date, z.months, z.tenant_name, z.rent, z.done_at, z.done_kind, z.done_note, z.broker_id, z.agency_id, z.tenant_phone, z.tenant_lead_id,
       EXISTS (SELECT 1 FROM deals d WHERE d.id = z.deal_id AND d.agency_id = z.agency_id AND d.status = 'cancelled') AS deal_cancelled,
       o.name AS owner_name, COALESCE(cardinality(o.phones), 0) AS owner_phones, l.details->>'owner_name' AS unit_owner_name, l.details->>'owner_phone' AS unit_owner_phone,
       b.is_active AS broker_active, b.team_lead_id,
       l.code, l.broker_id AS listing_broker_id, l.is_private, b.name AS broker_name, b.avatar_path, b.role AS broker_role, ld.ref AS tenant_ref
       FROM leases z JOIN listings l ON l.id = z.listing_id AND l.agency_id = z.agency_id
       LEFT JOIN brokers b ON b.id = z.broker_id AND b.agency_id = z.agency_id LEFT JOIN leads ld ON ld.id = z.tenant_lead_id AND ld.agency_id = z.agency_id
       LEFT JOIN unit_owners o ON o.id = l.owner_id AND o.agency_id = z.agency_id AND ${Vis.owners("o")}
      WHERE ${Vis.units("l")} AND l.status <> 'deleted' AND z.agency_id = $1 ${scopeFilter} ${person}
        ${unassigned ? `AND z.done_at IS NULL AND ${UNASSIGNED}` : ""}
        ${dayParam ? `AND z.done_at IS NULL AND ${dateFilter}` : ""}
      ORDER BY ${endDate}, l.id ${paging}`,
    params
  );
  const today = Date.parse(`${day}T00:00:00Z`);
  const write = await require("./unitRights").mayWrite(db, actor);
  const out = rows
    .map((r) => {
      const end = Lz.endDate(r);
      return { code: r.code, tenant_name: r.tenant_name, tenant_ref: r.tenant_ref ? Card.refLabel(r.tenant_ref) : null, broker_name: r.broker_name,
        broker_id: r.broker_id, unassigned: !r.broker_id || !r.broker_active, dealCancelled: r.deal_cancelled,
        ownerName: r.owner_name || r.unit_owner_name || null, hasOwnerPhone: r.owner_phones > 0 || !!r.unit_owner_phone, hasTenantPhone: !!(r.tenant_phone || r.tenant_lead_id),
        broker_avatar_hidden: hidesAvatar(r.broker_role), broker_avatar_url: !r.avatar_path || hidesAvatar(r.broker_role) ? null : require("../lib/supabase").photoUrl(r.avatar_path),
        startDate: Lz.ymd(r.start_date), months: r.months,
        canManage: write && canManage(actor, { agency_id: r.agency_id, broker_id: r.listing_broker_id, is_private: r.is_private }, r.broker_id, r.team_lead_id),
        rent: r.rent === null ? null : Number(r.rent), end, daysLeft: Math.round((end.getTime() - today) / 86400000), done: !!r.done_at, doneKind: r.done_kind || null, doneNote: r.done_note || null };
    });
  return out;
}

/**
 * Who can be messaged about a lease, for the WhatsApp buttons: the tenant (the linked lead) and the unit's owner. The owner's
 * number follows the same secret-details rule and daily cap as the unit's contact; the lead's number follows lead visibility.
 */
async function contacts(db, actor, listing, lease, party) {
  const out = { tenant: null, owner: null };
  const ReadCaps = require("../lib/readCaps");
  // `once`: reopening the same lease today costs nothing more.
  const take = async (once) => (await ReadCaps.takeOwnerPhones(db, actor, 1, { channel: "contacts", ref: listing.code, once })).allowed;
  const digits = (p) => String(p).replace(/\D/g, "");
  if (party !== "owner" && (lease?.tenant_lead_id || lease?.tenant_phone)) {
    const { rows } = lease.tenant_lead_id ? await db.query(`SELECT l.name, l.ref, l.phone_e164, l.agency_id, l.assigned_broker_id, a.team_lead_id AS assignee_team_lead_id
      FROM leads l LEFT JOIN brokers a ON a.id = l.assigned_broker_id WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND l.id = $2`, [actor.agency_id, lease.tenant_lead_id]) : { rows: [] };
    const lead = rows[0];
    const phone = lead?.phone_e164 || lease.tenant_phone;
    // The lead's page stays with whoever may open it; the lease only hands over the name and number.
    if (phone && (!isDataEntry(actor) || await take(`tenant:${lease.id}`))) {
      out.tenant = { name: lead ? lead.name || null : lease.tenant_name, ref: lead && canViewLead(actor, lead, await require("./leadScope").open(db, actor)) ? Card.refLabel(lead.ref) : null, phone: digits(phone) };
    }
  }
  if (party !== "tenant") {
    const owner = await ownerContact(db, actor, listing);
    if (owner && await take(listing.owner_id || listing.id)) out.owner = { name: owner.name, phone: digits(owner.phone) };
  }
  return out;
}

async function ownerContact(db, actor, listing) {
  const owner = listing.owner_id ? await require("./unitOwners").getFor(db, actor, listing.owner_id) : null;
  const d = listing.details || {};
  const phone = owner?.phones?.[0] || d.owner_phone || null;
  return phone ? { name: owner?.name || d.owner_name || null, phone } : null;
}
const ownerPhone = async (db, actor, listing) => Boolean(await ownerContact(db, actor, listing));

/** Who a manager can hand leases to, with each one's open leases (what sharing balances) and open leads (shown only). */
async function assignees(db, manager) {
  if (!isManager(manager)) return null;
  const { rows } = await db.query(
    `SELECT b.id, b.name, lower(b.role) AS role, (b.away_until IS NOT NULL AND b.away_until > now()) AS away,
            count(z.id)::int AS leases,
            (SELECT count(*)::int FROM leads ld WHERE ${Vis.leads("ld")} AND ld.agency_id = b.agency_id AND ld.assigned_broker_id = b.id
               AND ld.stage NOT IN ${require("../domain/leadStages").CLOSED_SQL}) AS open_leads
       FROM brokers b LEFT JOIN leases z ON z.broker_id = b.id AND z.agency_id = b.agency_id AND z.done_at IS NULL
      WHERE b.agency_id = $1 AND b.is_active GROUP BY b.id ORDER BY count(z.id), b.name`,
    [manager.agency_id]
  );
  return rows.map((r) => ({ ...r, me: r.id === manager.id }));
}

/**
 * Hands leases to one person (brokerId), or shares them equally (distribute: fewest leases first, brokers and team leads not away).
 * One notification per person. → { assigned, kept? } (kept = private leases that stayed) | { error }
 */
async function assign(db, manager, { codes, brokerId, distribute } = {}, { now = new Date() } = {}) {
  if (!isManager(manager)) return { error: "forbidden" };
  if (!Array.isArray(codes) || !codes.length || !codes.every((c) => typeof c === "string")) return { error: "codes" };
  if (codes.length > 200) return { error: "lease_too_many" };
  const people = await assignees(db, manager);
  const pool = distribute ? people.filter((p) => ["broker", "team_lead", "agent"].includes(p.role) && !p.away) : people.filter((p) => p.id === brokerId);
  if (!pool.length) return { error: "assignee" };
  const { rows } = await db.query(
    `SELECT z.id, z.broker_id, z.done_at, l.code, l.is_private FROM leases z JOIN listings l ON l.id = z.listing_id AND l.agency_id = z.agency_id
      WHERE ${Vis.units("l")} AND l.status <> 'deleted' AND z.agency_id = $1 AND l.code = ANY($2::text[])
      ORDER BY (z.start_date + z.months * interval '1 month'), z.id`,
    [manager.agency_id, codes]
  );
  const loads = pool.map((p) => ({ ...p }));
  // Share as if the selected leases were in nobody's hands. A private one only the owner may take stays counted where it is.
  const ownerInPool = loads.some((p) => p.role === "owner");
  for (const z of rows) {
    const holder = !z.done_at && (!z.is_private || ownerInPool) && loads.find((p) => p.id === z.broker_id);
    if (holder) holder.leases -= 1;
  }
  const given = new Map();
  let kept = 0;
  for (const z of rows) {
    loads.sort((a, b) => a.leases - b.leases || String(a.name || "").localeCompare(String(b.name || "")));
    const to = loads[0];
    // Only the agency owner can see a private unit.
    if (z.is_private && to.role !== "owner") { kept += 1; continue; }
    if (to.id === z.broker_id) { to.leases += 1; continue; }
    await db.query("UPDATE leases SET broker_id = $2, updated_at = now() WHERE id = $1 AND agency_id = $3", [z.id, to.id, manager.agency_id]);
    to.leases += 1;
    given.set(to.id, [...(given.get(to.id) || []), z.code]);
  }
  for (const [id, list] of given) {
    if (id === manager.id) continue;
    await tellPeople(db, manager.agency_id, "id = $2", [id], (en) => ({
      dedupeKey: `lease_assigned:${id}:${now.getTime()}`,
      title: en ? `🔑 ${list.length} lease${list.length === 1 ? "" : "s"} assigned to you` : `🔑 بقيت مسؤول عن ${list.length === 1 ? "عقد إيجار" : `${list.length} عقود إيجار`}`,
      body: list.slice(0, 10).join("، "), url: "/app/leases"
    }), now);
  }
  if (kept && kept === rows.length) return { error: "lease_private" };
  return { assigned: [...given.values()].reduce((n, l) => n + l.length, 0), ...(kept && { kept }) };
}

async function tellPeople(db, agencyId, where, params, message, now = new Date()) {
  const { rows } = await db.query(
    `SELECT id, agency_id, name, role, preferred_lang, phone_number, phone_normalized, notify_prefs, telegram_chat_id FROM brokers WHERE agency_id = $1 AND is_active AND ${where}`,
    [agencyId, ...params]
  );
  for (const b of rows) {
    await Notifications.notifyBroker(db, b, { kind: "follow_up", now, ...message(b.preferred_lang === "en") }).catch((err) => console.warn("Lease notification failed:", err.message));
  }
}

// Data entry changes a lease on a broker's behalf: the managers hear about it.
async function tellDataEntryChange(db, actor, listing, lease) {
  if (!isDataEntry(actor)) return;
  const now = new Date();
  await tellPeople(db, actor.agency_id, "id <> $2 AND lower(role) = ANY($3::text[])", [actor.id, listing.is_private ? ["owner"] : MANAGER_ROLES], (en) => ({
    dedupeKey: `lease_changed:${lease.id}:${now.getTime()}`,
    title: en ? `🔑 ${listing.code}: lease updated` : `🔑 ${listing.code}: العقد اتحدّث`,
    body: en ? `By ${actor.name || "data entry"}.` : `بواسطة ${actor.name || "مدخل البيانات"}.`, url: `/app/units/${encodeURIComponent(listing.code)}#lease`
  }), now);
}

/** One alert to the managers for each new lease with nobody to follow it (the dedupe key moves when a newer lease appears or another broker is deactivated). */
async function alertUnassigned(db, now) {
  const { rows } = await db.query(
    `SELECT z.agency_id, count(*)::int AS n, max(z.id) AS newest,
            COALESCE(extract(epoch FROM max(b.deactivated_at))::bigint, 0) AS left_at FROM leases z JOIN listings l ON l.id = z.listing_id LEFT JOIN brokers b ON b.id = z.broker_id
      WHERE ${Vis.allUnits()} AND l.status <> 'deleted' AND NOT l.is_private AND z.done_at IS NULL AND ${UNASSIGNED} GROUP BY z.agency_id`
  );
  for (const r of rows) {
    await tellPeople(db, r.agency_id, "lower(role) = ANY($2::text[])", [MANAGER_ROLES], (en) => ({
      dedupeKey: `lease_unassigned:${r.agency_id}:${r.newest}:${r.left_at}`,
      title: en ? `🔑 Leases with nobody following: ${r.n}` : `🔑 عقود من غير مسؤول: ${r.n}`,
      body: en ? "Open Leases and assign them." : "افتح العقود وحدد مين يتابعها.", url: "/app/leases"
    }), now);
  }
}

/** What the unit screen adds to a lease: its end, a cancelled deal, and the terms it replaced. */
async function extras(db, lease) {
  const [cancelled, history] = await Promise.all([
    lease.deal_id ? db.query("SELECT 1 FROM deals WHERE id = $1 AND agency_id = $2 AND status = 'cancelled'", [lease.deal_id, lease.agency_id]) : { rows: [] },
    db.query("SELECT data FROM lease_history WHERE agency_id = $1 AND listing_id = $2 ORDER BY id DESC LIMIT 10", [lease.agency_id, lease.listing_id])
  ]);
  return {
    end: Lz.ymd(Lz.endDate(lease)),
    dealCancelled: Boolean(cancelled.rows[0]),
    history: history.rows.map(({ data: d }) => ({ startDate: d.start_date, months: d.months, rent: d.rent === null ? null : Number(d.rent), tenantName: d.tenant_name || null }))
  };
}

async function addNote(db, actor, listing, note) {
  const lease = listing ? await forListing(db, listing) : null;
  if (!lease) return { error: "no_lease" };
  if (!await mayManage(db, actor, listing, lease)) return { error: "forbidden" };
  const text = typeof note === "string" ? note.trim() : "";
  if (!text || text.length > 500) return { error: "note" };
  await db.query("INSERT INTO lease_notes (agency_id, listing_id, broker_id, note) VALUES ($1, $2, $3, $4)", [actor.agency_id, listing.id, actor.id, text]);
  await tellDataEntryChange(db, actor, listing, lease);
  return { ok: true };
}

async function notes(db, listing) {
  const { rows } = await db.query(
    `SELECT n.note, n.created_at, b.name FROM lease_notes n LEFT JOIN brokers b ON b.id = n.broker_id AND b.agency_id = n.agency_id
      WHERE n.listing_id = $1 AND n.agency_id = $2 ORDER BY n.created_at DESC, n.id DESC LIMIT 20`, [listing.id, listing.agency_id]);
  return rows.map((r) => ({ note: r.note, at: r.created_at, by: r.name || null }));
}

function reminderJob() {
  return { name: "lease_reminders", everyMs: 60 * 60 * 1000, run: async ({ pool, now }) => ({ counts: await remindDue(pool, { now }) }) };
}

module.exports = { unassignedCount, summary, forListing, forTenant, tenantChoices, save, remove, upcoming, remindDue, reminderJob, done, extend, list, contacts, canRead, mayManage, assignees, assign, addNote, notes, extras, promptFor, KINDS };
