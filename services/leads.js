// services/leads.js — The CRM's leads: capture with the Q2 duplicate rules, assignment, stage, notes,
// contact, follow-ups, a 10-minute undo, role-scoped lists and lookups, and releasing a leaving broker's leads (P6).
// Every query is scoped by agency; who sees what comes from lib/authz.js (Q1). Lead names and phones never
// go to operation_logs or log lines (PDPL): only the outcome and the L- reference.
"use strict";

// The code is in services/leads/; this file is what the rest of the app uses.
const { MAX_PHONES, HOME_CALL_TABS } = require("./leads/shared");
const { phoneHash, wasErased, normalizePhones, loadLead } = require("./leads/base");
const { captureLead } = require("./leads/capture");
const { UNDO_MS, applyChange, applyUpdate, recordDeal, liveDealsForLead, restoreDealStage, undoMany, assignLead, claimLead, setStage, addNote, markContacted, setFollowUp, completeFollowUp, cancelFollowUp, postponeFollowUp, undo, noteRequest, noteOffer, logMatchSent, setLang } = require("./leads/changes");
const { teamLeadOf, flagForManager, handleFlag, openFlags, openRequestsOn, flagCount } = require("./leads/flags");
const { getLead, findByPhone, scopeWhere, HOME_SHOWING_AT, openShowingAt, visibleNames, findByName, windowFilter, queueByBroker, countTabs, listLeads, refExists, dueFollowUps, pipeline, distinctSources, brokersWithLoad, creatorsFor } = require("./leads/reads");
const { timeline, historyFor, historyPeople } = require("./leads/history");
const { releaseBrokerLeads, alertReleased, restoreBrokerLeads, nudgeLead, nudgeBroker, DISTRIBUTE_BATCH, distributeUnassigned, nudgeOverdueBrokers, activeBrokerById, firstActiveManager, addSystemNote } = require("./leads/team");

module.exports = {
  activeBrokerById,
  firstActiveManager,
  addSystemNote,
  findByName, visibleNames,
  scopeWhere,
  openShowingAt,
  HOME_CALL_TABS,
  DISTRIBUTE_BATCH,
  windowFilter,
  nudgeLead,
  nudgeBroker,
  distributeUnassigned,
  nudgeOverdueBrokers,
  restoreBrokerLeads,
  historyFor,
  historyPeople,
  MAX_PHONES,
  UNDO_MS,
  phoneHash,
  wasErased,
  normalizePhones,
  captureLead,
  assignLead,
  claimLead,
  setStage,
  addNote,
  teamLeadOf,
  flagForManager,
  handleFlag,
  openFlags,
  flagCount,
  openRequestsOn,
  markContacted,
  loadLead,
  applyChange,
  setFollowUp,
  completeFollowUp,
  cancelFollowUp,
  postponeFollowUp,
  applyUpdate,
  setLang,
  undoMany,
  recordDeal,
  liveDealsForLead,
  restoreDealStage,
  undo,
  noteRequest,
  noteOffer,
  logMatchSent,
  getLead,
  refExists,
  dueFollowUps,
  pipeline,
  findByPhone,
  listLeads,
  countTabs,
  queueByBroker,
  distinctSources,
  brokersWithLoad,
  creatorsFor,
  timeline,
  releaseBrokerLeads,
  alertReleased,
  HOME_SHOWING_AT
};
