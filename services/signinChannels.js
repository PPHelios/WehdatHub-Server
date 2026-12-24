// services/signinChannels.js — Which sign-in and sign-up channels work right now. The app, the website, invites and bot texts
// all read this, so switching WhatsApp on or off (or reaching the month's cap) changes every button and text by itself.
"use strict";

const Phone = require("../domain/phone");
const TgLink = require("../lib/tgLink");
const RateLimit = require("../lib/rateLimit");
const WaUsage = require("./waUsage");
const { getConfig } = require("../config");

const waNumber = (config = getConfig()) => (config.whatsapp.enabled ? Phone.normalizePhone(process.env.WHATSAPP_BUSINESS_PHONE || "") : "");

/** { whatsapp, telegram, any }. With neither, the CRM owner is alerted (at most once an hour). */
async function channels(pool, { config = getConfig(), now = new Date() } = {}) {
  const whatsapp = Boolean(waNumber(config)) && (await WaUsage.authAvailable(pool, { now }));
  // Staging sends nothing, but the test account signs in by number with the fixed code (lib/staging.js).
  const telegram = require("../lib/staging").isStaging() || Boolean(TgLink.startLink(config.telegram.botUsername, "x"));
  const any = whatsapp || telegram;
  if (!any && (await RateLimit.hit(pool, "signin_channels_down", { limit: 1, windowSec: 3600 })).allowed) {
    require("../lib/errorReports").alertOwner("⚠️ Nobody can sign up or get a sign-in code: WhatsApp and Telegram are both off.").catch(() => {});
  }
  return { whatsapp, telegram, any };
}

module.exports = { channels, waNumber };
