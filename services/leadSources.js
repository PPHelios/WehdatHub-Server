// services/leadSources.js — Lead sources for one period (a Cairo month or a date range): per source, the leads that arrived and the deals closed with a
// lead from it (not cancelled), with their commission. A lead without a source counts as "—". What was spent lives in
// campaigns (services/campaigns.js). Managers only; one agency only; numbers only (no client's name or phone).
"use strict";

const Stages = require("../domain/leadStages");
const { MANAGER_ROLES } = require("../lib/authz");
const Vis = require("../lib/visibility");
const DealCounted = require("../lib/dealCounted");

const isManager = (b) => MANAGER_ROLES.includes(String(b?.role || "").toLowerCase());
const NONE = "—";

/** "2026-10" → "2026-10-01"; anything else → the current Cairo month. */
function monthOf(text, now = new Date()) {
  const m = String(text || "").match(/^(\d{4})-(0[1-9]|1[0-2])$/);
  return m ? `${m[1]}-${m[2]}-01` : `${Stages.toCairoLocal(now).slice(0, 7)}-01`;
}

/** The instants a Cairo month starts and ends. */
function monthRange(month) {
  const [y, mo] = month.split("-").map(Number);
  const next = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`;
  return { since: Stages.fromCairoLocal(`${month.slice(0, 7)}-01T00:00`), until: Stages.fromCairoLocal(`${next}-01T00:00`) };
}

/**
 * The source report: { month, since, until, rows: [{ source, leads, deals, commission }], totals }, null for a broker who
 * isn't a manager, or { error } for a bad range. from/to/days win over month and read as the leads and deals lists do, so
 * a tapped number opens the same rows.
 */
async function report(pool, actor, { month: monthText = null, from = null, to = null, days = null, now = new Date() } = {}) {
  if (!isManager(actor)) return null;
  const month = monthOf(monthText, now);
  const range = from || to || days
    ? require("./dashboards").periodInterval({ days: days || undefined, from: from ? String(from) : null, to: to ? String(to) : null, now })
    : monthRange(month);
  if (range.error) return { error: range.error };
  const { since, until } = range;
  const args = [actor.agency_id, since.toISOString(), until.toISOString()];
  const [{ rows: leads }, { rows: deals }] = await Promise.all([
    pool.query(`SELECT COALESCE(NULLIF(source, ''), '${NONE}') AS source, count(*)::int AS n FROM leads WHERE ${Vis.leads("leads")} AND agency_id = $1 AND created_at >= $2 AND created_at < $3 GROUP BY 1`, args),
    pool.query(
      `SELECT COALESCE(NULLIF(l.source, ''), '${NONE}') AS source, count(*)::int AS n, COALESCE(sum(d.commission_total - d.external_share), 0)::bigint AS commission
         FROM deals d LEFT JOIN leads l ON l.id = d.lead_id
        WHERE ${Vis.leads("l")} AND d.agency_id = $1 AND ${DealCounted.countedIn("d", "$2", "$3")} GROUP BY 1`,
      args
    )
  ]);
  const by = new Map();
  const row = (source) => {
    if (!by.has(source)) by.set(source, { source, leads: 0, deals: 0, commission: 0 });
    return by.get(source);
  };
  for (const r of leads) row(r.source).leads = r.n;
  for (const r of deals) Object.assign(row(r.source), { deals: r.n, commission: Number(r.commission) });
  // The common sources are always listed, even before their first lead.
  for (const [en] of Stages.SOURCES) row(en);
  const rows = [...by.values()]
    .sort((a, b) => b.leads - a.leads || a.source.localeCompare(b.source));
  const totals = rows.reduce((t, r) => ({ leads: t.leads + r.leads, deals: t.deals + r.deals, commission: t.commission + r.commission }), { leads: 0, deals: 0, commission: 0 });
  return { month, since: since.toISOString(), until: until.toISOString(), rows, totals };
}

module.exports = { NONE, monthOf, monthRange, report };
