// services/campaigns.js — Ad campaigns: a manager adds one (platform, dates, total cost); leads link to it, and the report
// shows spend, leads, showings, deals, cost per lead/showing/deal and a verdict per campaign, per platform and over time. Managers only; one
// agency only; numbers only (no client's name or phone).
"use strict";

const Stages = require("../domain/leadStages");
const C = require("../domain/campaigns");
const DealCounted = require("../lib/dealCounted");
const Vis = require("../lib/visibility");
const { MANAGER_ROLES } = require("../lib/authz");

const isManager = (b) => MANAGER_ROLES.includes(String(b?.role || "").toLowerCase());
const MAX_RANGE_DAYS = 731;
const MAX_CAMPAIGNS = 300;
const COLS = "id, name, platform, start_date::text AS start_date, end_date::text AS end_date, cost_egp::bigint AS cost_egp, note, created_at";
/** A showing that happened: recorded as done, not a no-show, and not undone. */
const SHOWING_DONE = "e.kind = 'follow_up_done' AND e.data->>'kind' = 'viewing' AND e.data->>'came' IS DISTINCT FROM 'false' AND e.undone_at IS NULL";
const today = (now = new Date()) => Stages.cairoDay(now);
const fixed = (c) => ({ ...c, cost_egp: Number(c.cost_egp) });

function cleanInput(b = {}, now = new Date()) {
  const name = String(b.name ?? "").trim();
  if (!name || name.length > 80) return { error: "name" };
  const platform = String(b.platform ?? "").trim();
  if (!C.PLATFORMS.includes(platform)) return { error: "platform" };
  const startDate = String(b.startDate ?? "");
  if (!C.isYmd(startDate)) return { error: "start_date" };
  // The end date is required: the cost is spread over the campaign's days, so an open end would change past numbers every day.
  const endDate = String(b.endDate ?? "");
  if (!C.isYmd(endDate) || endDate < startDate) return { error: "end_date" };
  const text = String(b.cost ?? "0").replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x660)).replace(/[,\s٬]/g, "");
  if (!/^\d{1,12}$/.test(text)) return { error: "cost" };
  const note = String(b.note ?? "").trim();
  if (note.length > 300) return { error: "note" };
  return { value: { name, platform, startDate: b.startDate, endDate, cost: Number(text), note: note || null } };
}

async function list(pool, actor) {
  if (!isManager(actor)) return null;
  const { rows } = await pool.query(`SELECT ${COLS} FROM campaigns WHERE agency_id = $1 ORDER BY start_date DESC, created_at DESC LIMIT ${MAX_CAMPAIGNS}`, [actor.agency_id]);
  return rows.map(fixed);
}

/** The campaigns a lead from `source` arriving at `at` could belong to: same platform, covering that Cairo day; the latest start wins. */
async function resolveFor(db, agencyId, source, at = new Date()) {
  const src = String(source || "").trim();
  if (!C.PLATFORMS.includes(src) || src === "Other") return null;
  const { rows } = await db.query(
    "SELECT id FROM campaigns WHERE agency_id = $1 AND platform = $2 AND start_date <= $3::date AND (end_date IS NULL OR end_date >= $3::date) ORDER BY start_date DESC, created_at DESC LIMIT 1",
    [agencyId, src, today(at)]
  );
  return rows[0]?.id || null;
}

/** The campaigns a broker can pick on a lead (running today): id, name, platform only (no cost). Any broker of the agency. */
async function pickList(db, agencyId, now = new Date()) {
  const { rows } = await db.query(
    "SELECT id, name, platform FROM campaigns WHERE agency_id = $1 AND start_date <= $2::date AND (end_date IS NULL OR end_date >= $2::date) ORDER BY start_date DESC, created_at DESC LIMIT 50",
    [agencyId, today(now)]
  );
  return rows;
}

/** True when the campaign exists in this agency (so a lead can be linked to it). */
async function exists(db, agencyId, id) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id || ""))) return false;
  return (await db.query("SELECT 1 FROM campaigns WHERE id = $1 AND agency_id = $2", [id, agencyId])).rows.length > 0;
}

/** The platform of one of this agency's campaigns (null when it is not theirs). */
async function platformOf(db, agencyId, id) {
  if (!/^[0-9a-f-]{36}$/i.test(String(id || ""))) return null;
  return (await db.query("SELECT platform FROM campaigns WHERE id = $1 AND agency_id = $2", [id, agencyId])).rows[0]?.platform || null;
}

async function create(pool, actor, body) {
  if (!isManager(actor)) return { error: "forbidden" };
  const v = cleanInput(body);
  if (v.error) return { error: v.error };
  const { name, platform, startDate, endDate, cost, note } = v.value;
  // The cap is checked inside the INSERT, so two requests at once cannot both pass it.
  const { rows } = await pool.query(
    `INSERT INTO campaigns (agency_id, name, platform, start_date, end_date, cost_egp, note, created_by)
     SELECT $1, $2, $3, $4, $5, $6, $7, $8 WHERE (SELECT count(*) FROM campaigns WHERE agency_id = $1) < $9 RETURNING ${COLS}`,
    [actor.agency_id, name, platform, startDate, endDate, cost, note, actor.id, MAX_CAMPAIGNS]
  );
  if (!rows[0]) return { error: "too_many" };
  return { ok: true, campaign: fixed(rows[0]) };
}

async function update(pool, actor, id, body) {
  if (!isManager(actor)) return { error: "forbidden" };
  const v = cleanInput(body);
  if (v.error) return { error: v.error };
  const { name, platform, startDate, endDate, cost, note } = v.value;
  if (!(await exists(pool, actor.agency_id, id))) return { error: "not_found" };
  const { rows } = await pool.query(
    `UPDATE campaigns SET name = $3, platform = $4, start_date = $5, end_date = $6, cost_egp = $7, note = $8, updated_at = now() WHERE id = $1 AND agency_id = $2 RETURNING ${COLS}`,
    [id, actor.agency_id, name, platform, startDate, endDate, cost, note]
  );
  return { ok: true, campaign: fixed(rows[0]) };
}

/** Deleting keeps the leads: they simply have no campaign afterwards. */
async function remove(pool, actor, id) {
  if (!isManager(actor)) return { error: "forbidden" };
  if (!(await exists(pool, actor.agency_id, id))) return { error: "not_found" };
  await pool.query("DELETE FROM campaigns WHERE id = $1 AND agency_id = $2", [id, actor.agency_id]);
  return { ok: true };
}

/** One campaign's report row plus its newest leads (ref, stage, day only). */
async function detail(pool, actor, id, opts = {}) {
  if (!isManager(actor)) return null;
  if (!/^[0-9a-f-]{36}$/i.test(String(id || ""))) return { error: "not_found" };
  const own = (await pool.query(`SELECT ${COLS} FROM campaigns WHERE id = $1 AND agency_id = $2`, [id, actor.agency_id])).rows[0];
  if (!own) return { error: "not_found" };
  // Its whole life by default: from its first day to its last. shortcut: report() caps a window at 731 days, so a campaign longer than 2 years shows only its last 731; lift the cap here if that ever happens.
  const last = C.lastDay(own, today());
  const r = await report(pool, actor, { ...opts, campaignIds: [id], from: opts.from || own.start_date, to: opts.to || last, uncapped: true });
  const { rows } = await pool.query(
    `SELECT ref, stage, (created_at AT TIME ZONE 'Africa/Cairo')::date::text AS day FROM leads WHERE ${Vis.leads("leads")} AND agency_id = $1 AND campaign_id = $2 ORDER BY created_at DESC LIMIT 50`,
    [actor.agency_id, id]
  );
  const base = { id: own.id, name: own.name, platform: own.platform, startDate: own.start_date, endDate: own.end_date, cost: Number(own.cost_egp), note: own.note, spend: 0, leads: 0, showings: 0, deals: 0, commission: 0, perLead: null, perShowing: null, perDeal: null, verdict: "new" };
  return { campaign: { ...base, ...(r.campaigns[0] || {}) }, leads: rows };
}

/** Defaults: the last 30 Cairo days. Range is capped, from <= to. */
function rangeOf({ from, to, uncapped } = {}, now = new Date()) {
  const t = today(now);
  const end = C.isYmd(to) ? to : t;
  let start = C.isYmd(from) ? from : C.ymdOf(C.dayNum(end) - 29);
  if (start > end) start = end;
  if (!uncapped && C.dayNum(end) - C.dayNum(start) + 1 > MAX_RANGE_DAYS) start = C.ymdOf(C.dayNum(end) - (MAX_RANGE_DAYS - 1));
  return { from: start, to: end };
}

const bounds = (from, to) => ({
  since: Stages.fromCairoLocal(`${from}T00:00`),
  until: Stages.fromCairoLocal(`${C.ymdOf(C.dayNum(to) + 1)}T00:00`)
});

/** Leads, showings (the client came) and deals grouped by campaign, source and Cairo day for [from, to]. */
async function counts(pool, agencyId, from, to) {
  const { since, until } = bounds(from, to);
  const args = [agencyId, since.toISOString(), until.toISOString()];
  const [leads, showings, deals] = await Promise.all([
    pool.query(
      `SELECT campaign_id, COALESCE(source, '') AS source, (created_at AT TIME ZONE 'Africa/Cairo')::date::text AS day, count(*)::int AS n
         FROM leads WHERE ${Vis.leads("leads")} AND agency_id = $1 AND created_at >= $2 AND created_at < $3 GROUP BY 1, 2, 3`, args),
    pool.query(
      `SELECT l.campaign_id, COALESCE(l.source, '') AS source, count(*)::int AS n
         FROM lead_events e JOIN leads l ON l.id = e.lead_id AND l.agency_id = e.agency_id
        WHERE ${Vis.leads("l")} AND e.agency_id = $1 AND ${SHOWING_DONE} AND e.created_at >= $2 AND e.created_at < $3 GROUP BY 1, 2`, args),
    pool.query(
      `SELECT l.campaign_id, COALESCE(l.source, '') AS source, (${DealCounted.countedAt("d")} AT TIME ZONE 'Africa/Cairo')::date::text AS day,
              count(*)::int AS n, COALESCE(sum(d.commission_total - d.external_share), 0)::bigint AS commission
         FROM deals d JOIN leads l ON l.id = d.lead_id
        WHERE ${Vis.leads("l")} AND d.agency_id = $1 AND ${DealCounted.countedIn("d", "$2", "$3")} GROUP BY 1, 2, 3`, args)
  ]);
  return { leads: leads.rows, showings: showings.rows, deals: deals.rows };
}

/**
 * Pure: combine campaigns and counts into rows, platforms and totals for the chosen filters.
 * Filters: platforms (names) and campaignIds, both optional; a campaign must pass both. Leads without a campaign
 * count as "no campaign" when no campaign filter is set and their source is in the platform filter (or none is set).
 */
function build(campaigns, data, { from, to, platforms = [], campaignIds = [], now = new Date() }) {
  const t = today(now);
  const pass = (c) => (!platforms.length || platforms.includes(c.platform)) && (!campaignIds.length || campaignIds.includes(c.id));
  const chosen = campaigns.filter(pass);
  const byId = new Map(chosen.map((c) => [c.id, c]));
  const rows = new Map(chosen.map((c) => [c.id, { id: c.id, name: c.name, platform: c.platform, startDate: c.start_date, endDate: c.end_date, cost: c.cost_egp, spend: Math.round(C.costIn(c, from, to, t)), leads: 0, showings: 0, deals: 0, commission: 0 }]));
  const none = { leads: 0, showings: 0, deals: 0, commission: 0 };
  const noneOk = !campaignIds.length;
  const sourceOk = (s) => !platforms.length || platforms.includes(s);
  const days = new Map(); // day → { leads, deals }
  const bump = (day, k, n) => { const d = days.get(day) || { leads: 0, deals: 0 }; d[k] += n; days.set(day, d); };
  for (const r of data.leads) {
    const row = r.campaign_id && rows.get(r.campaign_id);
    if (row) { row.leads += r.n; bump(r.day, "leads", r.n); }
    else if (!r.campaign_id && noneOk && sourceOk(r.source)) { none.leads += r.n; bump(r.day, "leads", r.n); }
  }
  for (const r of data.showings || []) {
    const row = r.campaign_id && rows.get(r.campaign_id);
    if (row) row.showings += r.n;
    else if (!r.campaign_id && noneOk && sourceOk(r.source)) none.showings += r.n;
  }
  for (const r of data.deals) {
    const row = r.campaign_id && rows.get(r.campaign_id);
    if (row) { row.deals += r.n; row.commission += Number(r.commission); bump(r.day, "deals", r.n); }
    else if (!r.campaign_id && noneOk && sourceOk(r.source)) { none.deals += r.n; none.commission += Number(r.commission); bump(r.day, "deals", r.n); }
  }
  const list = [...rows.values()].filter((r) => r.spend > 0 || r.leads > 0 || r.showings > 0 || r.deals > 0);
  const med = C.median(list.filter((r) => r.spend >= 1000 && r.leads > 0).map((r) => r.spend / r.leads));
  for (const r of list) {
    r.perLead = C.per(r.spend, r.leads);
    r.perShowing = C.per(r.spend, r.showings);
    r.perDeal = C.per(r.spend, r.deals);
    const started = Math.max(C.dayNum(r.startDate), C.dayNum(from));
    r.verdict = C.verdict(r, med, Math.min(C.dayNum(to), C.dayNum(C.lastDay({ start_date: r.startDate, end_date: r.endDate }, t))) - started + 1);
  }
  list.sort((a, b) => b.spend - a.spend || b.leads - a.leads || a.name.localeCompare(b.name));

  const plat = new Map();
  for (const r of list) {
    const p = plat.get(r.platform) || { platform: r.platform, spend: 0, leads: 0, showings: 0, deals: 0, commission: 0 };
    p.spend += r.spend; p.leads += r.leads; p.showings += r.showings; p.deals += r.deals; p.commission += r.commission;
    plat.set(r.platform, p);
  }
  const totals = { spend: 0, leads: none.leads, showings: none.showings, deals: none.deals, commission: none.commission };
  for (const r of list) { totals.spend += r.spend; totals.leads += r.leads; totals.showings += r.showings; totals.deals += r.deals; totals.commission += r.commission; }
  totals.perLead = C.per(totals.spend, totals.leads);
  totals.perShowing = C.per(totals.spend, totals.showings);
  totals.perDeal = C.per(totals.spend, totals.deals);
  const attributedLeads = totals.leads - none.leads;
  const byPlatform = [...plat.values()].map((p) => ({
    ...p,
    perLead: C.per(p.spend, p.leads),
    perShowing: C.per(p.spend, p.showings),
    perDeal: C.per(p.spend, p.deals),
    spendShare: totals.spend ? Math.round((p.spend / totals.spend) * 100) : 0,
    leadShare: attributedLeads ? Math.round((p.leads / attributedLeads) * 100) : 0
  })).sort((a, b) => b.spend - a.spend);
  return { campaigns: list, byPlatform, totals, noCampaign: none, noCampaignShare: totals.leads ? Math.round((none.leads / totals.leads) * 100) : 0, days, chosen };
}

/** Spend and leads per bucket (day under 46 days, week under 200, else month) over [from, to]. */
function series(chosen, days, { from, to, now = new Date() }) {
  const t = today(now);
  const span = C.dayNum(to) - C.dayNum(from) + 1;
  const bucket = (ymd) => (span <= 45 ? ymd : span <= 200 ? C.ymdOf(C.dayNum(ymd) - ((C.dayNum(ymd) + 3) % 7)) : ymd.slice(0, 7));
  const out = new Map();
  const at = (ymd) => { const k = bucket(ymd); if (!out.has(k)) out.set(k, { key: k, spend: 0, leads: 0, deals: 0 }); return out.get(k); };
  const rates = chosen.map((c) => ({ a: C.dayNum(c.start_date), z: C.dayNum(C.lastDay(c, t)), r: C.dailyCost(c, t) }));
  for (let d = C.dayNum(from); d <= C.dayNum(to); d++) {
    const ymd = C.ymdOf(d);
    const b = at(ymd);
    for (const x of rates) if (d >= x.a && d <= x.z) b.spend += x.r;
    const x = days.get(ymd);
    if (x) { b.leads += x.leads; b.deals += x.deals; }
  }
  // Round the running total, so the bars add up to the spend tile (rounding each bar alone drifts).
  let cum = 0, done = 0;
  return [...out.values()].map((b) => { cum += b.spend; const spend = Math.round(cum) - done; done += spend; return { ...b, spend }; });
}

/** Up to three plain findings as codes the screens turn into sentences (no AI). */
function insights(rep) {
  const out = [];
  for (const c of rep.campaigns) if (c.verdict === "stop") out.push({ kind: "no_leads", name: c.name, spend: c.spend });
  const ranked = rep.byPlatform.filter((p) => p.perLead && p.leads >= 5).sort((a, b) => a.perLead - b.perLead);
  if (ranked.length >= 2) {
    const lo = ranked[0], hi = ranked[ranked.length - 1];
    if (hi.perLead >= lo.perLead * 1.5) out.push({ kind: "platform_gap", cheap: lo.platform, dear: hi.platform, ratio: Math.round((hi.perLead / lo.perLead) * 10) / 10 });
  }
  const skew = rep.byPlatform.find((p) => p.spendShare >= 40 && p.spendShare - p.leadShare >= 25 && rep.totals.leads >= 10);
  if (skew) out.push({ kind: "spend_vs_leads", platform: skew.platform, spendShare: skew.spendShare, leadShare: skew.leadShare });
  if (rep.noCampaignShare >= 30 && rep.totals.leads >= 10) out.push({ kind: "no_campaign", share: rep.noCampaignShare });
  return out.slice(0, 3);
}

/** The analytics page's data. Filters: from/to (Cairo days), platforms[], campaignIds[]. → null for a non-manager. */
async function report(pool, actor, { from, to, platforms = [], campaignIds = [], now = new Date(), uncapped = false } = {}) {
  if (!isManager(actor)) return null;
  const range = rangeOf({ from, to, uncapped }, now);
  const span = C.dayNum(range.to) - C.dayNum(range.from) + 1;
  const prev = { from: C.ymdOf(C.dayNum(range.from) - span), to: C.ymdOf(C.dayNum(range.from) - 1) };
  const cleanP = [].concat(platforms || []).map(String).filter((p) => C.PLATFORMS.includes(p));
  const cleanC = [].concat(campaignIds || []).map(String).filter((i) => /^[0-9a-f-]{36}$/i.test(i)).slice(0, 50);
  const all = await list(pool, actor);
  const [cur, old] = await Promise.all([counts(pool, actor.agency_id, range.from, range.to), counts(pool, actor.agency_id, prev.from, prev.to)]);
  const filters = { platforms: cleanP, campaignIds: cleanC, now };
  const rep = build(all, cur, { ...range, ...filters });
  const before = build(all, old, { ...prev, ...filters });
  const { days, chosen, ...rest } = rep;
  return {
    ...rest,
    range,
    previous: { range: prev, totals: before.totals },
    series: series(chosen, days, { ...range, now }),
    insights: insights(rep),
    platforms: C.PLATFORMS,
    filters: { platforms: cleanP, campaignIds: cleanC }
  };
}

module.exports = { platformOf, pickList, list, create, update, remove, detail, report, resolveFor, exists, rangeOf, build, cleanInput };
