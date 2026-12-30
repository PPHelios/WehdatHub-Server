// services/deals.js — Deals and commission (Release 3 step 10, Q10). A deal is entered by its closing broker (a manager
// may enter it for a broker and correct it later), in Telegram or on the website; recording it marks the lead won and, when ticked, the unit sold in
// the same transaction (a unit changed since the review refuses the whole deal). A double tap saves once (idem_key).
// Reads are role-scoped: a broker sees the deals they closed or share in, and only their own share; managers see all.
"use strict";

const Leads = require("./leads");
const Store = require("../lib/listingStore");
const Authz = require("../lib/authz");
const Commission = require("../domain/commission");
const Stages = require("../domain/leadStages");
const { withTransaction } = require("../lib/db");
const Vis = require("../lib/visibility");
const DealCounted = require("../lib/dealCounted");
const Sides = require("./dealSides");
const { scopeIds, inScopeSql, scopeAmountSql } = require("../lib/dealScope");

const STATUSES = ["pending", "signed", "paid", "cancelled"];
const ORDER = { pending: 0, signed: 1, paid: 2 };

/**
 * May this person move a deal from one status to another? Anyone who may edit the deal moves it forward (pending, signed, paid) and
 * cancels it before it is paid. Going back (a paid or cancelled deal reopened, paid back to signed) is for managers only, and only
 * with a confirmation; it is written to the audit log. Returns null when allowed, else the error code.
 * @returns {null | "status_backwards" | "confirm_reopen"}
 */
function statusMoveError(actor, from, to, { confirm = false } = {}) {
  if (from === to) return null;
  if (ORDER[from] !== undefined && ORDER[to] !== undefined && ORDER[to] > ORDER[from]) return null;
  if (to === "cancelled" && (from === "pending" || from === "signed")) return null;
  if (!Authz.isManager(actor)) return "status_backwards";
  return confirm ? null : "confirm_reopen";
}
/** The statuses this person may choose for a deal now (a manager may choose any, after a confirmation when it goes back). */
function allowedStatuses(actor, from) {
  // Collected is never chosen: it follows the money (services/dealSides.js), so it is offered only while the deal is collected.
  // Collected back to Signed is refused too (status_from_money): voiding a receipt does that.
  return STATUSES.filter((s) => s === from || (s !== "paid" && !(from === "paid" && s === "signed") && (Authz.isManager(actor) || statusMoveError(actor, from, s) === null)));
}
const STATUS_LABELS = {
  pending: ["⏳ لسه", "⏳ Pending"],
  signed: ["✍️ اتمضت", "✍️ Signed"],
  paid: ["💰 اتحصّلت", "💰 Collected"], // resale/rent: money fully in (copy only)
  cancelled: ["❌ اتلغت", "❌ Cancelled"]
};
const PAGE = 20;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const refLabel = (ref) => `D-${String(ref).padStart(4, "0")}`;
const parseRef = (text) => {
  const m = String(text || "").trim().match(/^[Dd]-?(\d{1,6})$/);
  return m ? Number(m[1]) : null;
};
const statusLabel = (s, lang) => (STATUS_LABELS[s] || [s, s])[lang === "en" ? 1 : 0];
const cleanText = (v, max) => {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  return s ? s.slice(0, max) : null;
};

class DealConflict extends Error {}
const isLive = (status) => status === "signed" || status === "paid";
const isReusableModel = (unit) => unit?.inventory_type === "developer_model";

async function findLiveConflicts(client, agencyId, { leadId = null, listingId = null, excludeDealId = null } = {}) {
  const sameUnitDeals = [];
  const otherUnitLeadDeals = [];
  if (listingId) {
    const params = [agencyId, listingId];
    let sql = "SELECT id, ref, status, deal_type, unit_code, closed_at FROM deals WHERE agency_id = $1 AND listing_id = $2 AND status IN ('signed', 'paid')";
    if (excludeDealId) { params.push(excludeDealId); sql += " AND id <> $3"; }
    sameUnitDeals.push(...(await client.query(`${sql} ORDER BY created_at DESC LIMIT 5`, params)).rows);
  }
  if (leadId) {
    const params = [agencyId, leadId];
    let sql = "SELECT id, ref, status, deal_type, unit_code, listing_id, closed_at FROM deals WHERE agency_id = $1 AND lead_id = $2 AND status IN ('signed', 'paid')";
    if (excludeDealId) { params.push(excludeDealId); sql += " AND id <> $3"; }
    const rows = (await client.query(`${sql} ORDER BY created_at DESC LIMIT 5`, params)).rows;
    if (listingId) {
      otherUnitLeadDeals.push(...rows.filter((r) => r.listing_id && r.listing_id !== listingId));
    }
  }
  return { sameUnitDeals, otherUnitLeadDeals };
}

async function activeBroker(db, agencyId, id) {
  if (!id || !UUID.test(String(id))) return null;
  const { rows } = await db.query("SELECT id, agency_id, name, role, is_active FROM brokers WHERE id = $1 AND agency_id = $2 AND is_active", [id, agencyId]);
  return rows[0] || null;
}

/**
 * Checks a deal and works out the money, without writing anything (the Telegram review card and the web form).
 * @param {Object} input - { leadKey, unitCode, price, mode, pct, amount, external: { pct|amount, name }, splits: [{ brokerId, pct }],
 *                          dealType, status, markSold (true/false/undefined = when the broker may), notes, closingBrokerId }
 * @returns {Promise<{ draft } | { error, ...details }>}
 */
async function prepare(pool, actor, input = {}) {
  const lead = await Leads.getLead(pool, actor, input.leadKey);
  if (!lead) return { error: "lead_not_found" };
  if (!Authz.canEditLead(actor, lead)) return { error: "forbidden" };

  let unit = null;
  if (input.unitCode) {
    unit = await Store.findByCode(pool, actor.agency_id, input.unitCode);
    if (!unit) return { error: "unit_not_found", code: input.unitCode };
  }
  let closer = actor;
  if (input.closingBrokerId && input.closingBrokerId !== actor.id) {
    if (!Authz.isManager(actor)) return { error: "forbidden" };
    closer = await activeBroker(pool, actor.agency_id, input.closingBrokerId);
    if (!closer) return { error: "broker_not_found" };
  }
  const splits = [];
  for (const s of input.splits || []) {
    const b = await activeBroker(pool, actor.agency_id, s.brokerId);
    if (!b) return { error: "broker_not_found" };
    splits.push({ brokerId: b.id, pct: s.pct, name: b.name });
  }
  // A unit priced in USD/EUR is never read as EGP: convert at the agency's rate, or ask for an EGP price.
  let price = input.price ?? null;
  if (price === null && unit?.price_value != null) {
    const currency = unit.details?.currency || "EGP";
    price = currency === "EGP" ? unit.price_value : require("../domain/fx").toEgp(unit.price_value, currency, await require("./fx").loadRates(pool, actor.agency_id));
    if (price === null) return { error: "unit_currency_price_needed", currency };
  }
  if (input.commissionInvalid && !input.sides) return { error: "commission_missing" };
  const sides = Sides.fromSides(price, input.sides);
  if (sides?.error) return { error: sides.error };
  if (sides) input = { ...input, mode: sides.mode, pct: sides.pct, amount: sides.amount };
  const money = Commission.compute({ price, mode: input.mode, pct: input.pct, amount: input.amount, external: input.external, closingBrokerId: closer.id, splits });
  const targetStatus = input.status === "paid" ? "paid" : STATUSES.includes(input.status) && input.status !== "cancelled" ? input.status : "pending";
  const errors = targetStatus === "pending" && !input.mode ? money.errors.filter((error) => error !== "commission_missing") : money.errors;
  if (errors.length) return { error: errors[0], errors };

  if (targetStatus === "paid" && !(await require("./dealMoney").canRecordMoney(pool, actor))) {
    return { error: "status_from_money" };
  }
  const mayMarkSold = Boolean(unit && unit.status === "active" && !isReusableModel(unit) && Authz.canEdit(actor, unit));
  if (isLive(targetStatus) && input.markSold === true && unit && !mayMarkSold) return { error: unit.status === "active" ? "unit_not_yours" : "unit_not_active", code: unit.code };
  const markSold = isLive(targetStatus) && (input.markSold === undefined ? mayMarkSold : Boolean(input.markSold) && mayMarkSold);
  const dealType = ["sale", "rent"].includes(input.dealType) ? input.dealType : unit?.listing_type === "rent" || lead.kind === "tenant" ? "rent" : "sale";
  let market = null;
  if (unit) {
    if (unit.market === "primary" || unit.market === "resale") market = unit.market;
    else if (unit.inventory_type === "primary_unit" || unit.is_primary_developer || String(unit.details?.catalogue) === "true") market = "primary";
    else market = "resale";
  } else if (input.market === "primary" || input.market === "resale") {
    market = input.market;
  }
  let areaKey = unit?.area_key || null;
  let areaLabel = cleanText(unit?.district, 120) || cleanText(unit?.city, 120) || null;
  if (unit?.area_id) {
    const { rows: arRows } = await pool.query("SELECT name_key, name_en FROM areas WHERE id = $1", [unit.area_id]);
    if (arRows[0]) {
      areaKey = arRows[0].name_key || areaKey;
      areaLabel = arRows[0].name_en || areaLabel;
    }
  } else if (unit?.place_id) {
    const { rows: mpRows } = await pool.query("SELECT a.name_key, a.name_en FROM map_places mp LEFT JOIN areas a ON a.id = mp.area_id WHERE mp.id = $1", [unit.place_id]);
    if (mpRows[0]) {
      areaKey = mpRows[0].name_key || areaKey;
      areaLabel = mpRows[0].name_en || areaLabel;
    }
  }
  const names = new Map([[closer.id, closer.name], ...splits.map((s) => [s.brokerId, s.name])]);
  return {
    draft: {
      leadId: lead.id,
      leadRef: lead.ref,
      leadName: lead.name,
      listingId: unit?.id || null,
      unitCode: unit?.code || null,
      unitBrokerId: unit?.broker_id || null,
      unitVersion: unit?.version ?? null,
      market,
      areaKey,
      areaLabel,
      dealType,
      price: Number(price),
      mode: input.mode || "amount",
      pct: input.mode === "pct" ? Number(input.pct) : null,
      total: money.total,
      buyerCommission: sides?.buyer ?? null,
      sellerCommission: sides?.seller ?? null,
      external: money.external,
      externalName: cleanText(input.external?.name, 120),
      agencyShare: money.agencyShare,
      shares: money.shares.map((s) => ({ ...s, name: names.get(s.brokerId) || "" })),
      closingBrokerId: closer.id,
      markSold,
      mayMarkSold,
      financeDraft: input.financeDraft === true && targetStatus === "pending",
      // Collected is not typed: asking for it records the whole commission as received (createDeal), when this person records money.
      status: targetStatus === "paid" ? "signed" : targetStatus,
      collectAll: targetStatus === "paid",
      confirmDuplicate: input.confirmDuplicate === true,
      confirmLeadSecondUnit: input.confirmLeadSecondUnit === true,
      notes: cleanText(input.notes, 1000)
    },
    input
  };
}

/**
 * Records the deal: the deal and its shares, the lead won (a "deal" event), the unit sold when ticked.
 * @param {Object} opts - { idemKey (one per review card or form), unitVersion (the version shown), now }
 * @returns {Promise<{ ok, deal, duplicate? } | { error }>}
 */
async function createDeal(pool, actor, input, { idemKey = null, unitVersion = null, now = new Date() } = {}) {
  // The same form or button again: the deal it saved (before any check, since the unit is sold by then).
  if (idemKey) {
    const dup = await pool.query("SELECT * FROM deals WHERE agency_id = $1 AND idem_key = $2", [actor.agency_id, idemKey]);
    if (dup.rows[0]) return { ok: true, deal: dup.rows[0], duplicate: true };
  }
  const prep = await prepare(pool, actor, input);
  if (prep.error) return prep;
  const d = prep.draft;
  try {
    return await withTransaction(pool, async (client) => {
      // Consistent lock order: lead first, then physical listing.
      const locked = await client.query("SELECT id, stage FROM leads WHERE " + Vis.leads("leads") + " AND id = $1 AND agency_id = $2 FOR UPDATE", [d.leadId, actor.agency_id]);
      if (!locked.rows.length) return { error: "lead_not_found" };
      if (idemKey) {
        const dup = await client.query("SELECT * FROM deals WHERE agency_id = $1 AND idem_key = $2", [actor.agency_id, idemKey]);
        if (dup.rows[0]) return { ok: true, deal: dup.rows[0], duplicate: true };
      }
      let lockedUnit = null;
      if (d.listingId && d.unitCode) {
        lockedUnit = await Store.findByCode(client, actor.agency_id, d.unitCode, { forUpdate: true });
      }
      if (isLive(d.status) && d.collectAll && !(await require("./dealMoney").canRecordMoney(client, actor))) return { error: "status_from_money" };
      const conflicts = await findLiveConflicts(client, actor.agency_id, { leadId: d.leadId, listingId: d.listingId });
      // A draft on a unit that already has a signed deal is warned about too.
      if (d.listingId && !isReusableModel(lockedUnit) && conflicts.sameUnitDeals.length && !d.confirmDuplicate) {
        return { warning: "duplicate_live_unit", deals: conflicts.sameUnitDeals.map((r) => ({ id: r.id, ref: refLabel(r.ref), status: r.status, deal_type: r.deal_type, closed_at: r.closed_at })) };
      }
      if (isLive(d.status)) {
        if (conflicts.otherUnitLeadDeals.length && !d.confirmLeadSecondUnit) {
          return { warning: "lead_other_unit_live", deals: conflicts.otherUnitLeadDeals.map((r) => ({ id: r.id, ref: refLabel(r.ref), status: r.status, unit_code: r.unit_code })) };
        }
      }
      const lead = await Leads.getLead(client, actor, d.leadId);
      const seq = await client.query("UPDATE agencies SET deal_ref_seq = GREATEST(deal_ref_seq, COALESCE((SELECT max(ref) FROM deals WHERE agency_id = $1), 0)) + 1 WHERE id = $1 RETURNING deal_ref_seq", [actor.agency_id]);
      const { rows } = await client.query(
        `INSERT INTO deals (agency_id, ref, lead_id, listing_id, unit_code, market, area_key, area_label, closing_broker_id, created_by_broker_id, deal_type, price, commission_mode,
                            commission_pct, commission_total, external_share, external_name, status, client_name, client_phone, notes, idem_key,
                            closed_at, created_at, updated_at, finance_draft, signed_at, collected_at, buyer_commission, seller_commission)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $23, $23, $24, $25, $26, $27, $28) RETURNING *`,
        [
          actor.agency_id,
          seq.rows[0].deal_ref_seq,
          d.leadId,
          d.listingId,
          d.unitCode,
          d.market || null,
          d.areaKey || null,
          d.areaLabel || null,
          d.closingBrokerId,
          actor.id,
          d.dealType,
          d.price,
          d.mode,
          d.pct,
          d.total,
          d.external,
          d.externalName,
          d.status,
          lead?.name || null,
          lead?.phone_e164 || null,
          d.notes,
          idemKey,
          now.toISOString(),
          d.financeDraft,
          DealCounted.statusDates(d.status, null, now).signed_at,
          DealCounted.statusDates(d.status, null, now).collected_at,
          d.buyerCommission,
          d.sellerCommission
        ]
      );
      const deal = rows[0];
      for (const s of d.shares) {
        await client.query("INSERT INTO deal_splits (deal_id, agency_id, broker_id, pct, amount) VALUES ($1, $2, $3, $4, $5)", [deal.id, actor.agency_id, s.brokerId, s.pct, s.amount]);
      }
      if (!isLive(deal.status)) {
        if (!deal.finance_draft) await require("./commissions").ensureForDeal(client, deal);
        return { ok: true, deal };
      }
      await snapshotFinanceRates(client, deal);
      // C8: a deal on a catalogue unit gets its developer commission row.
      await require("./commissions").ensureForDeal(client, deal);
      await Sides.ensureSideBalances(client, actor.agency_id, deal.id);
      if (d.collectAll) {
        await Sides.collectAll(client, actor, deal.id, `new-${deal.id}`, now);
        // With a developer commission still owed the deal stays Signed; it turns Collected when that money arrives.
        Object.assign(deal, (await client.query("SELECT status, collected_at, version FROM deals WHERE id = $1 AND agency_id = $2", [deal.id, actor.agency_id])).rows[0]);
      }
      let closedListingId = null;
      let closedListingVersion = null;
      if (d.markSold && lockedUnit && !isReusableModel(lockedUnit)) {
        const res = await Store.applyListingPatch(client, actor, { listing: lockedUnit, patch: { status: "sold" }, expectedVersion: unitVersion ?? d.unitVersion });
        if (!res.listing) throw new DealConflict(res.forbidden ? "unit_not_yours" : "unit_conflict");
        closedListingId = res.listing.id;
        closedListingVersion = res.listing.version;
      }
      await Leads.recordDeal(client, actor, d.leadId, { dealId: deal.id, ref: deal.ref, price: d.price, unitCode: d.unitCode, closedListingId, closedListingVersion }, now);
      return { ok: true, deal };
    });
  } catch (err) {
    if (err instanceof DealConflict) return { error: err.message, code: d.unitCode };
    throw err;
  }
}

async function snapshotFinanceRates(db, deal) {
  await db.query(
    `UPDATE deal_splits s SET finance_rate_pct = COALESCE(b.commission_rate_pct, a.default_broker_rate_pct, 100)
       FROM brokers b JOIN agencies a ON a.id = b.agency_id
      WHERE s.deal_id = $1 AND s.agency_id = $2 AND s.broker_id = b.id AND s.agency_id = a.id
        AND s.finance_rate_pct IS NULL`,
    [deal.id, deal.agency_id]
  );
  await db.query(
    `UPDATE deals d SET finance_reference_rates = COALESCE(a.crm_settings->'fx', '{}'::jsonb)
       FROM agencies a WHERE d.id = $1 AND d.agency_id = $2 AND a.id = d.agency_id AND d.finance_reference_rates IS NULL`,
    [deal.id, deal.agency_id]
  );
}

/** A deal with its shares, if the broker may see it; a broker sees only their own share. */
async function getDeal(pool, actor, key) {
  const ref = typeof key === "number" ? key : parseRef(key);
  const where = ref ? "d.ref = $2" : UUID.test(String(key)) ? "d.id = $2" : null;
  if (!where) return null;
  const { rows } = await pool.query(
    `SELECT d.*, l.ref AS lead_ref, b.name AS closing_broker_name FROM deals d
       LEFT JOIN leads l ON l.id = d.lead_id AND l.agency_id = d.agency_id
       LEFT JOIN brokers b ON b.id = d.closing_broker_id AND b.agency_id = d.agency_id
      WHERE ${Vis.leads("l")} AND d.agency_id = $1 AND ${where}`,
    [actor.agency_id, ref || key]
  );
  const deal = rows[0];
  if (!deal) return null;
  const sh = await pool.query(
    "SELECT s.broker_id, s.pct, s.amount, b.name FROM deal_splits s JOIN brokers b ON b.id = s.broker_id WHERE s.deal_id = $1 ORDER BY s.amount DESC, b.name",
    [deal.id]
  );
  deal.shares = sh.rows;
  if (!Authz.canViewDeal(actor, deal)) return null;
  if (!Authz.isManager(actor)) deal.shares = deal.shares.filter((s) => s.broker_id === actor.id);
  return deal;
}

/** Read-only restricted summary for a team lead viewing a pod member's deal without personal share. */
async function getTeamDealSummary(pool, actor, key) {
  if (!Authz.isTeamLead(actor) || Authz.isManager(actor)) return null;
  const ref = typeof key === "number" ? key : parseRef(key);
  const where = ref ? "d.ref = $3" : UUID.test(String(key)) ? "d.id = $3" : null;
  if (!where) return null;
  const ids = await scopeIds(pool, actor);
  const { rows } = await pool.query(
    `SELECT d.id, d.ref, d.unit_code, d.market, d.deal_type, d.status, d.closed_at, d.signed_at, d.collected_at,
            b.name AS closing_broker_name,
            COALESCE((SELECT SUM(sa.amount) FROM deal_splits sa WHERE sa.deal_id = d.id AND sa.broker_id = ANY($2::uuid[])), 0)::numeric AS team_share
       FROM deals d LEFT JOIN leads l ON l.id = d.lead_id AND l.agency_id = d.agency_id
       LEFT JOIN brokers b ON b.id = d.closing_broker_id AND b.agency_id = d.agency_id
      WHERE ${Vis.leads("l")} AND d.agency_id = $1 AND ${where} AND ${inScopeSql(2)} AND NOT d.finance_draft`,
    [actor.agency_id, ids, ref || key]
  );
  if (!rows[0]) return null;
  return { ...rows[0], team_share: Number(rows[0].team_share), teamSummary: true };
}

function buildDealWhere(actor, { status = null, from = null, to = null, brokerId = null, brokerRole = "closer", market = null, area = null, source = null, q = null, dealType = null, excludeCancelled = false, closedOnly = false, closingScope = null, bookedOnly = false, shareOnly = false, closerOnly = false } = {}) {
  const manager = Authz.isManager(actor);
  const params = [actor.agency_id, actor.id];
  const baseWhere = ["d.agency_id = $1", "$2::uuid IS NOT NULL"];
  if (closedOnly) baseWhere.push(DealCounted.counted("d")); // closedOnly = counted deals (lib/dealCounted.js)
  else if (excludeCancelled) baseWhere.push("d.status <> 'cancelled'");
  if (!manager && closingScope !== "team") {
    // closerOnly (brokerRole=closer asked): only the deals they closed, as the monthly target counts them.
    baseWhere.push(closerOnly ? "d.closing_broker_id = $2" : "(d.closing_broker_id = $2 OR EXISTS (SELECT 1 FROM deal_splits s WHERE s.deal_id = d.id AND s.broker_id = $2))");
  } else if (brokerId && UUID.test(String(brokerId))) {
    params.push(brokerId);
    const colIdx = params.length;
    if (brokerRole === "participant") {
      baseWhere.push(`(d.closing_broker_id = $${colIdx} OR EXISTS (SELECT 1 FROM deal_splits s WHERE s.deal_id = d.id AND s.broker_id = $${colIdx}))`);
    } else {
      baseWhere.push(`d.closing_broker_id = $${colIdx}`);
    }
  }
  if (STATUSES.includes(status)) {
    params.push(status);
    baseWhere.push(`d.status = $${params.length}`);
  }
  if (from && to) {
    params.push(new Date(from).toISOString(), new Date(to).toISOString());
    const at = closedOnly ? DealCounted.countedAt("d") : "d.closed_at";
    baseWhere.push(`${at} >= $${params.length - 1} AND ${at} < $${params.length}`);
  }
  if (source) {
    // The lead's source, counted as the source report counts it (no lead or an empty source is "—").
    params.push(String(source));
    baseWhere.push(`COALESCE((SELECT NULLIF(sl.source, '') FROM leads sl WHERE ${Vis.leads("sl")} AND sl.id = d.lead_id AND sl.agency_id = d.agency_id), '—') = $${params.length}`);
  }
  if (closingScope) {
    baseWhere.push("NOT d.finance_draft");
    require("../lib/homeClosingScope").addClosingScope(baseWhere, params, actor, closingScope);
  }
  if (shareOnly) baseWhere.push("NOT d.finance_draft AND EXISTS (SELECT 1 FROM deal_splits hs WHERE hs.agency_id = d.agency_id AND hs.deal_id = d.id AND hs.broker_id = $2)");
  if (bookedOnly) baseWhere.push("NOT d.finance_draft", require("../lib/homeClosingScope").BOOKED);
  const baseParams = [...params];
  const where = [...baseWhere];
  if (dealType === "sale" || dealType === "rent") {
    params.push(dealType);
    where.push(`d.deal_type = $${params.length}`);
  }
  if (market === "unknown") {
    where.push("d.market IS NULL");
  } else if (market === "not_primary") {
    where.push("d.market IS DISTINCT FROM 'primary'");
  } else if (market === "primary" || market === "resale") {
    params.push(market);
    where.push(`d.market = $${params.length}`);
  }
  if (area === "unknown") {
    where.push("d.area_key IS NULL");
  } else if (area && String(area).trim()) {
    params.push(String(area).trim().toLowerCase());
    where.push(`lower(d.area_key) = $${params.length}`);
  }
  const needle = String(q || "").trim();
  if (needle) {
    const refNum = parseRef(needle);
    params.push(`%${needle.toLowerCase()}%`);
    const likeIdx = params.length;
    if (refNum) {
      params.push(refNum);
      where.push(`(d.ref = $${params.length} OR lower(COALESCE(d.unit_code, '')) LIKE $${likeIdx} OR lower(COALESCE(d.client_name, '')) LIKE $${likeIdx})`);
    } else {
      where.push(`(lower(COALESCE(d.unit_code, '')) LIKE $${likeIdx} OR lower(COALESCE(d.client_name, '')) LIKE $${likeIdx})`);
    }
  }
  return { params, baseParams, baseWhere, where, scopeBrokerId: manager ? (UUID.test(String(brokerId)) ? brokerId : null) : actor.id };
}

/** Role-scoped list, newest first, with the viewer's own share. */
async function listDeals(pool, actor, { closerIds = null, status = null, limit = PAGE, offset = 0, report = null, week = null, from = null, to = null, brokerId = null, brokerRole = "closer", market = null, area = null, source = null, q = null, excludeCancelled = false, closedOnly = false, dealType = null, closingScope = null, bookedOnly = false, shareOnly = false, closerOnly = false } = {}) {
  const { params, where } = buildDealWhere(actor, {
    closerOnly,
    status: report && !(from && to) ? null : status,
    from,
    to,
    brokerId,
    brokerRole,
    market,
    area,
    source,
    q,
    closedOnly,
    dealType,
    closingScope,
    bookedOnly,
    shareOnly,
    excludeCancelled: Boolean(excludeCancelled) || (Boolean(from && to) && status !== "cancelled")
  });
  if (closerIds) where.push(`d.closing_broker_id = ANY($${params.push(closerIds)}::uuid[])`);
  if (report && !(from && to)) where.push("$2::uuid IS NOT NULL");
  const fromWhere = () => `FROM deals d LEFT JOIN leads l ON l.id = d.lead_id AND l.agency_id = d.agency_id
       LEFT JOIN brokers b ON b.id = d.closing_broker_id AND b.agency_id = d.agency_id
       WHERE ${Vis.leads("l")} AND ${where.join(" AND ")}`;
  const cairo = "d.closed_at AT TIME ZONE 'Africa/Cairo'";
  const bucket = `(extract(day FROM (${cairo}))::int - 1) / 7`;
  let summary;
  if (report && !(from && to)) {
    const now = new Date();
    const parts = new Intl.DateTimeFormat("en", { timeZone: "Africa/Cairo", year: "numeric", month: "numeric" }).formatToParts(now);
    const year = Number(parts.find((p) => p.type === "year").value);
    const month = Number(parts.find((p) => p.type === "month").value);
    const start = new Date(Date.UTC(year, month - (report === "last" ? 2 : 1), 1));
    const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
    const date = (d) => d.toISOString().slice(0, 10);
    params.push(date(start), date(end));
    where.push("d.status <> 'cancelled'",
      `d.closed_at >= ($${params.length - 1}::date::timestamp AT TIME ZONE 'Africa/Cairo')`,
      `d.closed_at < ($${params.length}::date::timestamp AT TIME ZONE 'Africa/Cairo')`);
    const { rows } = await pool.query(
      `SELECT ${bucket} AS week, count(*)::int AS count ${fromWhere()} GROUP BY 1`,
      params
    );
    const days = new Date(end.getTime() - 86400000).getUTCDate();
    summary = { from: date(start), to: date(end), weeks: Array.from({ length: Math.ceil(days / 7) }, (_, i) => rows.find((r) => r.week === i)?.count || 0) };
    if (week !== null) {
      params.push(week);
      where.push(`${bucket} = $${params.length}`);
    }
  }
  params.push(limit + 1, offset);
  const { rows } = await pool.query(
    `SELECT d.id, d.agency_id, d.ref, d.unit_code, d.market, d.area_key, d.area_label, d.deal_type, d.price, d.commission_total, d.external_share, d.status, d.closed_at, d.signed_at, d.collected_at, ${DealCounted.countedAt("d")} AS counted_at, d.client_name, d.finance_draft, d.version,
            d.closing_broker_id, b.name AS closing_broker_name, b.avatar_path AS closing_broker_avatar_path, b.role AS closing_broker_role, l.ref AS lead_ref,
            EXISTS (SELECT 1 FROM leases z WHERE z.agency_id = d.agency_id AND z.listing_id = d.listing_id AND z.done_at IS NULL
              AND (z.start_date + make_interval(months => z.months))::date >= (now() AT TIME ZONE 'Africa/Cairo')::date) AS has_active_lease,
            (SELECT amount FROM deal_splits s WHERE s.deal_id = d.id AND s.broker_id = $2) AS my_share,
            (d.status = 'signed' AND EXISTS (SELECT 1 FROM deal_money_balances mb JOIN deal_money_entries me ON me.balance_id = mb.id AND me.agency_id = mb.agency_id
              WHERE mb.deal_id = d.id AND mb.agency_id = d.agency_id AND me.kind = 'collection' AND me.voided_at IS NULL)) AS partly_collected
       ${fromWhere()} ORDER BY d.closed_at DESC, d.ref DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  return { rows: rows.slice(0, limit).map((r) => ({ ...r, my_share: r.my_share == null ? null : Number(r.my_share) })), more: rows.length > limit, summary };
}

/**
 * Aggregated deal summary using the exact same SQL classification, closer/participant split, and snapshot columns as listDeals.
 * Separates unknownMarketCount from unknownAreaCount and never double-counts split deals.
 */
async function dealsSummary(pool, actor, opts = {}) {
  const { params, baseParams, baseWhere, where, scopeBrokerId } = buildDealWhere(actor, { ...opts, excludeCancelled: opts.status !== "cancelled" });
  const join = `FROM deals d LEFT JOIN leads l ON l.id = d.lead_id AND l.agency_id = d.agency_id WHERE ${Vis.leads("l")}`;
  const filteredSql = `${join} AND ${where.join(" AND ")}`;
  const baseSql = `${join} AND ${baseWhere.join(" AND ")}`;

  let shareSelect = "NULL::bigint AS broker_share_total";
  const aggParams = [...params];
  if (scopeBrokerId) {
    aggParams.push(scopeBrokerId);
    const spIdx = aggParams.length;
    shareSelect = `COALESCE(SUM(COALESCE((SELECT SUM(s.amount) FROM deal_splits s WHERE s.deal_id = d.id AND s.broker_id = $${spIdx}), 0)), 0)::bigint AS broker_share_total`;
  }

  const [{ rows: head }, { rows: unkRows }, { rows: byMkt }, { rows: byAr }] = await Promise.all([
    pool.query(
      `SELECT count(*)::int AS deals, COALESCE(SUM(d.price), 0)::bigint AS volume, COALESCE(SUM(d.commission_total), 0)::bigint AS commission_total, ${shareSelect} ${filteredSql}`,
      aggParams
    ),
    pool.query(
      `SELECT count(*) FILTER (WHERE d.market IS NULL)::int AS unknown_market_count, count(*) FILTER (WHERE d.area_key IS NULL)::int AS unknown_area_count ${baseSql}`,
      baseParams
    ),
    pool.query(
      `SELECT coalesce(d.market, 'unknown') AS market, count(*)::int AS deals, COALESCE(SUM(d.commission_total), 0)::bigint AS commission_total, COALESCE(SUM(d.price), 0)::bigint AS volume ${filteredSql} GROUP BY 1 ORDER BY 2 DESC`,
      params
    ),
    pool.query(
      `SELECT coalesce(d.area_key, 'unknown') AS area_key, coalesce(d.area_label, 'Unknown') AS area_label, count(*)::int AS deals, COALESCE(SUM(d.commission_total), 0)::bigint AS commission_total, COALESCE(SUM(d.price), 0)::bigint AS volume ${filteredSql} GROUP BY 1, 2 ORDER BY 3 DESC, 2`,
      params
    )
  ]);

  const h = head[0] || {};
  const u = unkRows[0] || {};
  return {
    deals: Number(h.deals || 0),
    volume: Number(h.volume || 0),
    commissionTotal: Number(h.commission_total || 0),
    brokerShareTotal: h.broker_share_total == null ? null : Number(h.broker_share_total),
    commissionBasis: scopeBrokerId && !Authz.isManager(actor) ? "broker_share" : "deal_commission",
    brokerRole: opts.brokerRole === "participant" ? "participant" : "closer",
    unknownMarketCount: Number(u.unknown_market_count || 0),
    unknownAreaCount: Number(u.unknown_area_count || 0),
    byMarket: byMkt.map((r) => ({ market: r.market, deals: Number(r.deals || 0), commissionTotal: Number(r.commission_total || 0), volume: Number(r.volume || 0) })),
    byArea: byAr.map((r) => ({ areaKey: r.area_key, areaLabel: r.area_label, deals: Number(r.deals || 0), commissionTotal: Number(r.commission_total || 0), volume: Number(r.volume || 0) }))
  };
}

function commissionAmounts(shareOnly, includeCollections) {
  const { COLLECTED, DEVELOPER_COLLECTED } = require("./dealMoney");
  return `SELECT d.id, d.bucket, b.currency,
      ${shareOnly ? "a.credit_minor" : "b.agreed_minor::numeric - b.external_minor"} AS amount,
      ${includeCollections ? `COALESCE(${DEVELOPER_COLLECTED}, cash.collected) AS collected,
        greatest(0, b.agreed_minor - COALESCE(${DEVELOPER_COLLECTED}, cash.collected)) AS outstanding, 0 AS untracked`
        : "0 AS collected, 0 AS outstanding, 0 AS untracked"}
    FROM eligible d JOIN deal_money_balances b ON b.deal_id = d.id AND b.agency_id = d.agency_id
    ${shareOnly ? "JOIN deal_money_allocations a ON a.balance_id = b.id AND a.agency_id = d.agency_id AND a.broker_id = $2" : ""}
    ${includeCollections ? `LEFT JOIN commissions c ON c.id = b.commission_id AND c.agency_id = b.agency_id
      CROSS JOIN LATERAL (SELECT ${COLLECTED} AS collected FROM deal_money_entries e
        WHERE e.balance_id = b.id AND e.agency_id = b.agency_id AND e.kind = 'collection' AND e.voided_at IS NULL) cash` : ""}
    UNION ALL
    SELECT d.id, d.bucket, 'EGP', d.legacy * 100,
      ${includeCollections ? `COALESCE(c.paid_amount, 0)::numeric * 100,
        CASE WHEN c.id IS NOT NULL THEN greatest(0, c.expected_amount::numeric - c.paid_amount) * 100 ELSE 0 END,
        CASE WHEN c.id IS NULL THEN d.legacy * 100 ELSE 0 END` : "0, 0, 0"}
    FROM eligible d
    ${includeCollections ? "LEFT JOIN commissions c ON c.deal_id = d.id AND c.agency_id = d.agency_id AND c.status <> 'cancelled'" : ""}
    WHERE NOT EXISTS (SELECT 1 FROM deal_money_balances b WHERE b.deal_id = d.id AND b.agency_id = d.agency_id)`;
}

function commissionFigures(rows, range, agency, includeCollections) {
  const { moneyFigure } = require("./homePerformance");
  const figure = (metric) => moneyFigure(range, Object.fromEntries(rows
    .filter((row) => metric === "amount" || row[metric] !== "0")
    .map((row) => [row.currency, row[metric]])), agency);
  return { ...figure("amount"), ...(includeCollections ? { collections: {
    collected: figure("collected"), outstanding: figure("outstanding"), untracked: figure("untracked")
  } } : {}) };
}

/** Use the same eligible deals for the Home trend and its filtered list. */
async function commissionFigure(pool, actor, opts, window) {
  if (!opts.shareOnly && !Authz.isAgencyOwner(actor)) return null;
  const { from, to, shareOnly } = opts;
  const includeCollections = !shareOnly;
  const range = { from: new Date(from).toISOString(), to: new Date(to).toISOString() };
  const { params, where } = buildDealWhere(actor, { ...opts, closedOnly: true });
  const widths = { today: [4 * 3600, 6], week: [86400, 7], month: [7 * 86400, 4] };
  const [width, length] = widths[window] || [1, 0];
  const start = params.push(range.from);
  const bucket = length ? `least(${length - 1}, floor(extract(epoch FROM
    (${DealCounted.countedAt("d")} AT TIME ZONE 'Africa/Cairo') - ($${start}::timestamptz AT TIME ZONE 'Africa/Cairo')) / ${width})::int)`
    : `CASE WHEN ${DealCounted.countedAt("d")} >= $${start} THEN 0 END`;
  const [{ rows }, { rows: [agency] }] = await Promise.all([
    pool.query(`WITH eligible AS (
      SELECT d.id, d.agency_id, ${bucket} AS bucket,
        ${shareOnly ? "s.amount" : "d.commission_total::numeric - d.external_share"} AS legacy
      FROM deals d LEFT JOIN leads l ON l.id = d.lead_id AND l.agency_id = d.agency_id
      ${shareOnly ? "JOIN deal_splits s ON s.deal_id = d.id AND s.agency_id = d.agency_id AND s.broker_id = $2" : ""}
      WHERE ${where.join(" AND ")} AND ${Vis.leads("l")}
    ), amounts AS (${commissionAmounts(shareOnly, includeCollections)})
    SELECT bucket, currency, sum(amount)::text AS amount, sum(collected)::text AS collected,
      sum(outstanding)::text AS outstanding, sum(untracked)::text AS untracked
    FROM amounts GROUP BY GROUPING SETS ((currency), (bucket, currency))`, params),
    pool.query("SELECT crm_settings->'fx' AS rates, crm_settings->'fx_log' AS rate_log FROM agencies WHERE id = $1", [actor.agency_id])
  ]);
  const amountsFor = (bucket) => Object.fromEntries(rows.filter((r) => r.bucket === bucket).map((r) => [r.currency, r.amount]));
  const figure = commissionFigures(rows.filter((row) => row.bucket === null), range, agency, includeCollections);
  const { estimateEgp } = require("../domain/dealMoney");
  return { ...figure, ...(length ? { values: Array.from({ length }, (_, i) =>
    Number(estimateEgp(amountsFor(i), agency?.rates).totalMinor) / 100) } : {}) };
}

async function pageCommissionFigures(pool, actor, items, shareOnly) {
  if (!items.length) return new Map();
  const personal = shareOnly || !Authz.isManager(actor);
  const includeCollections = !personal;
  const [{ rows }, { rows: [agency] }] = await Promise.all([
    pool.query(`WITH eligible AS (
      SELECT d.id, d.agency_id, 0 AS bucket,
        ${personal ? "s.amount" : "d.commission_total::numeric - d.external_share"} AS legacy
      FROM deals d ${personal ? "JOIN deal_splits s ON s.deal_id = d.id AND s.agency_id = d.agency_id AND s.broker_id = $2" : ""}
      WHERE d.agency_id = $1 AND $2::uuid IS NOT NULL AND d.id = ANY($3::uuid[]) AND NOT d.finance_draft
    ), amounts AS (${commissionAmounts(personal, includeCollections)})
    SELECT id, currency, sum(amount)::text AS amount, sum(collected)::text AS collected,
      sum(outstanding)::text AS outstanding, sum(untracked)::text AS untracked
    FROM amounts GROUP BY id, currency`, [actor.agency_id, actor.id, items.map((item) => item.id)]),
    pool.query("SELECT crm_settings->'fx' AS rates, crm_settings->'fx_log' AS rate_log FROM agencies WHERE id = $1", [actor.agency_id])
  ]);
  return new Map(items.flatMap((item) => {
    const amounts = rows.filter((row) => row.id === item.id);
    return amounts.length ? [[item.id, commissionFigures(amounts, {}, agency, includeCollections && ["signed", "paid"].includes(item.status))]] : [];
  }));
}

/**
 * The resale commissions of the commissions tab: the deals in the period and scope (cancelled left out), newest first,
 * each with the amount in scope (the whole commission, or the shares of the brokers in scope). Totals and one page are
 * computed in the database.
 * @returns {Promise<{ rows, total, totals: { deals, volume, amount } }>}
 */
async function resaleCommissions(pool, actor, { brokerId = null, teamLeadId = null, from = null, to = null, page = 0, size = PAGE } = {}) {
  const ids = await scopeIds(pool, actor, { brokerId, teamLeadId });
  const params = [actor.agency_id, ids];
  const scope = ["d.agency_id = $1", "d.market IS DISTINCT FROM 'primary'", `($2::uuid[] IS NULL OR ${inScopeSql(2)})`];
  const where = [...scope, DealCounted.counted("d")]; // collected (paid) resale/rent only
  const waitingAll = [...scope, "d.status = 'signed'", "NOT d.finance_draft"]; // all-time signed, not fully collected yet
  const waiting = [...waitingAll];
  if (from && to) {
    params.push(from, to);
    where.push(`${DealCounted.countedAt("d")} >= $${params.length - 1} AND ${DealCounted.countedAt("d")} < $${params.length}`);
    waiting.push(`d.signed_at >= $${params.length - 1} AND d.signed_at < $${params.length}`);
  }
  const { COLLECTED } = require("./dealMoney");
  const { estimateEgp } = require("../domain/dealMoney");
  const fromWhere = `FROM deals d LEFT JOIN leads l ON l.id = d.lead_id AND l.agency_id = d.agency_id
      WHERE ${Vis.leads("l")} AND ${where.join(" AND ")}`;
  // For scoped viewers (broker/team), prorate balance figures by their share of commission_total.
  const scaleSql = `(CASE WHEN $2::uuid[] IS NULL OR NULLIF(d.commission_total, 0) IS NULL THEN 1
    ELSE LEAST(1, COALESCE((SELECT SUM(sa.amount) FROM deal_splits sa WHERE sa.deal_id = d.id AND sa.broker_id = ANY($2::uuid[])), 0)::numeric / NULLIF(d.commission_total, 0)) END)`;
  const hasBalanceSql = `EXISTS (SELECT 1 FROM deal_money_balances b WHERE b.deal_id = d.id AND b.agency_id = d.agency_id)`;
  const periodCashFilter = from && to
    ? `e.on_date >= ($${params.length - 1}::timestamptz AT TIME ZONE 'Africa/Cairo')::date AND e.on_date < ($${params.length}::timestamptz AT TIME ZONE 'Africa/Cairo')::date`
    : "true";
  const balSum = (dateClause, statusClause) => pool.query(
    `SELECT cb.currency, COALESCE(SUM(cb.collected * cb.scale), 0)::bigint::text AS collected_minor,
            COALESCE(SUM(GREATEST(0, cb.agreed_minor - cb.all_collected) * cb.scale), 0)::bigint::text AS outstanding_minor
       FROM (
         SELECT b.id, b.currency, b.agreed_minor, ${scaleSql} AS scale,
                COALESCE(sum(CASE WHEN e.confirmed_at IS NOT NULL THEN e.amount_minor
                  ELSE (SELECT COALESCE(sum(h.amount_minor), 0) FROM deal_money_handovers h WHERE h.entry_id = e.id) END) FILTER (WHERE ${dateClause}), 0) AS collected,
                ${COLLECTED} AS all_collected
           FROM deals d
           LEFT JOIN leads l ON l.id = d.lead_id AND l.agency_id = d.agency_id
           JOIN deal_money_balances b ON b.deal_id = d.id AND b.agency_id = d.agency_id
           LEFT JOIN deal_money_entries e ON e.balance_id = b.id AND e.agency_id = b.agency_id AND e.kind = 'collection' AND e.voided_at IS NULL
          WHERE ${Vis.leads("l")} AND ${statusClause.join(" AND ")}
          GROUP BY d.id, b.id, b.currency, b.agreed_minor
       ) cb
      GROUP BY cb.currency`,
    statusClause === waitingAll ? params.slice(0, 2) : params
  );
  const legacyCollectedSql = (clause) => pool.query(
    `SELECT COALESCE(SUM(${scopeAmountSql(2)}), 0)::numeric AS amount
       FROM deals d LEFT JOIN leads l ON l.id = d.lead_id AND l.agency_id = d.agency_id
      WHERE ${Vis.leads("l")} AND ${clause.join(" AND ")} AND NOT ${hasBalanceSql}`,
    clause === waitingAll ? params.slice(0, 2) : params
  );
  const [{ rows: [agency] }, t, balPeriod, balWaitPeriod, balWaitAll, legCollected, legWaitPeriod, legWaitAll] = await Promise.all([
    pool.query("SELECT crm_settings->'fx' AS rates FROM agencies WHERE id = $1", [actor.agency_id]),
    pool.query(
      `SELECT count(*)::int AS deals, COALESCE(SUM(d.price), 0)::numeric AS volume, COALESCE(SUM(${scopeAmountSql(2)}), 0)::numeric AS amount ${fromWhere}`,
      params
    ),
    balSum(periodCashFilter, [...scope, "NOT d.finance_draft", "d.status IN ('signed', 'paid')"]),
    balSum("true", waiting),
    balSum("true", waitingAll),
    legacyCollectedSql(where),
    legacyCollectedSql(waiting),
    legacyCollectedSql(waitingAll)
  ]);
  const toMinorMap = (rows, field, legacyEgp) => {
    const map = {};
    for (const row of rows) {
      if (BigInt(row[field] || "0") !== 0n) map[row.currency] = row[field];
    }
    const legMinor = BigInt(Math.round(Number(legacyEgp.rows[0]?.amount || 0))) * 100n;
    if (legMinor !== 0n) map.EGP = (BigInt(map.EGP || "0") + legMinor).toString();
    return map;
  };
  const collectedByCurrency = toMinorMap(balPeriod.rows, "collected_minor", legCollected);
  const expectedByCurrency = toMinorMap(balWaitPeriod.rows, "outstanding_minor", legWaitPeriod);
  const outstandingAllByCurrency = toMinorMap(balWaitAll.rows, "outstanding_minor", legWaitAll);
  const colEst = estimateEgp(collectedByCurrency, agency?.rates);
  const expEst = estimateEgp(expectedByCurrency, agency?.rates);
  const outEst = estimateEgp(outstandingAllByCurrency, agency?.rates);
  const collected = Math.round(Number(colEst.totalMinor) / 100);
  const expected = Math.round(Number(expEst.totalMinor) / 100);
  const outstandingAll = Math.round(Number(outEst.totalMinor) / 100);
  const fxMissing = [...new Set([...colEst.missing, ...expEst.missing, ...outEst.missing])];
  const appliedRates = { ...colEst.appliedRates, ...expEst.appliedRates, ...outEst.appliedRates };
  // amount = fully collected deal commission in period; collected = actual confirmed cash in period (EGP estimate);
  // expected = remaining unpaid on period-signed deals; outstandingAll = all-time remaining unpaid.
  const totals = {
    deals: t.rows[0].deals, volume: Number(t.rows[0].volume), amount: Number(t.rows[0].amount),
    expected, collected, outstandingAll,
    collectedByCurrency, expectedByCurrency, outstandingAllByCurrency, fxMissing, appliedRates
  };
  const { rows } = await pool.query(
    `SELECT d.id, d.ref, d.unit_code, d.deal_type, d.price, d.status, d.closed_at, ${DealCounted.countedAt("d")} AS counted_at, d.client_name, d.closing_broker_id,
            d.commission_total, d.external_share, b.name AS closing_broker_name, b.avatar_path AS closing_broker_avatar_path, b.role AS closing_broker_role,
            l.ref AS lead_ref, ${scopeAmountSql(2)} AS amount
       FROM deals d LEFT JOIN brokers b ON b.id = d.closing_broker_id AND b.agency_id = d.agency_id
       LEFT JOIN leads l ON l.id = d.lead_id AND l.agency_id = d.agency_id
      WHERE ${Vis.leads("l")} AND ${where.join(" AND ")}
      ORDER BY ${DealCounted.countedAt("d")} DESC, d.ref DESC LIMIT ${Math.floor(size)} OFFSET ${Math.max(0, Math.floor(Number(page)) || 0) * Math.floor(size)}`,
    params
  );
  const out = rows.map((r) => ({ ...r, price: Number(r.price), amount: Number(r.amount), commission_total: Number(r.commission_total), external_share: Number(r.external_share) }));
  if (!Authz.isManager(actor)) {
    for (const row of out) {
      delete row.commission_total;
      delete row.external_share;
    }
  }
  return { rows: out, total: totals.deals, totals };
}

/** Per Cairo month (cancelled deals left out): managers get the agency's totals, a broker their own share. */
async function monthlyTotals(pool, actor, { months = 6, now = new Date() } = {}) {
  // The first day of the Cairo month, (months - 1) months back.
  const [y, m] = Stages.cairoDay(now).split("-").map(Number);
  const since = Stages.fromCairoLocal(`${new Date(Date.UTC(y, m - months, 1)).toISOString().slice(0, 7)}-01T00:00`);
  const at = DealCounted.countedAt("d");
  const month = `to_char(${at} AT TIME ZONE 'Africa/Cairo', 'YYYY-MM')`;
  if (Authz.isManager(actor)) {
    const { rows } = await pool.query(
      `SELECT ${month} AS month, count(*)::int AS deals, sum(d.price)::bigint AS volume, sum(d.commission_total)::bigint AS commission,
              sum(d.external_share)::bigint AS external, sum(d.commission_total - d.external_share)::bigint AS agency
         FROM deals d LEFT JOIN leads l ON l.id = d.lead_id AND l.agency_id = d.agency_id
        WHERE ${Vis.leads("l")} AND d.agency_id = $1 AND ${DealCounted.counted("d")} AND ${at} >= $2 GROUP BY 1 ORDER BY 1 DESC`,
      [actor.agency_id, since.toISOString()]
    );
    return rows.map((r) => ({ ...r, volume: Number(r.volume), commission: Number(r.commission), external: Number(r.external), agency: Number(r.agency) }));
  }
  const { rows } = await pool.query(
    `SELECT ${month} AS month, count(*) FILTER (WHERE d.closing_broker_id = s.broker_id)::int AS deals, sum(s.amount)::bigint AS mine
       FROM deals d JOIN deal_splits s ON s.deal_id = d.id AND s.broker_id = $2
       LEFT JOIN leads l ON l.id = d.lead_id AND l.agency_id = d.agency_id
      WHERE ${Vis.leads("l")} AND d.agency_id = $1 AND ${DealCounted.counted("d")} AND ${at} >= $3 GROUP BY 1 ORDER BY 1 DESC`,
    [actor.agency_id, actor.id, since.toISOString()]
  );
  return rows.map((r) => ({ ...r, mine: Number(r.mine) }));
}

/**
 * A correction. The status moves by the closing broker or a manager; the money (price, commission, external share,
 * splits) only by a manager, and the shares are worked out again. Optimistic lock on version.
 * @returns {Promise<{ ok, deal } | { conflict } | { error }>}
 */
async function updateDeal(pool, actor, key, change = {}, { version = null, now = new Date() } = {}) {
  const deal = await getDeal(pool, actor, key);
  if (!deal) return { error: "not_found" };
  if (!Authz.canEditDeal(actor, deal)) return { error: "forbidden" };
  // Collected follows the money: asking for it records what is still owed as received (when this person records money).
  let collectAll = false;
  if (change.status === "paid" && deal.status !== "paid") {
    if (deal.finance_draft) return { error: "status" };
    if (!await require("./dealMoney").canRecordMoney(pool, actor)) return { error: "status_from_money" };
    collectAll = true;
    change = { ...change, status: deal.status === "signed" ? undefined : "signed" };
  }
  if (deal.status === "paid" && change.status === "signed") return { error: "status_from_money" };
  const signingDraft = deal.finance_draft && deal.status === "pending" && change.status === "signed";
  const money = ["price", "mode", "pct", "amount", "external", "splits", "sides"].some((k) => change[k] !== undefined);
  if (money && !Authz.isManager(actor) && (!signingDraft ||
      ["price", "external", "splits"].some((key) => change[key] !== undefined))) return { error: "forbidden" };
  if (deal.finance_draft && change.status === "paid") return { error: "status" };
  if (signingDraft && !money && Number(deal.commission_total) <= 0) return { error: "commission_missing" };
  if (signingDraft && !deal.lead_id) return { error: "lead_not_found" };
  if (change.status !== undefined && !STATUSES.includes(change.status)) return { error: "status" };
  const moved = change.status !== undefined && change.status !== deal.status;
  if (moved) {
    const refused = statusMoveError(actor, deal.status, change.status, { confirm: change.confirmReopen === true || change.confirmReopen === "1" });
    if (refused) return { error: refused };
  }
  const backwards = moved && !(ORDER[deal.status] !== undefined && ORDER[change.status] !== undefined && ORDER[change.status] > ORDER[deal.status]) && !(change.status === "cancelled" && (deal.status === "pending" || deal.status === "signed"));

  let computed = null;
  let sides = null;
  if (money) {
    sides = Sides.fromSides(change.price ?? deal.price, change.sides);
    if (sides?.error) return { error: sides.error };
    if (sides) change = { ...change, mode: sides.mode, pct: sides.pct, amount: sides.amount };
    const full = await pool.query("SELECT broker_id, pct FROM deal_splits WHERE deal_id = $1 AND broker_id <> $2", [deal.id, deal.closing_broker_id]);
    computed = Commission.compute({
      price: change.price ?? deal.price,
      mode: change.mode ?? deal.commission_mode,
      pct: change.pct ?? deal.commission_pct,
      amount: change.amount ?? (deal.commission_mode === "amount" ? deal.commission_total : null),
      external: change.external !== undefined ? change.external : { amount: Number(deal.external_share) },
      closingBrokerId: deal.closing_broker_id,
      splits: change.splits ?? full.rows.map((r) => ({ brokerId: r.broker_id, pct: Number(r.pct) }))
    });
    if (computed.errors.length) return { error: computed.errors[0] };
    for (const s of computed.shares) if (!(await activeBroker(pool, actor.agency_id, s.brokerId)) && s.brokerId !== deal.closing_broker_id) return { error: "broker_not_found" };
  }
  return withTransaction(pool, async (client) => {
    const { rows: [lockedDeal] } = await client.query("SELECT * FROM deals WHERE id = $1 AND agency_id = $2 FOR UPDATE", [deal.id, actor.agency_id]);
    if (!lockedDeal) return { error: "not_found" };
    if ((signingDraft || (version !== null && version !== undefined && version !== "")) && Number(version ?? lockedDeal.version) !== Number(lockedDeal.version)) {
      return { conflict: true, deal: lockedDeal };
    }
    const nextStatus = change.status !== undefined ? change.status : lockedDeal.status;
    const enteringLive = !isLive(lockedDeal.status) && isLive(nextStatus);
    const leavingLive = isLive(lockedDeal.status) && !isLive(nextStatus);

    // All refusal checks MUST happen before any destructive update (including clearSideBalances).
    if (money || (moved && ["pending", "cancelled"].includes(change.status))) {
      const { rows: [balance] } = await client.query(
        "SELECT 1 FROM deal_money_balances WHERE deal_id = $1 AND agency_id = $2 LIMIT 1",
        [deal.id, actor.agency_id]
      );
      if (balance && money) {
        const { rows: [nonEmpty] } = await client.query(
          `SELECT 1 FROM deal_money_balances b WHERE b.deal_id = $1 AND b.agency_id = $2
            AND (b.idem_key NOT LIKE 'side:%' OR EXISTS (SELECT 1 FROM deal_money_entries e WHERE e.balance_id = b.id AND e.agency_id = b.agency_id)) LIMIT 1`,
          [deal.id, actor.agency_id]
        );
        if (nonEmpty) return { error: "money_balance_locked" };
      }
      if (balance && moved) {
        const { rows: [entry] } = await client.query(
          `SELECT 1 FROM deal_money_balances b JOIN deal_money_entries e ON e.balance_id = b.id AND e.agency_id = b.agency_id
            WHERE b.deal_id = $1 AND b.agency_id = $2 AND e.voided_at IS NULL LIMIT 1`,
          [deal.id, actor.agency_id]
        );
        if (entry) return { error: "money_balance_locked" };
      }
      await Sides.clearSideBalances(client, actor.agency_id, deal.id);
    }

    let lockedUnit = null;
    if ((enteringLive || leavingLive) && lockedDeal.listing_id && lockedDeal.unit_code) {
      lockedUnit = await Store.findByCode(client, actor.agency_id, lockedDeal.unit_code, { forUpdate: true });
    }
    if (enteringLive) {
      const conflicts = await findLiveConflicts(client, actor.agency_id, { leadId: lockedDeal.lead_id, listingId: lockedDeal.listing_id, excludeDealId: lockedDeal.id });
      if (lockedDeal.listing_id && !isReusableModel(lockedUnit) && conflicts.sameUnitDeals.length && change.confirmDuplicate !== true) {
        return { warning: "duplicate_live_unit", deals: conflicts.sameUnitDeals.map((r) => ({ id: r.id, ref: refLabel(r.ref), status: r.status, deal_type: r.deal_type, closed_at: r.closed_at })) };
      }
      if (conflicts.otherUnitLeadDeals.length && change.confirmLeadSecondUnit !== true) {
        return { warning: "lead_other_unit_live", deals: conflicts.otherUnitLeadDeals.map((r) => ({ id: r.id, ref: refLabel(r.ref), status: r.status, unit_code: r.unit_code })) };
      }
    }

    const fields = {};
    if (change.status !== undefined) fields.status = change.status;
    if (signingDraft) Object.assign(fields, { finance_draft: false, closed_at: now.toISOString() });
    if (moved) Object.assign(fields, DealCounted.statusDates(change.status, lockedDeal, now)); // signed_at / collected_at; cleared on going back or cancelling
    if (change.notes !== undefined) fields.notes = cleanText(change.notes, 1000);
    if (computed) {
      const mode = change.mode ?? lockedDeal.commission_mode;
      Object.assign(fields, {
        price: Number(change.price ?? lockedDeal.price),
        commission_mode: mode,
        commission_pct: mode === "pct" ? Number(change.pct ?? lockedDeal.commission_pct) : null,
        commission_total: computed.total,
        external_share: computed.external
      });
      if (change.external?.name !== undefined) fields.external_name = cleanText(change.external.name, 120);
      if (change.sides !== undefined) Object.assign(fields, { buyer_commission: sides?.buyer ?? null, seller_commission: sides?.seller ?? null });
      else {
        // The commission alone corrected: a deal paid by one side keeps that side; a split between both goes back to one amount.
        const only = Sides.SIDES.filter((side) => Number(lockedDeal[`${side}_commission`]) > 0);
        Object.assign(fields, { buyer_commission: only.length === 1 && only[0] === "buyer" ? computed.total : null, seller_commission: only.length === 1 && only[0] === "seller" ? computed.total : null });
      }
    }
    const cols = Object.keys(fields);
    let updated = lockedDeal;
    if (!cols.length) {
      if (!collectAll) return { unchanged: true, deal: lockedDeal };
    } else {
      const params = [deal.id, actor.agency_id, ...cols.map((c) => fields[c]), now.toISOString()];
      const sql = `UPDATE deals SET ${cols.map((c, i) => `${c} = $${i + 3}`).join(", ")}, updated_at = $${cols.length + 3}, version = version + 1 WHERE id = $1 AND agency_id = $2 RETURNING *`;
      updated = (await client.query(sql, params)).rows[0];
    }
    if (computed) {
      const { rows: prior } = await client.query("SELECT broker_id, finance_rate_pct FROM deal_splits WHERE deal_id = $1 AND agency_id = $2", [deal.id, actor.agency_id]);
      const rates = new Map(prior.map((row) => [row.broker_id, row.finance_rate_pct]));
      await client.query("DELETE FROM deal_splits WHERE deal_id = $1", [deal.id]);
      for (const s of computed.shares) {
        await client.query("INSERT INTO deal_splits (deal_id, agency_id, broker_id, pct, amount, finance_rate_pct) VALUES ($1, $2, $3, $4, $5, $6)", [deal.id, actor.agency_id, s.brokerId, s.pct, s.amount, rates.get(s.brokerId) ?? null]);
      }
    }
    if ((moved || computed) && isLive(updated.status)) await snapshotFinanceRates(client, updated);
    if (enteringLive) {
      const lead = await Leads.loadLead(client, actor.agency_id, lockedDeal.lead_id, { forUpdate: true });
      if (!lead) throw new DealConflict("lead_not_found");
      if (signingDraft && !Authz.canEditLead(actor, lead)) throw new DealConflict("forbidden");
      let closedListingId = null;
      let closedListingVersion = null;
      if (change.markSold === true && lockedDeal.listing_id && !isReusableModel(lockedUnit)) {
        if (!lockedUnit || lockedUnit.id !== lockedDeal.listing_id || lockedUnit.status !== "active") throw new DealConflict("unit_conflict");
        if (!Authz.canEdit(actor, lockedUnit)) throw new DealConflict("unit_not_yours");
        const patched = await Store.applyListingPatch(client, actor, { listing: lockedUnit, patch: { status: "sold" }, expectedVersion: lockedUnit.version });
        if (!patched.listing) throw new DealConflict("unit_conflict");
        closedListingId = patched.listing.id;
        closedListingVersion = patched.listing.version;
      }
      await Leads.recordDeal(client, actor, lockedDeal.lead_id, { dealId: deal.id, ref: lockedDeal.ref, price: updated.price, unitCode: lockedDeal.unit_code, closedListingId, closedListingVersion }, now);
    }
    if (leavingLive) {
      if (change.relistUnit === true && lockedUnit && lockedUnit.id === lockedDeal.listing_id) {
        if (lockedUnit.status !== "sold") throw new DealConflict("unit_conflict");
        if (!Authz.canEdit(actor, lockedUnit)) throw new DealConflict("unit_not_yours");
        const otherLive = await findLiveConflicts(client, actor.agency_id, { listingId: lockedDeal.listing_id, excludeDealId: lockedDeal.id });
        if (otherLive.sameUnitDeals.length) throw new DealConflict("duplicate_live_unit");
        const patched = await Store.applyListingPatch(client, actor, { listing: lockedUnit, patch: { status: "active" }, expectedVersion: lockedUnit.version });
        if (!patched.listing) throw new DealConflict("unit_conflict");
      }
      if (change.restoreLead !== false && lockedDeal.lead_id) {
        await Leads.restoreDealStage(client, actor, lockedDeal.lead_id, { dealId: deal.id, now });
      }
    }
    let commissionInfo = {};
    if ((fields.status !== undefined || computed) && !updated.finance_draft) {
      commissionInfo = (await require("./commissions").onDealChanged(client, updated, { force: Boolean(computed), restoreCancelled: change.confirmRestoreCommission === true })) || {};
    }
    if (fields.status !== undefined || computed) {
      await Sides.ensureSideBalances(client, actor.agency_id, deal.id);
      await Sides.syncStatus(client, actor.agency_id, deal.id, now);
    }
    if (collectAll) {
      await Sides.collectAll(client, actor, deal.id, change.idemKey || `status-${deal.id}-v${lockedDeal.version}`, now);
      updated = (await client.query("SELECT * FROM deals WHERE id = $1 AND agency_id = $2", [deal.id, actor.agency_id])).rows[0];
    }
    if (backwards) {
      await require("./audit").record(client, { agencyId: actor.agency_id, brokerId: actor.id, action: "deal_status_reopen", severity: "info", targetType: "deal", targetId: deal.id, payload: { ref: refLabel(deal.ref), from: lockedDeal.status, to: change.status } });
    }
    return { ok: true, deal: updated, ...(commissionInfo.cancelledCommissionId ? { cancelledCommissionId: commissionInfo.cancelledCommissionId } : {}) };
  }).catch((error) => {
    if (error instanceof DealConflict) return { error: error.message };
    throw error;
  });
}

module.exports = { STATUSES, statusMoveError, allowedStatuses, refLabel, parseRef, statusLabel, prepare, createDeal, getDeal, getTeamDealSummary, listDeals, dealsSummary, commissionFigure, pageCommissionFigures, resaleCommissions, monthlyTotals, updateDeal };
