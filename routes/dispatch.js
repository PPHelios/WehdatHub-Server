// routes/dispatch.js — Inbound broker messages (Telegram, owner-only WhatsApp). The bot no longer does broker work:
// it answers "login" with a sign-in link and points everything else to the app. Backup of the old router:
// git tag backup/pre-bot-removal-2026-12-10.
"use strict";

const { reply } = require("../lib/dispatcher");
const { canonicalCommand } = require("../domain/commandWords");
const { WEB_LOGIN, sendLoginLink } = require("../lib/registry");
const Links = require("../lib/links");

/** The one reply for anything but "login": work happens in the app and on the website. */
function useAppText(lang) {
  return lang === "en"
    ? `📱 Work now happens in the WehdatHub app and on the website: ${Links.appUrl("/")}\nSend *login* here for a sign-in link.`
    : `📱 الشغل دلوقتي في تطبيق WehdatHub وعلى الموقع: ${Links.appUrl("/")}\nابعت *«دخول»* هنا ولينك الدخول يوصلك.`;
}

async function dispatchMessage(broker, message, ctx) {
  const text = message.type === "text" ? canonicalCommand(message.text?.body?.trim() || "") : "";
  if (text && WEB_LOGIN.test(text)) return await sendLoginLink(broker, ctx);
  await reply(broker, useAppText(ctx.lang));
  return "done";
}

module.exports = { dispatchMessage };
