"use strict";

const Authz = require("./authz");

function closingScope(actor, scope) {
  if (scope === "agency" && Authz.isManager(actor)) return { sql: "TRUE", args: [] };
  if (scope === "me") return { sql: "d.closing_broker_id = ?", args: [actor.id] };
  if (scope === "team" && Authz.isTeamLead(actor)) {
    return {
      sql: "EXISTS (SELECT 1 FROM brokers hb WHERE hb.agency_id = d.agency_id AND hb.id = d.closing_broker_id AND hb.team_lead_id = ? AND hb.id <> hb.team_lead_id)",
      args: [actor.id]
    };
  }
  return { sql: "FALSE", args: [] };
}

function addClosingScope(where, params, actor, scope) {
  const { sql, args } = closingScope(actor, scope);
  where.push(args.length ? sql.replace("?", "$" + params.push(args[0])) : sql);
}

const BOOKED = "(d.deal_type = 'rent' OR (d.deal_type = 'sale' AND d.market = 'resale'))";

module.exports = { addClosingScope, BOOKED };
