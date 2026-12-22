// lib/authz.js — Who may see or change a listing, a lead or a deal (the single copy; routes and services call this)
"use strict";

const { getConfig } = require("../config");
const Stages = require("../domain/leadStages");

const MANAGER_ROLES = ["admin", "owner", "manager"];
/** Data entry: adds units by hand and edits any unit that is not VIP. No leads, deals, owner pages or imports. */
const DATA_ENTRY_ROLE = "data_entry";

/** Same agency is required for everything; changing a unit needs ownership or a manager role. */
function canView(broker, listing) {
  return Boolean(broker && listing && broker.agency_id && listing.agency_id === broker.agency_id);
}

function canEdit(broker, listing) {
  if (!broker || !listing) return false;
  if (listing.agency_id && listing.agency_id !== broker.agency_id) return false;
  if (MANAGER_ROLES.includes(String(broker.role || "").toLowerCase())) return true;
  if (isDataEntry(broker)) return listing.is_private !== true;
  return listing.broker_id === broker.id;
}

const isManager = (broker) => MANAGER_ROLES.includes(String(broker?.role || "").toLowerCase());
/** The agency owner: the one role above managers (plan and payments, managers, secret-details switch, deleting agency data). */
const isAgencyOwner = (broker) => String(broker?.role || "").toLowerCase() === "owner";
const sameAgency = (broker, row) => Boolean(broker && row && broker.agency_id && row.agency_id === broker.agency_id);

const isBroker = (broker) => ["broker", "agent"].includes(String(broker?.role || "").toLowerCase());

function canEditSharedUnit(broker, listing) {
  return Boolean(broker?.workspace?.brokersEditColleagueUnits && isBroker(broker) && sameAgency(broker, listing) &&
    listing.is_private !== true && listing.status !== "deleted" && listing.broker_id !== broker.id);
}

function canDeleteUnit(broker, listing) {
  if (broker?.workspace?.tier === "team" && (isBroker(broker) || isTeamLead(broker))) return false;
  return canEdit(broker, listing);
}

const isDataEntry = (broker) => String(broker?.role || "").toLowerCase() === DATA_ENTRY_ROLE;

/**
 * The CRM owner: the product owner, whose broker id is listed in OWNER_BROKER_IDS. Not part of any agency's work: their own
 * view has the app-tracking pages and the app's alerts only (web/html.js, lib/notifications.js).
 */
const isCrmOwner = (broker, config = getConfig()) => Boolean(broker?.id) && config.owner.brokerIds.includes(String(broker.id).toLowerCase());

const isTeamLead = (broker) => String(broker?.role || "").toLowerCase() === "team_lead";

/**
 * Q1: managers see every lead in the agency; a broker sees the leads assigned to them (unassigned: managers only). A team
 * lead also sees the leads assigned to a broker in their team (the lead row carries the assignee's team lead).
 */
function canViewLead(broker, lead, agencyOpen = false) {
  if (!sameAgency(broker, lead)) return false;
  if (isManager(broker)) return true;
  // The agency owner's switch "brokers see all leads" (services/leadScope.js) lets a broker read any lead of the agency.
  if (agencyOpen && !isDataEntry(broker)) return true;
  return canWorkLead(broker, lead);
}

/** Own leads: assigned to the broker (a team lead also their team's). Working a lead (edit, notes, stage) needs this, whatever the switch says. */
function canWorkLead(broker, lead) {
  if (!sameAgency(broker, lead)) return false;
  if (isManager(broker)) return true;
  if (!lead.assigned_broker_id) return false;
  if (lead.assigned_broker_id === broker.id) return true;
  return isTeamLead(broker) && lead.assignee_team_lead_id === broker.id;
}

/** A team lead's queue: an unassigned, non-private lead of the agency, when brokers see all leads (the one rule behind Distribute and the Home chips). */
function canTakeQueuedLead(broker, lead, agencyOpen) {
  return Boolean(agencyOpen && isTeamLead(broker) && sameAgency(broker, lead) && !lead.assigned_broker_id && lead.is_private !== true);
}

/**
 * A team lead may reassign a lead they work (or an unassigned one in their queue, see agencyOpen) to a broker in their own team, or send it back to the managers (no one).
 * Managers may do anything. Returns true when the change is allowed.
 */
function canReassignLead(broker, lead, targetTeamLeadId, targetBrokerId, agencyOpen = false) {
  if (!sameAgency(broker, lead)) return false;
  if (isManager(broker)) return true;
  if (!isTeamLead(broker)) return false;
  // An unassigned (non-private) lead is in the team lead's queue when the agency lets brokers see all leads: they may take it
  // to themselves or a team member (the "Distribute" button and the Home chips offer exactly this).
  const queued = canTakeQueuedLead(broker, lead, agencyOpen);
  if (!queued && !canWorkLead(broker, lead)) return false;
  if (queued && targetBrokerId === null) return false;
  if (targetBrokerId === null) return true; // send back to the managers
  return targetBrokerId === broker.id || targetTeamLeadId === broker.id; // themselves, or a broker in their team
}

/** Whoever may see a lead may work it (stage, notes, follow-ups); reassigning needs canManageLeads. */
const canEditLead = (broker, lead) => canWorkLead(broker, lead);

function canCollaborateLead(broker, lead) {
  const ws = broker?.workspace;
  return Boolean(ws?.brokersWorkSharedLeads && ws.brokersSeeAllLeads && isBroker(broker) &&
    sameAgency(broker, lead) && lead.is_private !== true && lead.assigned_broker_id);
}

function canClaimLead(broker, lead) {
  const ws = broker?.workspace;
  // An owner or manager left alone (everyone else left) takes any open lead nobody holds, in either team style; a private one only the owner.
  if (ws && Number(ws.members) <= 1 && isManager(broker) && sameAgency(broker, lead) && !lead.assigned_broker_id && !Stages.isClosed(lead.stage) &&
    (lead.is_private !== true || isAgencyOwner(broker))) return true;
  return Boolean(ws?.teamWorkflowConfigured && ws.teamStyle === "shared" && ws.brokersSeeAllLeads &&
    (isBroker(broker) || isManager(broker)) && sameAgency(broker, lead) && lead.is_private !== true && !lead.assigned_broker_id &&
    !Stages.isClosed(lead.stage));
}

/**
 * The one rule for acting on a team member (link, invite, suspend, restore, delete, away, target, commission rate, switches):
 * the owner is touched by nobody but themselves, managers and legacy admins by the owner only, anyone else by a manager.
 * @param {Object} target - { id, role }
 */
function mayActOnMember(actor, target) {
  const role = String(target?.role || "").toLowerCase();
  if (role === "owner") return isAgencyOwner(actor) && actor.id === target.id;
  if (MANAGER_ROLES.includes(role)) return isAgencyOwner(actor);
  return isManager(actor);
}

/** The same rule read from the database: null when allowed, else { error: "not_found" | "rank" }. */
async function memberDenied(db, actor, brokerId) {
  const { rows } = await db.query("SELECT id, role FROM brokers WHERE id = $1 AND agency_id = $2", [brokerId, actor?.agency_id]);
  if (!rows[0]) return { error: "not_found" };
  // Their own settings (a manager's own target) stay theirs.
  return rows[0].id === actor.id || mayActOnMember(actor, rows[0]) ? null : { error: "rank" };
}

/** Assigning, reassigning, export and erase (Q9): managers only. */
const canManageLeads = (broker) => Boolean(broker?.agency_id) && isManager(broker);

/** Q10: a broker sees the deals they closed or have a share in; managers see all of the agency's deals. */
function canViewDeal(broker, deal) {
  if (!sameAgency(broker, deal) || isDataEntry(broker)) return false;
  if (isManager(broker) || deal.closing_broker_id === broker.id) return true;
  return (deal.shares || []).some((s) => s.broker_id === broker.id);
}

/** The closing broker enters the deal; a manager can correct it. */
function canEditDeal(broker, deal) {
  if (!sameAgency(broker, deal) || isDataEntry(broker)) return false;
  return isManager(broker) || deal.closing_broker_id === broker.id;
}

/** Cold calling: managers see all agency sheets; data_entry (when switched on) sees own uploaded sheets; others see sheets with assigned rows. */
function canViewColdCallSheet(broker, sheet, { hasAssignedRows = false, manageEnabled = false } = {}) {
  if (!sameAgency(broker, sheet)) return false;
  if (isManager(broker)) return true;
  if (isDataEntry(broker) && manageEnabled && sheet.created_by_broker_id === broker.id) return true;
  return Boolean(hasAssignedRows);
}

/** Only managers (or data_entry on sheets they uploaded when data_entry_cold_call_manage is on) can manage/assign a sheet. */
function canManageColdCallSheet(broker, sheet, manageEnabled = false) {
  if (!sameAgency(broker, sheet)) return false;
  if (isManager(broker)) return true;
  return Boolean(isDataEntry(broker) && manageEnabled && sheet.created_by_broker_id === broker.id);
}

/** Mirrors canWorkLead: managers work any agency row, team_lead works pod rows, broker/data_entry work only assigned-to-self. */
function canWorkColdCallRow(broker, row) {
  if (!sameAgency(broker, row)) return false;
  if (isManager(broker)) return true;
  if (!row.assigned_broker_id) return false;
  if (row.assigned_broker_id === broker.id) return true;
  return isTeamLead(broker) && row.assignee_team_lead_id === broker.id;
}

/** Reassigning a row: managers anywhere; data_entry on own uploaded sheets until converted; team_lead within pod. */
function canAssignColdCallRow(broker, row, sheet, manageEnabled = false) {
  if (!sameAgency(broker, row)) return false;
  if (["converted", "existing_lead", "need_unit", "unit_collected"].includes(row.status)) return false;
  if (isManager(broker)) return true;
  if (isDataEntry(broker)) {
    return Boolean(manageEnabled && sheet && sheet.created_by_broker_id === broker.id);
  }
  return Boolean(isTeamLead(broker) && canWorkColdCallRow(broker, row));
}

/** data_entry cannot read broker-written private call notes on rows assigned to someone else. */
function canViewColdCallNotes(broker, row, sheet = null) {
  if (!sameAgency(broker, row)) return false;
  if (!isDataEntry(broker)) return canWorkColdCallRow(broker, row);
  if (row.assigned_broker_id === broker.id) return true;
  if (sheet && sheet.created_by_broker_id === broker.id && !row.assigned_broker_id) return true;
  return false;
}

module.exports = {
  mayActOnMember,
  memberDenied,
  isBroker,
  MANAGER_ROLES,
  DATA_ENTRY_ROLE,
  isManager,
  isAgencyOwner,
  isDataEntry,
  isCrmOwner,
  isTeamLead,
  canView,
  canEdit,
  canEditSharedUnit,
  canDeleteUnit,
  canViewLead,
  canEditLead,
  canCollaborateLead,
  canClaimLead,
  canReassignLead,
  canTakeQueuedLead,
  canManageLeads,
  canViewDeal,
  canEditDeal,
  canViewColdCallSheet,
  canManageColdCallSheet,
  canWorkColdCallRow,
  canAssignColdCallRow,
  canViewColdCallNotes
};
