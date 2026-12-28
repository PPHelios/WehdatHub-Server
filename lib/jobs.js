// lib/jobs.js — The scheduler's job list (lib/scheduler.js). Each Release 3 step adds its jobs here.
"use strict";

const Notifications = require("./notifications");
const Audit = require("../services/audit");
const StorageCheck = require("../services/storageCheck");
const MatchSweep = require("../services/matchSweep");
const FollowUpReminders = require("../services/followUpReminders");
const Privacy = require("../services/privacy");
const DailyDigest = require("../services/dailyDigest");
const UnitChecks = require("../services/unitChecks");
const BillingNotices = require("../services/billingNotices");
const PhotoHash = require("../services/photoHash");
const Catalogue = require("../services/catalogue");
const PriceSheets = require("../services/priceSheets");
const LeadRules = require("../services/leadRules");
const SheetSync = require("../services/sheetSync");
const Leases = require("../services/leases");
const LeadIntake = require("../services/leadIntake");
const WaIntake = require("../services/waIntake");

/**
 * Jobs for this instance: [{ name, everyMs, run({ pool, now, watermark, log }) }].
 * @param {Object} deps - { pool, config }
 */
function buildJobs(_deps = {}) {
  return [require("./uptime").uptimeJob(), WaIntake.sweepJob(), Audit.cleanupJob(), StorageCheck.checkJob(), Notifications.deliverJob(), MatchSweep.sweepJob(), FollowUpReminders.reminderJob(), require("../services/leadOffers").reminderJob(), DailyDigest.digestJob(), UnitChecks.unitCheckJob(), Privacy.privacyJob(), BillingNotices.reminderJob(), require("../services/storeBilling").reconcileJob(), PhotoHash.backfillJob(), Catalogue.linkCheckJob(), PriceSheets.pricesJob(), LeadRules.responseJob(), LeadRules.unassignedJob(), SheetSync.syncJob(), Leases.reminderJob(), LeadIntake.quietJob(), require("../services/onboarding").nudgeJob(), require("../services/searchAudit").auditJob(), require("../services/adminBoard").adminBoardJob(), require("../services/analyticsCollect").analyticsJob(), require("../services/systemAlerts").alertJob(), require("../services/support").overdueAlertJob(), require("../services/unitDelete").purgeJob(), require("../services/linkCleanup").cleanupJob(), require("../services/sessionCleanup").cleanupJob(), { name: "assistant_feedback_sweep", everyMs: 24 * 3600 * 1000, run: ({ pool }) => pool.query("DELETE FROM assistant_feedback WHERE created_at < NOW() - INTERVAL '90 days'").then(({ rowCount }) => ({ counts: { removed: rowCount || 0 } })) }, { name: "rate_limit_sweep", everyMs: 60 * 60 * 1000, run: ({ pool }) => require("./rateLimit").sweep(pool).then(({ rowCount }) => ({ counts: { swept: rowCount || 0 } })) }, { name: "helper_actions_sweep", everyMs: 60 * 1000, run: async ({ pool, now }) => { await require("../services/helperActions").expireAbandoned(pool, { now }); return { counts: {} }; } }, require("../services/failures").summaryJob(), require("../services/ownerMoney").monthsJob(), require("../services/ownerToday").summaryJob(), require("../services/sampleOffice").datesJob()];
}

module.exports = { buildJobs };
