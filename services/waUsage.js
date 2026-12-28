// services/waUsage.js — Monthly WhatsApp message cap (Meta's free tier) and the owner's sign-in/sign-up switch.
// Every message is reserved here before each send attempt and never given back, so our count is never below Meta's.
"use strict";

const Billing = require("./billing");

const AUTH_CAP = 900; // sign-in and sign-up codes stop here (unless allowOverCap is on)
const TOTAL_CAP = 950; // every WhatsApp message stops here (unless allowOverCap is on)
const FREE = 1000;
const WARN_AT = 800;
const TIME_ZONE = "Africa/Cairo"; // must match the Meta messaging account's time zone (runbook)
const SETTING = "whatsapp_auth";

const monthOf = (now = new Date()) => `${new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE }).format(now).slice(0, 7)}-01`;

/** The switch: off until the owner turns it on. */
const setting = (db) => Billing.getSetting(db, SETTING, {});
const switchOn = async (db) => (await setting(db))?.enabled === true;
const allowOverCap = async (db) => (await setting(db))?.allowOverCap === true;
async function setSwitch(db, enabled, by, { allowOverCap: over } = {}) {
  const prev = await setting(db);
  const nextOver = typeof over === "boolean" ? over : prev?.allowOverCap === true;
  await Billing.setSetting(db, SETTING, { enabled: Boolean(enabled), allowOverCap: nextOver, by, at: new Date().toISOString() });
}

/** Takes one message from this month's allowance in a single statement. False = do not send. */
async function reserve(db, { auth = false, kind = null, now = new Date() } = {}) {
  const isAuth = Boolean(auth || kind === "login_code" || kind === "signup_code" || kind === "welcome");
  const loginInc = kind === "login_code" ? 1 : 0;
  const signupInc = kind === "signup_code" ? 1 : 0;
  const welcomeInc = kind === "welcome" ? 1 : 0;
  const over = await allowOverCap(db);
  const whereClause = over ? "" : "WHERE wa_usage.total < $6";
  const params = over
    ? [monthOf(now), isAuth ? 1 : 0, loginInc, signupInc, welcomeInc]
    : [monthOf(now), isAuth ? 1 : 0, loginInc, signupInc, welcomeInc, isAuth ? AUTH_CAP : TOTAL_CAP];
  const { rows } = await db.query(
    `INSERT INTO wa_usage (month, total, auth, login_codes, signup_codes, welcome_msgs)
     VALUES ($1, 1, $2, $3, $4, $5)
     ON CONFLICT (month) DO UPDATE SET
       total = wa_usage.total + 1,
       auth = wa_usage.auth + $2,
       login_codes = wa_usage.login_codes + $3,
       signup_codes = wa_usage.signup_codes + $4,
       welcome_msgs = wa_usage.welcome_msgs + $5,
       updated_at = now()
     ${whereClause}
     RETURNING total`,
    params
  );
  return rows.length > 0;
}

async function usage(db, { now = new Date() } = {}) {
  const month = monthOf(now);
  const { rows } = await db.query("SELECT total, auth, login_codes, signup_codes, welcome_msgs FROM wa_usage WHERE month = $1", [month]);
  return {
    month,
    total: Number(rows[0]?.total || 0),
    auth: Number(rows[0]?.auth || 0),
    loginCodes: Number(rows[0]?.login_codes || 0),
    signupCodes: Number(rows[0]?.signup_codes || 0),
    welcomeMsgs: Number(rows[0]?.welcome_msgs || 0)
  };
}

/** May a WhatsApp sign-in or sign-up start now? */
const authAvailable = async (db, opts) => (await switchOn(db)) && ((await allowOverCap(db)) || (await usage(db, opts)).total < AUTH_CAP);

module.exports = { AUTH_CAP, TOTAL_CAP, FREE, WARN_AT, monthOf, reserve, usage, setting, switchOn, allowOverCap, setSwitch, authAvailable };
