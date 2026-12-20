// services/searchShortcuts.js — The Search screen's shortcuts: the short questions of domain/searchQuestions.js for one
// person, with a teammate, client and area from what they can see. A few reads, no AI, nothing stored.
"use strict";

const Authz = require("../lib/authz");
const Vis = require("../lib/visibility");
const Links = require("../lib/links");
const Leads = require("./leads");
const LeadScope = require("./leadScope");
const { GROUPS } = require("../domain/searchQuestions");

const roleOf = (actor) => Authz.isDataEntry(actor) ? "d" : Authz.isTeamLead(actor) ? "t" : Authz.isManager(actor) ? "o" : "b";
const MAX_PER_GROUP = 5;
const FALLBACK_AREA = ["التجمع", "New Cairo"];

async function samples(pool, actor, role) {
  const leadFilter = role === "b" && (Authz.isManager(actor) || Authz.isTeamLead(actor)) ? { brokerId: actor.id } : {};
  const scope = Leads.scopeWhere(actor, await LeadScope.open(pool, actor), leadFilter);
  const [client, area, member, teams] = await Promise.all([
    role === "d" ? null : pool.query(
      `SELECT l.name, l.assigned_broker_id FROM leads l LEFT JOIN brokers a ON a.id = l.assigned_broker_id AND a.agency_id = l.agency_id
        WHERE ${Vis.leads("l")} AND ${scope.where.join(" AND ")} AND l.name IS NOT NULL AND l.stage NOT IN ('won', 'lost')
        ORDER BY l.updated_at DESC LIMIT 20`, scope.args),
    pool.query(
      // The area the gazetteer linked, else the district or compound typed on the unit.
      `SELECT COALESCE(ar.name_ar, NULLIF(l.district, ''), NULLIF(l.compound, '')) AS name_ar,
              COALESCE(ar.name_en, NULLIF(l.district, ''), NULLIF(l.compound_en, ''), NULLIF(l.compound, '')) AS name_en
         FROM listings l LEFT JOIN areas ar ON ar.id = l.area_id
        WHERE ${Vis.units("l")} AND l.agency_id = $1 AND l.status = 'active'
        GROUP BY 1, 2 ORDER BY (max(COALESCE(ar.name_en, l.district, l.compound)) IS NULL), count(*) DESC LIMIT 1`, [actor.agency_id]),
    role === "o" || role === "t" ? pool.query(
      `SELECT br.id, br.name FROM brokers br LEFT JOIN leads l ON l.assigned_broker_id = br.id AND l.agency_id = br.agency_id AND ${Vis.leads("l")}
        WHERE br.agency_id = $1 AND br.is_active AND br.id <> $2 AND br.role <> 'data_entry' AND ($3::boolean IS FALSE OR br.team_lead_id = $2)
        GROUP BY br.id, br.name ORDER BY count(l.id) DESC, br.name LIMIT 1`, [actor.agency_id, actor.id, role === "t"]) : null,
    pool.query("SELECT 1 FROM brokers WHERE agency_id = $1 AND is_active AND role = 'team_lead' LIMIT 1", [actor.agency_id])
  ]);
  const at = area.rows[0];
  return {
    units: Boolean(at),
    teams: teams.rows.length > 0,
    clients: role !== "d" && client.rows.length > 0,
    client: client?.rows[0]?.name,
    // For "assign {client} to {name}": someone the teammate does not already have.
    other: client?.rows.find((c) => c.assigned_broker_id !== member?.rows[0]?.id)?.name,
    name: member?.rows[0]?.name,
    area: at?.name_en ? [at.name_ar || at.name_en, at.name_en] : null
  };
}

/** { groups: [{ id, title, command, helpUrl, items: [{ id, ar, en, need }] }] }; `need` greys a question ('client'|'unit'). */
async function forActor(pool, actor, { lang = "ar", scope } = {}) {
  const role = scope === "me" && !Authz.isDataEntry(actor) ? "b" : roleOf(actor);
  const have = await samples(pool, actor, role);
  const groups = [];
  for (const group of GROUPS) {
    if (group.id === "money" && role !== "o") continue;
    if (group.id === "team" && !have.teams) continue;
    const need = group.id === "units" ? (have.units ? null : "unit") : ["day", "showings", "leads", "do"].includes(group.id) && !have.clients ? "client" : null;
    const items = [];
    for (const item of group.items) {
      if (!item.short || !item.who.includes(role)) continue;
      const area = have.area || (!have.units ? FALLBACK_AREA : null);
      const fill = (text, i) => text.replace(/\{name\}/g, have.name || "{name}").replace(/\{client\}/g, (item.en.startsWith("assign ") ? have.other : have.client) || (i ? "a client" : "عميل"))
        .replace(/\{area\}/g, area ? area[i] : "{area}");
      const [ar, en] = [fill(item.ar, 0), fill(item.en, 1)];
      // No teammate to name: leave the question out rather than show a blank.
      if (/\{(name|area)\}/.test(ar + en)) continue;
      items.push({ id: item.en, ar, en, need });
    }
    if (!items.length) continue;
    groups.push({ id: group.id, title: role === "o" && group.id === "deals" ? { ar: "الصفقات", en: "Deals" } : { ar: group.ar, en: group.en }, command: Boolean(group.command),
      helpUrl: `${Links.appUrl("/guide", { tab: "questions", lang })}#q-${group.id}`, items: items.slice(0, MAX_PER_GROUP) });
  }
  return { groups };
}

module.exports = { forActor };
