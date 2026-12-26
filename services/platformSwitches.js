// services/platformSwitches.js — The platform owner's service switches: a maintenance pause (signed-in users see a message;
// the owner keeps working) and the oldest app version still served. Read through a short cache: every request asks.
"use strict";

const Billing = require("./billing");

const KEY = "platform_switches";
const TTL = 10000;
const VERSION = /^\d+\.\d+\.\d+$/;
let cache = { at: 0, value: {} };

async function read(pool) {
  if (Date.now() - cache.at > TTL) cache = { at: Date.now(), value: (await Billing.getSetting(pool, KEY, {})) || {} };
  return cache.value;
}

/** { maintenance, message, minAppVersion }; the APP_MIN_VERSION setting of the server applies when the owner set none. */
async function state(pool) {
  const s = await read(pool);
  const env = process.env.APP_MIN_VERSION || "";
  return { maintenance: s.maintenance === true, message: s.message || "", minAppVersion: s.minAppVersion || (VERSION.test(env) ? env : "0.0.0") };
}

async function save(pool, input = {}) {
  const min = String(input.minAppVersion || "").trim();
  if (min && !VERSION.test(min)) return { error: "invalid", field: "minAppVersion" };
  await Billing.setSetting(pool, KEY, { maintenance: input.maintenance === true, message: String(input.message || "").trim().slice(0, 300), minAppVersion: min });
  cache = { at: 0, value: {} };
  return { ok: true };
}

const DEFAULT_MESSAGE = { ar: "الخدمة متوقفة شوية للصيانة. جرّب تاني بعد شوية.", en: "The service is paused for maintenance. Please try again soon." };

/** During a pause every signed-in user except the platform owner gets `send(req, res, message)`; signing in and out still works. */
const pause = (pool, isOwner, send) => async (req, res, next) => {
  const broker = req.session?.broker;
  if (!broker || isOwner(broker) || /^\/(login|logout|auth)\b/.test(req.path)) return next();
  try {
    const s = await state(pool);
    return s.maintenance ? send(req, res, s.message || DEFAULT_MESSAGE[broker.preferred_lang === "en" ? "en" : "ar"]) : next();
  } catch (err) {
    return next(err);
  }
};

module.exports = { state, save, pause };
