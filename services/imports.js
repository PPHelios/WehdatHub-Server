// services/imports.js — Excel diff import and group import (forwarded posts / chat export). Returns data.
// A plan is computed, stored in web_imports and shown; applying it re-checks every row under the same
// locks and rules as WhatsApp: createListing (insert-only) and applyListingPatch (optimistic lock).
"use strict";

// The code is in services/imports/; this file is what the rest of the app uses.
const { appliedRows, isReadyRow, failReason, failedLine, failedCode, waitForApply } = require("./imports/shared");
const { describeChanges, keepAppText } = require("./imports/text");
const { sameCompoundAs, escapeRegex, escapeLike, planExcel, fieldsOfCells, missingCells, editExcelRow, TYPE_WORD_CHOICES, WORD_FIELDS, FINISHING_KEYS, FURNISHING_KEYS, parseWordChoice, suggestWordField, TYPE_KEYS, typeWordPlaces, batchStats, batchExcel } = require("./imports/excel");
const { savePlan, loadImport } = require("./imports/store");
const { remainingRows, startApplyExcel, applyExcel, applyStatus } = require("./imports/apply");
const { undoPreview, canUndo, undoExcel } = require("./imports/undo");
const { findDuplicate, startGroupImport, setGroupListingType, waitForGroupImport, applyGroup, setPhotoChoice, movePhoto, setDiscarded, forgetChatDecisions, setNewPlace } = require("./imports/chat");

module.exports = {
  fieldsOfCells,
  keepAppText,
  sameCompoundAs,
  typeWordPlaces,
  TYPE_WORD_CHOICES,
  WORD_FIELDS,
  FINISHING_KEYS,
  FURNISHING_KEYS,
  parseWordChoice,
  suggestWordField,
  missingCells,
  setNewPlace,
  movePhoto,
  setPhotoChoice,
  setDiscarded,
  escapeRegex,
  escapeLike,
  describeChanges,
  forgetChatDecisions,
  planExcel,
  savePlan,
  loadImport,
  applyExcel,
  startApplyExcel,
  applyStatus,
  waitForApply,
  remainingRows,
  isReadyRow,
  appliedRows,
  failReason,
  failedLine,
  failedCode,
  editExcelRow,
  batchExcel,
  batchStats,
  canUndo,
  undoPreview,
  undoExcel,
  TYPE_KEYS,
  findDuplicate,
  startGroupImport,
  setGroupListingType,
  waitForGroupImport,
  applyGroup
};
