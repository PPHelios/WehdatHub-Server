// services/imports/shared.js — part of services/imports.js (moved unchanged; use services/imports.js from outside).
"use strict";



const STATUS = { active: ["متاحة", "Available"], sold: ["مباعة", "Sold"], archived: ["مؤرشفة", "Archived"] };
const pick = (pair, lang) => (pair ? pair[lang === "en" ? 1 : 0] : null);

// A simple missing field reads "Price is missing" (not just "Price"); a rule with its own sentence keeps it.
const SIMPLE_MISSING = new Set(["price_value", "monthly_rent", "area_value", "bua", "bedrooms", "location", "listing_type", "property_type"]);

const reasonOf = (b, lang) => (SIMPLE_MISSING.has(b.field) ? (lang === "en" ? `${b.label_en} is missing` : `${b.label_ar} ناقص`) : lang === "en" ? b.label_en : b.label_ar);

/* ---------------------------------------------------------------------- */
/* Apply: a background job, a few rows at a time, written down as it goes   */
/* ---------------------------------------------------------------------- */

const applyJobs = new Map(); // import id → promise of the running Apply (tests and shutdown can wait for it)

const APPLY_STALE_MS = 120000; // an 'applying' plan with no heartbeat for this long lost its process
const rowSet = (v) => new Set((Array.isArray(v) ? v : []).map(Number));

/** Rows of a plan an Apply already wrote (the plan stays 'ready' while other rows remain). */
const appliedRows = (imp) => new Set([...rowSet(imp?.payload?.applied_rows), ...rowSet(imp?.result?.applied_rows)]);

/** The "Save all ready" rows: a new or changed unit no Apply wrote yet, not set aside as saved or unchanged in a chat. The page count, its confirm text and the apply filter all use this. */
const isReadyRow = (imp, item, done = appliedRows(imp)) => ["new", "changed"].includes(item.kind) && !done.has(item.row) && !["saved", "unchanged"].includes((imp?.payload?.remembered || {})[item.row]);

const FAIL_REASONS = {
  owner_required: ["تليفون المالك ناقص أو مش صحيح", "Owner phone is missing or not valid"],
  owner_name_required: ["اسم المالك ناقص", "Owner name is missing"],
  forbidden: ["مش من حقك تضيف أو تعدل وحدات", "You may not add or change units"],
  missing: ["الوحدة مش موجودة", "The unit no longer exists"],
  photos: ["الصور متحفظتش", "The photos were not saved"],
  error: ["حصلت مشكلة وقت الحفظ", "Something went wrong while saving"]
};

/** The words for a failed row's reason key (an unknown key is shown as it is). */
const failReason = (reason, lang = "ar") => pick(FAIL_REASONS[reason], lang) || String(reason || "");

/** A failed entry as a line: "NH-1: reason". Old results stored the code alone (a string). */
const failedLine = (f, lang = "ar") => (f && typeof f === "object" ? (f.reason ? `${f.code}: ${failReason(f.reason, lang)}` : String(f.code)) : String(f));

const failedCode = (f) => (f && typeof f === "object" ? f.code : f);

/** Waits for a running Apply of this plan (immediately when none). */
const waitForApply = (id) => applyJobs.get(id) || Promise.resolve();

module.exports = { STATUS, pick, reasonOf, applyJobs, APPLY_STALE_MS, rowSet, appliedRows, isReadyRow, failReason, failedLine, failedCode, waitForApply };
