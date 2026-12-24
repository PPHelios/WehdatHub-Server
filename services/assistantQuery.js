// services/assistantQuery.js — Orchestrates POST /api/v1/assistant/query: deterministic zero-credit CRM/Resale
// execution first, falling back to Gemini Primary/Q&A only when needed, strictly scoped by agency_id, role & workspace.
"use strict";

// The code is in services/assistantQuery/; this file is what the rest of the app uses.
const { withAvatars, query } = require("./assistantQuery/entry");

module.exports = { query, withAvatars };
