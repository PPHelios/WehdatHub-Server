// services/targets.js — Monthly targets per broker (Release B, N6). Managers set a standing monthly target of deals
// and/or commission for each broker (brokers.target_deals, target_commission). Progress counts the current Cairo
// month's counted deals (lib/dealCounted.js: primary signed, resale/rent collected) by their counted date. Closers get the deal count and participants get their credited contribution.
// Shown in the broker's morning brief, on the agency dashboard and the Team page.
"use strict";

const Stages = require("../domain/leadStages");
const { isManager } = require("../lib/authz");
const Vis = require("../lib/visibility");
const DealCounted = require("../lib/dealCounted");

const MAX_DEALS = 1000;

/** The Cairo month containing `now`: { start, end, days, dayOf }. */
const CAIRO_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" });

function monthOf(now = new Date()) {
  const [y, m, d] = CAIRO_DAY.format(now).split("-").map(Number);
  const start = Stages.cairoMonthStart(now); // a plain 24 h step is off by an hour across a DST change
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const end = new Date(start.getTime() + days * 24 * 3600 * 1000 + 3 * 3600 * 1000); // DST-safe: next month's Cairo midnight ± 1 h
  return { start, end: Stages.cairoDayAt(end, 0, 0), days, dayOf: d };
}

function parseTarget(v, max) {
  const s = String(v ?? "").replace(/[,\s]/g, "");
  if (!s) return null;
  const n = Number(s);
  return Number.isInteger(n) && n > 0 && n <= max ? n : NaN;
}

/** A manager sets (or clears) a broker's monthly target. */
async function setTarget(db, manager, brokerId, { deals, commission }) {
  if (!isManager(manager)) return { error: "forbidden" };
  const d = parseTarget(deals, MAX_DEALS);
  const c = parseTarget(commission, 1e12);
  if (Number.isNaN(d)) return { error: "target_deals" };
  if (Number.isNaN(c)) return { error: "target_commission" };
  if (!/^[0-9a-f-]{36}$/i.test(String(brokerId || ""))) return { error: "not_found" };
  const denied = await require("../lib/authz").memberDenied(db, manager, brokerId);
  if (denied) return denied;
  const { rows } = await db.query("UPDATE brokers SET target_deals = $3, target_commission = $4 WHERE id = $1 AND agency_id = $2 RETURNING id, name, target_deals, target_commission", [brokerId, manager.agency_id, d, c]);
  return rows[0] ? { ok: true, broker: rows[0] } : { error: "not_found" };
}

/** Progress for every active broker with a target (or one broker): Map id → { name, deals, commission, target_deals, target_commission }. */
async function progress(db, agencyId, { now = new Date(), brokerId = null, includeAll = false } = {}) {
  const m = monthOf(now);
  const { rows } = await db.query(
    `SELECT b.id, b.name, b.target_deals, b.target_commission,
            coalesce(x.n, 0)::int AS deals, coalesce(x.commission, 0)::bigint AS commission
       FROM brokers b
       LEFT JOIN (SELECT s.broker_id, count(DISTINCT d.id) FILTER (WHERE d.closing_broker_id = s.broker_id) AS n,
                        floor(sum(CASE WHEN configured.n > 0 THEN COALESCE(configured.credit_minor, 0) ELSE s.amount::numeric * 100 END) / 100) AS commission
                    FROM deals d JOIN deal_splits s ON s.deal_id = d.id AND s.agency_id = d.agency_id
                    LEFT JOIN leads l ON l.id = d.lead_id AND l.agency_id = d.agency_id
                    CROSS JOIN LATERAL (
                      SELECT count(*) AS n, sum(a.credit_egp_minor) AS credit_minor
                      FROM deal_money_balances m JOIN deal_money_allocations a ON a.balance_id = m.id AND a.agency_id = m.agency_id
                      WHERE m.agency_id = d.agency_id AND m.deal_id = d.id AND a.broker_id = s.broker_id
                    ) configured
                   WHERE ${Vis.leads("l")} AND d.agency_id = $1 AND ${DealCounted.countedIn("d", "$2", "$3")} GROUP BY 1) x ON x.broker_id = b.id
      WHERE b.agency_id = $1 AND b.is_active AND ($5 OR b.target_deals IS NOT NULL OR b.target_commission IS NOT NULL) AND ($4::uuid IS NULL OR b.id = $4)
      ORDER BY b.name`,
    [agencyId, m.start.toISOString(), m.end.toISOString(), brokerId, includeAll]
  );
  return new Map(rows.map((r) => [r.id, { ...r, commission: Number(r.commission), target_commission: r.target_commission === null ? null : Number(r.target_commission), month: m }]));
}

async function summary(db, actor, { now = new Date(), group = false } = {}) {
  const Authz = require("../lib/authz");
  const aggregate = group && Authz.isManager(actor);
  const ids = aggregate ? await require("../lib/dealScope").scopeIds(db, actor) : [actor.id];
  const rows = await progress(db, actor.agency_id, { now, brokerId: aggregate ? null : actor.id, includeAll: true });
  const combined = { deals: 0, commission: 0, target_deals: null, target_commission: null,
    scope: aggregate ? "agency" : "personal" };
  for (const [id, row] of rows) {
    if (ids && !ids.includes(id)) continue;
    combined.deals += row.deals;
    combined.commission += row.commission;
    if (row.target_deals != null) combined.target_deals = (combined.target_deals || 0) + row.target_deals;
    if (row.target_commission != null) combined.target_commission = (combined.target_commission || 0) + row.target_commission;
  }
  const month = monthOf(now);
  return { ...combined, daysLeft: month.days - month.dayOf + 1 };
}

const pct = (n, of) => (of ? Math.min(999, Math.round((n / of) * 100)) : null);

/** "🎯 This month: 2/4 deals · 30,000/100,000 EGP (30%)" for the brief; null without a target. */
function briefLine(p, lang, money) {
  if (!p) return null;
  const en = lang === "en";
  const parts = [];
  if (p.target_deals) parts.push(en ? `${p.deals}/${p.target_deals} deals` : `${p.deals}/${p.target_deals} صفقات`);
  if (p.target_commission) parts.push(`${money(p.commission)}/${money(p.target_commission)} (${pct(p.commission, p.target_commission)}%)`);
  const left = p.month.days - p.month.dayOf + 1;
  return `🎯 ${en ? "This month" : "هدف الشهر"}: ${parts.join(" · ")} · ${en ? `${left} days left` : `فاضل ${left} يوم`}`;
}

module.exports = { monthOf, setTarget, progress, briefLine, pct, summary };
