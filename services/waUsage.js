// services/waUsage.js — Monthly WhatsApp message cap (Meta's free tier) and the owner's sign-in/sign-up switch.
// Every message is reserved here before each send attempt and never given back, so our count is never below Meta's.
"use strict";

const Billing = require("./billing");

const AUTH_CAP = 900; // sign-in and sign-up codes stop here
const TOTAL_CAP = 950; // every WhatsApp message stops here
const FREE = 1000;
const WARN_AT = 800;
const TIME_ZONE = "Africa/Cairo"; // must match the Meta messaging account's time zone (runbook)
const SETTING = "whatsapp_auth";

const monthOf = (now = new Date()) => `${new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE }).format(now).slice(0, 7)}-01`;

/** Takes one message from this month's allowance in a single statement. False = do not send. */
async function reserve(db, { auth = false, now = new Date() } = {}) {
  const { rows } = await db.query(
    `INSERT INTO wa_usage (month, total, auth) VALUES ($1, 1, $2)
     ON CONFLICT (month) DO UPDATE SET total = wa_usage.total + 1, auth = wa_usage.auth + $2, updated_at = now()
      WHERE wa_usage.total < $3 RETURNING total`,
    [monthOf(now), auth ? 1 : 0, auth ? AUTH_CAP : TOTAL_CAP]
  );
  return rows.length > 0;
}

async function usage(db, { now = new Date() } = {}) {
  const month = monthOf(now);
  const { rows } = await db.query("SELECT total, auth FROM wa_usage WHERE month = $1", [month]);
  return { month, total: Number(rows[0]?.total || 0), auth: Number(rows[0]?.auth || 0) };
}

/** The switch: off until the owner turns it on. */
const setting = (db) => Billing.getSetting(db, SETTING, {});
const switchOn = async (db) => (await setting(db))?.enabled === true;
const setSwitch = (db, enabled, by) => Billing.setSetting(db, SETTING, { enabled: Boolean(enabled), by, at: new Date().toISOString() });

/** May a WhatsApp sign-in or sign-up start now? */
const authAvailable = async (db, opts) => (await switchOn(db)) && (await usage(db, opts)).total < AUTH_CAP;

module.exports = { AUTH_CAP, TOTAL_CAP, FREE, WARN_AT, monthOf, reserve, usage, setting, switchOn, setSwitch, authAvailable };
