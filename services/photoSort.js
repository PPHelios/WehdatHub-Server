// services/photoSort.js — Who may use the AI sort of photos (the project gallery's "Sort with AI"). It works only when
// the platform owner's switch is on (app_settings, off until turned on) AND the agency owner's switch is on
// (services/aiSwitches.js "photo_sort", on until turned off). Read every time, so a change works at once.
"use strict";

const Billing = require("./billing");
const Switches = require("./aiSwitches");

const SETTING = "photo_ai_sort";

const platformOn = async (db) => (await Billing.getSetting(db, SETTING, {}))?.enabled === true;
const setPlatform = (db, enabled, by) => Billing.setSetting(db, SETTING, { enabled: Boolean(enabled), by, at: new Date().toISOString() });

/** May this agency's photos be sorted by AI now? */
const available = async (db, agencyId) => (await platformOn(db)) && (await Switches.isOn(db, agencyId, "photo_sort"));

module.exports = { platformOn, setPlatform, available };
