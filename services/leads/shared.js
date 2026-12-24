// services/leads/shared.js — part of services/leads.js (moved unchanged; use services/leads.js from outside).
"use strict";

const Stages = require("../../domain/leadStages");
const Card = require("../../domain/leadCard");

const MAX_PHONES = 3;
const NOTE_MAX = 1000;
const PAGE = 20;
const DAY_MS = 24 * 3600 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BROKER_COLS = "id, agency_id, name, role, is_active, preferred_lang, phone_number, phone_normalized, notify_prefs, away_until, team_lead_id";
const LEAD_COLS = "l.*, a.name AS assignee_name, a.role AS assignee_role, a.avatar_path AS assignee_avatar_path, a.team_lead_id AS assignee_team_lead_id, tl.name AS assignee_team_lead_name, c.name AS creator_name";
const FROM_LEADS = "FROM leads l LEFT JOIN brokers a ON a.id = l.assigned_broker_id AND a.agency_id = l.agency_id LEFT JOIN brokers tl ON tl.id = a.team_lead_id AND tl.agency_id = l.agency_id LEFT JOIN brokers c ON c.id = l.created_by_broker_id AND c.agency_id = l.agency_id"; // vis:exempt: every use adds Vis.leads("l") to its WHERE

/** A booked showing that still waits for the day (services/viewings.js OPEN). */
const OPEN_VIEWING = ["proposed", "confirmed", "reschedule"];

const en = (b) => b?.preferred_lang === "en";
const L = (b, ar, eng) => (en(b) ? eng : ar);
const leadUrl = (lead) => `/app/leads/${Card.refLabel(lead.ref)}`;

const cleanText = (v, max) => {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  return s ? s.slice(0, max) : null;
};

const HOME_CALL_TABS = {
  calls_today: { upcoming: true, dueToday: true, callsOnly: true },
  // A late call after a showing is counted once, under "After showing" (after_viewing), not here too.
  overdue_calls: { overdue: true, callsOnly: true, notAfterViewing: true },
  // Clients who opened the links sent to them 3+ times in 48 hours (lib/shareLinks.js) and were not contacted since.
  hot: { hot: true },
  viewings_today: { viewingTab: "today" },
  overdue_viewings: { viewingTab: "overdue" },
  calls_made_today: { callsMadeToday: true },
  // Leads that entered each stage today (a stage event), one tab per stage.
  ...Object.fromEntries(Stages.STAGES.map((stage) => [`entered_${stage}`, { enteredStage: stage }]))
};

module.exports = { MAX_PHONES, NOTE_MAX, PAGE, UUID, BROKER_COLS, LEAD_COLS, FROM_LEADS, OPEN_VIEWING, en, L, leadUrl, cleanText, HOME_CALL_TABS };
