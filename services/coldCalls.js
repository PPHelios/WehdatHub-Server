// services/coldCalls.js — Cold Calling sheets, rows, cross-sheet duplicate highlighting,
// optimistic version locking (409), 1-tap outcomes, atomic Add-as-lead conversion, and non-PII observability.
"use strict";

// The code is in services/coldCalls/; this file is what the rest of the app uses.
const { callSlotSql, TERMINAL_STATUSES, importErrorCode } = require("./coldCalls/shared");
const { SHEET_KINDS, STATUSES, publishSheet, canManageImport, planSheet, createSheet, listSheets, getSheet, assignSheet, setSheetArchived, assignableBrokers, savePlan, loadPlan, updatePlan } = require("./coldCalls/sheets");
const { nextRow, getRow, assignRow, updateRowNotes } = require("./coldCalls/rows");
const { WORKABLE_STATUSES, updateRowStatus, blockNumber, unblockNumbers, listDoNotContact, undoLastMark } = require("./coldCalls/calling");
const { convertRowToLead, convertRowToOwner, unitPrefillForRow } = require("./coldCalls/convert");

module.exports = {
  SHEET_KINDS,
  STATUSES,
  WORKABLE_STATUSES,
  TERMINAL_STATUSES,
  canManageImport,
  assignableBrokers,
  planSheet,
  createSheet,
  savePlan,
  loadPlan,
  updatePlan,
  listSheets,
  getSheet,
  getRow,
  nextRow,
  assignSheet,
  setSheetArchived,
  assignRow,
  updateRowStatus,
  undoLastMark,
  blockNumber,
  unblockNumbers,
  listDoNotContact,
  callSlotSql,
  publishSheet,
  importErrorCode,
  updateRowNotes,
  convertRowToLead,
  convertRowToOwner,
  unitPrefillForRow
};
