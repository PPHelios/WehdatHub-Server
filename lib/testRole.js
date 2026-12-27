// lib/testRole.js — The test switch: one test number in the POC test agency can change its own role (owner, manager,
// broker or data entry) to see each view; the website switch changes the same row Telegram reads. It can also look at
// another agency (TEST_SWITCH_VIEW_AGENCY_ID, e.g. NCH) in read-only mode, for troubleshooting. The viewed agency is
// chosen per web session, never stored on the row, so Telegram and other users are unaffected. Off unless
// TEST_SWITCH_PHONE and TEST_SWITCH_AGENCY_ID are both set. The CRM admin number is never switchable, and neither is
// the demo broker, so the demo sign-in sees no switchers.
"use strict";

const Onboarding = require("./onboarding");
const Phone = require("../domain/phone");
const Staging = require("./staging");
const { getConfig } = require("../config");

const ROLES = ["owner", "manager", "team_lead", "broker", "data_entry"];
// The CRM owner's number, from the same setting WhatsApp uses; "" (matches nobody) when unset.
const adminPhone = (env = process.env) => Phone.normalizePhone(env.WHATSAPP_ALLOWED_NUMBER || "") || "";
// Requests that stay allowed while viewing another agency: switching back, the role switch (it changes the test number's own row) and signing out.
const VIEW_OPEN = /^\/(test-view|test-role|logout)(\/|$)/;
// The write-method requests allowed while viewing: Ask answers from the viewed agency and writes nothing (services/assistant.js);
// voice search only turns a spoken note into text, with no usage log or credit charged to the viewed agency (api/search.js).
const VIEW_POST_OPEN = /^\/(ask|search\/voice|assistant\/(?:query|evidence))$/;

const viewing = new Map(); // web session id -> true while that session views the other agency
const MAP_MAX = 1000;

function config(env = process.env) {
  // TEST_SWITCH_PHONE: one or more numbers, comma-separated (e.g. "01119998044,01119998045").
  const phones = String(env.TEST_SWITCH_PHONE || "")
    .split(",")
    .map((p) => Onboarding.normalizeEgyptMobile(p.trim()))
    .filter(Boolean);
  const agencyId = String(env.TEST_SWITCH_AGENCY_ID || "").trim() || (Staging.isStaging(env) ? Staging.AGENCY_ID : null);
  const viewAgencyId = String(env.TEST_SWITCH_VIEW_AGENCY_ID || "").trim() || null;
  return { phones, agencyId, viewAgencyId };
}

/** The agency the broker really belongs to (the test agency while it views another one). */
const homeAgencyOf = (broker) => broker?.view_of || broker?.agency_id;

/** True for the demo broker: the demo number inside the demo agency, while DEMO_LOGIN_ENABLED is "true". */
function isDemoBroker(env, broker) {
  if (String(env.DEMO_LOGIN_ENABLED || "").toLowerCase() !== "true") return false;
  if (!env.DEMO_LOGIN_PHONE || !broker) return false;
  const phone = Phone.normalizePhone(env.DEMO_LOGIN_PHONE);
  if (!phone || String(broker.phone_normalized || "") !== phone) return false;
  return String(broker.agency_id) === String(env.DEMO_LOGIN_AGENCY_ID || "").trim();
}

/** True only for the test number, inside the test agency, and never for the CRM admin number or the demo broker. */
function canSwitch(broker, env = process.env) {
  broker = broker?.test_real || broker; // while acting as someone else, the test number's own row decides
  const c = config(env);
  if (!broker || !c.phones.length || !c.agencyId) return false;
  const admin = adminPhone(env);
  if (admin && (c.phones.includes(admin) || broker.phone_normalized === admin)) return false;
  if (isDemoBroker(env, broker)) return false;
  return homeAgencyOf(broker) === c.agencyId && c.phones.includes(broker.phone_normalized);
}

/** True when the test number may view the other agency (set, and not its own agency). */
function canView(broker, env = process.env) {
  const c = config(env);
  return Boolean(c.viewAgencyId && canSwitch(broker, env) && c.viewAgencyId !== homeAgencyOf(broker));
}

/** The broker as seen while viewing: the other agency, with the owner shown as manager (no private items). */
function asViewer(broker, env = process.env) {
  return { ...broker, view_of: homeAgencyOf(broker), home_role: broker.home_role || broker.role, agency_id: config(env).viewAgencyId, role: broker.role === "owner" ? "manager" : broker.role };
}

// Acting as another person of the test agency (web session id or app token -> broker id). Never stored: a restart ends it.
const acting = new Map();
const setActing = (sid, id) => {
  if (!sid) return;
  if (id) {
    if (!acting.has(sid) && acting.size >= MAP_MAX) acting.delete(acting.keys().next().value);
    acting.set(sid, id);
  } else acting.delete(sid);
};
const ROLE_ALIASES = { manager: ["manager", "admin"], broker: ["broker", "agent"] };

/** The people of the test agency with the chosen role (the picker's list), and, when one is picked, the session becomes that person. */
async function applyActing(pool, session, sid, env = process.env) {
  const real = session?.broker;
  if (!canSwitch(real, env)) return;
  const home = homeAgencyOf(real);
  const role = real.home_role || real.role;
  // The platform owner's accounts are never opened, whatever number the settings hold.
  const owners = getConfig().owner.brokerIds;
  const { rows: people } = await pool.query(
    "SELECT id, name, role FROM brokers WHERE agency_id = $1 AND is_active AND role = ANY($2) AND phone_normalized IS DISTINCT FROM $3 AND NOT (id = ANY($4::uuid[])) ORDER BY name LIMIT 200",
    [home, ROLE_ALIASES[role] || [role], adminPhone(), owners]
  );
  real.test_people = people;
  const id = acting.get(sid);
  if (!id || id === real.id) return;
  const { rows } = await pool.query(
    "SELECT id, agency_id, name, phone_number, phone_normalized, contact_phone, role, preferred_lang, is_active, avatar_path FROM brokers WHERE id = $1 AND agency_id = $2 AND is_active AND phone_normalized IS DISTINCT FROM $3 AND NOT (id = ANY($4::uuid[]))",
    [id, home, adminPhone(), owners]
  );
  if (!rows[0]) return setActing(sid, null);
  session.broker = { ...rows[0], preferred_lang: real.preferred_lang, test_real: real };
}

const setViewing = (sid, on) => {
  if (!sid) return;
  if (on) {
    if (!viewing.has(sid) && viewing.size >= MAP_MAX) viewing.delete(viewing.keys().next().value);
    viewing.set(sid, true);
  } else viewing.delete(sid);
};
const isViewing = (sid) => Boolean(sid) && viewing.has(sid);

/** True for a request that changes nothing and may run while viewing: Ask only (other non-GET requests stay refused). */
const viewPostAllowed = (method, path) => String(method || "").toUpperCase() === "POST" && VIEW_POST_OPEN.test(path || "");

// The app's API while viewing (paths are relative to /api/v1): only the view and role switch and sign-out run unguarded.
const VIEW_API_OPEN = /^\/(test-view|test-role|auth\/logout)(\/|$)/;

module.exports = { ROLES, adminPhone, VIEW_OPEN, VIEW_API_OPEN, viewPostAllowed, setActing, isActing: (sid) => acting.has(sid), applyActing, canSwitch, canView, asViewer, setViewing, isViewing, config, homeAgencyOf, isDemoBroker };
