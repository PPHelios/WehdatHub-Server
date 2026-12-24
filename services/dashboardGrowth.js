// services/dashboardGrowth.js — The dashboard's two comparisons: team against team, and commission against ad spend.
// Read-only. Numbers only: no client's name or phone.
"use strict";

const Stages = require("../domain/leadStages");
const Vis = require("../lib/visibility");
const Campaigns = require("./campaigns");

const AD_ROWS = 5;
const sum = (rows, key) => rows.reduce((total, row) => total + (Number(row[key]) || 0), 0);

/**
 * One row per team lead's team (the lead's own work included), best commission first; [] below two teams.
 * `brokers` are brokerActivity() rows for the period; `lateByBroker` is late commission in EGP by closing broker.
 */
async function teams(db, agencyId, { since, until, brokers, lateByBroker = new Map() }) {
  const { rows: people } = await db.query(
    `SELECT id, name, lower(role) = 'team_lead' AND is_active AS leads_team,
            CASE WHEN lower(role) = 'team_lead' THEN id ELSE team_lead_id END AS team_id
       FROM brokers WHERE agency_id = $1`,
    [agencyId]
  );
  const leads = people.filter((p) => p.leads_team);
  if (leads.length < 2) return [];
  const { rows: speed } = await db.query(
    `SELECT CASE WHEN lower(b.role) = 'team_lead' THEN b.id ELSE b.team_lead_id END AS team_id,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM (coalesce(fc.at, l.last_contact_at) - l.created_at)) / 60) AS m
       FROM leads l JOIN brokers b ON b.id = l.assigned_broker_id AND b.agency_id = l.agency_id
       LEFT JOIN LATERAL (SELECT min(e.created_at) AS at FROM lead_events e
                           WHERE e.lead_id = l.id AND e.agency_id = l.agency_id AND e.kind = 'contacted' AND e.undone_at IS NULL) fc ON true
      WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND l.created_at >= $2 AND l.created_at < $3 AND coalesce(fc.at, l.last_contact_at) >= l.created_at
      GROUP BY 1`,
    [agencyId, since.toISOString(), until.toISOString()]
  );
  const responseOf = new Map(speed.map((r) => [r.team_id, Math.round(Number(r.m))]));
  return leads.map((lead) => {
    const ids = new Set(people.filter((p) => p.team_id === lead.id).map((p) => p.id));
    const mine = brokers.filter((b) => ids.has(b.id));
    return {
      id: lead.id, name: lead.name, members: mine.filter((b) => b.active).length,
      leads: sum(mine, "leads"), viewings: sum(mine, "viewings"), deals: sum(mine, "deals"), commission: sum(mine, "commission"),
      responseMin: responseOf.get(lead.id) ?? null, late: [...ids].reduce((total, id) => total + (lateByBroker.get(id) || 0), 0)
    };
  }).sort((a, b) => b.commission - a.commission || b.deals - a.deals || a.name.localeCompare(b.name));
}

/** Commission against ad spend for the period: totals of the campaigns, the five biggest, and the leads with no campaign. */
async function ads(db, manager, { since, until, now }) {
  const range = { from: Stages.cairoDay(since), to: Stages.cairoDay(new Date(until.getTime() - 1)) };
  const report = await Campaigns.report(db, manager, { ...range, now });
  if (!report) return null;
  const list = report.campaigns;
  return {
    range: report.range,
    spend: sum(list, "spend"), leads: sum(list, "leads"), deals: sum(list, "deals"), commission: sum(list, "commission"),
    noCampaign: { leads: report.noCampaign.leads, deals: report.noCampaign.deals, commission: report.noCampaign.commission, share: report.noCampaignShare },
    campaigns: list.slice(0, AD_ROWS).map(({ id, name, spend, leads, deals, commission }) => ({ id, name, spend, leads, deals, commission })),
    more: list.length > AD_ROWS
  };
}

module.exports = { teams, ads };
