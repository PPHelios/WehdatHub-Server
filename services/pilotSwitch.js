// services/pilotSwitch.js — A three-way switch the platform owner sets on their page: off, a pilot's phones, or everyone.
// One app_settings row each ({ mode, phones, by, at }), read every time, so a change works at once. Used by the forwarding
// number (services/waIntake.js) and quick app fixes (services/appFixes.js).
"use strict";

const Phone = require("../domain/phone");

const MODES = ["off", "list", "all"];
const MAX_PILOT = 200;

/** What the owner chose, or null before their first choice. → { mode, phones } */
async function read(db, key) {
  const { rows } = await db.query("SELECT value FROM app_settings WHERE key = $1", [key]);
  const v = rows[0]?.value;
  return MODES.includes(v?.mode) ? { mode: v.mode, phones: Array.isArray(v.phones) ? v.phones : [] } : null;
}

/** Saves the owner's choice. The phones stay saved while it is off. → { ok, mode, phones, unknown (not an active broker's) } | { error } */
async function save(db, key, { mode, phones = "" }, by) {
  if (!MODES.includes(mode)) return { error: "invalid" };
  const typed = String(phones).split(/[,،;\n\r]+/).map((p) => p.trim()).filter(Boolean);
  const list = [...new Set(typed.map((p) => Phone.normalizePhone(p)))];
  if (list.some((p) => !p) || list.length > MAX_PILOT) return { error: "phones" };
  if (mode === "list" && !list.length) return { error: "phones_missing" };
  await require("./billing").setSetting(db, key, { mode, phones: list, by, at: new Date().toISOString() });
  const { rows } = await db.query("SELECT phone_normalized FROM brokers WHERE phone_normalized = ANY($1::text[]) AND is_active", [list]);
  const known = new Set(rows.map((r) => r.phone_normalized));
  return { ok: true, mode, phones: list, unknown: list.filter((p) => !known.has(p)) };
}

/** Whether the switch is open for this phone. */
const covers = (state, phone) => state.mode === "all" || (state.mode === "list" && Boolean(phone) && state.phones.includes(phone));

module.exports = { MODES, read, save, covers };
