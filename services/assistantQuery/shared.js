// services/assistantQuery/shared.js — part of services/assistantQuery.js (moved unchanged; use services/assistantQuery.js from outside).
"use strict";

const Authz = require("../../lib/authz");

const isManagerOrOwner = (b) => Authz.isManager(b);
const isTeamLead = (b) => Authz.isTeamLead(b);
const langOf = (b) => (b?.preferred_lang === "en" ? "en" : "ar");
const DAY_MS = 24 * 3600 * 1000;

/** Link params that keep an answer's dates on the screen it opens. */
const dates = (range) => ({ from: range.since.toISOString(), to: range.until.toISOString() });

module.exports = { isManagerOrOwner, isTeamLead, langOf, DAY_MS, dates };
