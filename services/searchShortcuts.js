// services/searchShortcuts.js — The Search screen's shortcuts: the short questions of domain/searchQuestions.js for one
// person, with a teammate, client and area from what they can see. A few reads, no AI, nothing stored.
"use strict";

const Authz = require("../lib/authz");
const Vis = require("../lib/visibility");
const Links = require("../lib/links");
const Leads = require("./leads");
const LeadScope = require("./leadScope");
const { GROUPS } = require("../domain/searchQuestions");
const { allows } = require("../domain/segments");

const roleOf = (actor) => Authz.isDataEntry(actor) ? "d" : Authz.isTeamLead(actor) ? "t" : Authz.isManager(actor) ? "o" : "b";
const MAX_PER_GROUP = 5;
const FALLBACK_AREA = ["التجمع", "New Cairo"];

async function samples(pool, actor, role, scope) {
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

async function extras(pool, actor, role, leadFilter) {
  // A team lead's "overdue calls" and "showings" answers list the team's brokers, not the lead's own.
  const tabs = role === "t" ? { teamLeadId: "members" } : leadFilter;
  // Each number is the lead list its answer opens (services/leads.js), so the two cannot differ.
  const total = (filter, who = tabs) => Leads.listLeads(pool, actor, { ...who, ...filter, countOnly: true }).then((r) => r.total);
  const [favs, recent, counts] = await Promise.all([
    pool.query(
      `SELECT id, name, alerts_enabled FROM saved_searches
        WHERE agency_id = $1 AND broker_id = $2 AND lead_id IS NULL AND fulfilled_at IS NULL
        ORDER BY created_at DESC LIMIT $3`, [actor.agency_id, actor.id, MAX_PER_GROUP]),
    pool.query(
      `SELECT query_text AS q, max(created_at) AS last_at,
              (array_agg(CASE WHEN channel = 'ask' THEN 'primary' ELSE used_filters->>'market' END ORDER BY created_at DESC))[1] AS market
         FROM search_log
        WHERE agency_id = $1 AND broker_id = $2 AND btrim(query_text) <> ''
        GROUP BY query_text ORDER BY last_at DESC LIMIT $3`, [actor.agency_id, actor.id, MAX_PER_GROUP]),
    role === "d" ? null : Promise.all([total(Leads.HOME_CALL_TABS.overdue_calls), total({ queue: "uncontacted" }, leadFilter), total(Leads.HOME_CALL_TABS.viewings_today)])
  ]);
  const arN = (n, one, two, few, many) => (n === 1 ? one : n === 2 ? two : n <= 10 ? `${n} ${few}` : `${n} ${many}`);
  const [overdue, uncontacted, showings] = counts || [];
  const c = { overdue, uncontacted, showings };
  const suggested = [];
  if (c.overdue > 0) suggested.push({ id: "overdue", count: c.overdue, ar: `عندك ${arN(c.overdue, "متابعة متأخرة", "متابعتين متأخرين", "متابعات متأخرة", "متابعة متأخرة")}`, en: `${c.overdue} overdue follow-up${c.overdue === 1 ? "" : "s"}`, query: { ar: "مكالمات متأخرة", en: "overdue calls" } });
  if (c.uncontacted > 0) suggested.push({ id: "uncontacted", count: c.uncontacted, ar: arN(c.uncontacted, "عميل لسه محدش كلمه", "عميلين لسه محدش كلمهم", "عملاء لسه محدش كلمهم", "عميل لسه محدش كلمهم"), en: `${c.uncontacted} uncontacted lead${c.uncontacted === 1 ? "" : "s"}`, query: { ar: "عملاء لسه محدش كلمهم", en: "uncontacted leads" } });
  if (c.showings > 0) suggested.push({ id: "showings", count: c.showings, ar: `عندك ${arN(c.showings, "معاينة", "معاينتين", "معاينات", "معاينة")} النهارده`, en: `${c.showings} showing${c.showings === 1 ? "" : "s"} today`, query: { ar: "معاينات باقي النهارده", en: "showings left today" } });
  return {
    favorites: favs.rows.map((r) => ({ id: r.id, name: r.name, alerts: Boolean(r.alerts_enabled) })),
    recent: recent.rows.map((r) => r.q),
    recentModes: Object.fromEntries(recent.rows.map((r) => [r.q, ["resale", "primary"].includes(r.market) ? r.market : "auto"])),
    suggested
  };
}

/** { groups, favorites, recent, suggested }; `need` greys a question ('client'|'unit'). */
async function forActor(pool, actor, { lang = "ar", scope, app = false, fromApp = false } = {}) {
  const isApp = Boolean(app || fromApp);
  const role = scope === "me" && !Authz.isDataEntry(actor) ? "b" : roleOf(actor);
  const leadFilter = role === "b" && (Authz.isManager(actor) || Authz.isTeamLead(actor)) ? { brokerId: actor.id } : {};
  const leadScope = Leads.scopeWhere(actor, await LeadScope.open(pool, actor), leadFilter);
  const [have, more] = await Promise.all([
    samples(pool, actor, role, leadScope),
    extras(pool, actor, role, leadFilter)
  ]);
  const hasTeam = !actor.workspace || allows(actor.workspace, "seeAll");
  const groups = [];
  for (const group of GROUPS) {
    if (group.id === "money" && (role !== "o" || !hasTeam)) continue;
    if (group.id === "team" && !have.teams) continue;
    const need = group.id === "units" ? (have.units ? null : "unit") : ["day", "showings", "leads", "do"].includes(group.id) && !have.clients ? "client" : null;
    const items = [];
    for (const item of group.items) {
      if (!item.short || !item.who.includes(role)) continue;
      if (!hasTeam && item.en === "what needs my attention") continue;
      const area = have.area || (!have.units ? FALLBACK_AREA : null);
      const fill = (text, i) => text.replace(/\{name\}/g, have.name || "{name}").replace(/\{client\}/g, (item.en.startsWith("assign ") ? have.other : have.client) || (i ? "a client" : "عميل"))
        .replace(/\{area\}/g, area ? area[i] : "{area}");
      const [ar, en] = [fill(item.ar, 0), fill(item.en, 1)];
      // No teammate to name: leave the question out rather than show a blank.
      if (/\{(name|area)\}/.test(ar + en)) continue;
      // The mode the app or web must send with it. Prices and counts are reports, which only Auto routes.
      const reportQ = /^(?:prices|how many)\b/.test(item.en);
      items.push({ id: item.en, ar, en, need, mode: group.command || reportQ ? "auto" : group.mode || "auto" });
    }
    if (!items.length) continue;
    groups.push({ id: group.id, title: role === "o" && group.id === "deals" ? { ar: "الصفقات", en: "Deals" } : { ar: group.ar, en: group.en }, command: Boolean(group.command),
      helpUrl: `${Links.appUrl("/guide", { tab: "questions", lang, ...(isApp ? { app: "1" } : {}) })}#q-${group.id}`, items: items.slice(0, MAX_PER_GROUP) });
  }
  return { groups, ...more };
}

module.exports = { forActor };
