// lib/mySettings.js — The person's own settings, saved the same way from the website and the app:
// their language (the website switch, the ?lang= link, the app's button) and the 60-days line in match alerts.
"use strict";

/** "en" or "ar" for a value the person sent; null when it is neither. */
const pick = (v) => (v === "en" ? "en" : v === "ar" ? "ar" : null);

/** Saves the language on the person and on the signed-in broker object; returns it, or null when it is not ar/en. */
async function setLanguage(pool, broker, value) {
  const lang = pick(value);
  if (!lang) return null;
  await pool.query("UPDATE brokers SET preferred_lang = $3 WHERE id = $1 AND agency_id = $2", [broker.id, broker.agency_id, lang]);
  broker.preferred_lang = lang;
  return lang;
}

/** The "60 days without a call" line in match alerts, on or off. */
async function setQuietLine(pool, broker, on) {
  await pool.query("UPDATE brokers SET quiet_line = $3 WHERE id = $1 AND agency_id = $2", [broker.id, broker.agency_id, on === true]);
  return on === true;
}

module.exports = { pickLang: pick, setLanguage, setQuietLine };
