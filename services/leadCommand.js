// services/leadCommand.js — A typed or spoken client command in the app: the AI reads it (the bot's lead_update prompt,
// domain/leadUpdate.js) and nothing is written to any lead; POST /leads/:ref/update applies what the broker confirms.
// Names and phones are never logged. Charging: services/aiCharge.js.
"use strict";

const Charge = require("./aiCharge");
const Update = require("../domain/leadUpdate");
const Stages = require("../domain/leadStages");
const Card = require("../domain/leadCard");
const Authz = require("../lib/authz");
const Vis = require("../lib/visibility");
const Store = require("../lib/listingStore");
const LeadIntake = require("../lib/leadIntake");
const Leads = require("./leads");

const MAX_CANDIDATES = 10;

/** The leads this broker may change that the "L-0042" in the text, or the name, points at. */
async function candidatesFor(pool, broker, text, name) {
  const actor = Authz.isManager(broker) ? broker : { ...broker, workspace: await require("../lib/workspace").stateOf(pool, broker.agency_id, { role: broker.role }) };
  const may = (l) => Authz.canEditLead(actor, l) || Authz.canCollaborateLead(actor, l);
  const ref = Update.refIn(text);
  const { rows } = await pool.query(
    `SELECT leads.*, (SELECT a.team_lead_id FROM brokers a WHERE a.id = leads.assigned_broker_id AND a.agency_id = leads.agency_id) AS assignee_team_lead_id
       FROM leads WHERE ${Vis.leads("leads")} AND agency_id = $1 AND ${ref ? "ref = $2" : `stage NOT IN ${Stages.CLOSED_SQL}`}
      ORDER BY last_activity_at DESC LIMIT 2000`,
    ref ? [broker.agency_id, ref] : [broker.agency_id]
  );
  const mine = rows.filter(may);
  let found = mine;
  if (!ref) {
    found = name ? Update.matchName(name, mine) : [];
    if (!found.length) found = Update.namesIn(text, mine);
  }
  return found.slice(0, MAX_CANDIDATES).map((l) => ({ ref: Card.refLabel(l.ref), name: l.name || "" }));
}

/** Throws like the AI gateway (blocked or down). → { kind: "search" } | { kind: "command", change, name?, candidates, problem?, readToken? } */
async function read(pool, AI, broker, { text, lang = "ar", voicePaid = false, now = new Date() }) {
  if (!voicePaid) await Charge.assertCredits(pool, broker);
  // The call itself is free: the action is charged below, and a "this is a search" answer is paid by the search it becomes.
  const u = await LeadIntake.extractUpdate(AI, { text, lang, focusName: null, ctx: { pool, broker, free: true, voicePaid } });
  if (u.isSearch) return { kind: "search" };
  const change = {};
  if (u.stage) change.stage = u.stage;
  if (u.note) change.note = u.note;
  if (u.stage === "lost" && u.lostReason) change.lostReason = u.lostReason;
  if (u.contacted) change.contacted = true;
  const at = u.followUp ? Update.followUpAt(u.followUp) : null;
  if (at) change.followUp = { at: at.toISOString(), kind: u.followUp.kind, ...(u.followUp.unitCode ? { unitCode: u.followUp.unitCode } : {}) };
  let problem = null;
  if (u.moreClients) problem = "multiple_clients";
  else if (at && at <= now) problem = "follow_up_past";
  else if (at && u.followUp.unitCode && !(await Store.findByCode(pool, broker.agency_id, u.followUp.unitCode))) problem = "unit_not_found";
  const out = { kind: "command", change, ...(u.leadName ? { name: u.leadName } : {}), candidates: await candidatesFor(pool, broker, text, u.leadName), ...(problem ? { problem } : {}) };
  // Nothing understood is a failed action: not charged, and no proof of payment.
  if (!Object.keys(change).length && !u.leadName) return out;
  out.readToken = Charge.readToken(broker.id);
  if (!voicePaid) await Charge.record(pool, broker, "client_command", { nonce: Charge.readNonce(out.readToken, broker.id) });
  return out;
}

/**
 * After an applied command (it has a requestId): 1 credit unless a voice note or the AI read already paid. A readToken
 * covers one apply. Without credits, or with the client AI switched off, the command was applied for free.
 */
async function chargeApply(pool, broker, { text = "", voiceToken = null, readToken = null }) {
  if (voiceToken && Charge.voicePaid(voiceToken, broker.id, String(text).trim())) return;
  const nonce = readToken ? Charge.readNonce(readToken, broker.id) : null;
  if (nonce) {
    const used = await pool.query("SELECT 1 FROM operation_logs WHERE agency_id = $1 AND operation_type = 'client_command' AND metadata->>'used' = $2 LIMIT 1", [broker.agency_id, nonce]);
    if (!used.rows.length) return Charge.record(pool, broker, "client_command", { used: nonce, free: true });
  }
  if (!(await require("./aiSwitches").isOn(pool, broker.agency_id, "clients_text"))) return;
  try {
    await Charge.assertCredits(pool, broker);
  } catch (err) {
    if (err.code) return;
    throw err;
  }
  await Charge.record(pool, broker, "client_command");
}

module.exports = { read, chargeApply, candidatesFor };
