// config.js — Single source of runtime configuration (env, URLs, AI prices and quotas)
"use strict";

const Phone = require("./domain/phone");

/**
 * Gemini list prices in USD per 1M tokens. Thinking tokens bill as output.
 * Verify against the Gemini pricing page before the pilot; override with AI_PRICES_JSON,
 * e.g. {"gemini-3.8-flash":{"inPerM":0.3,"outPerM":2.5}}.
 */
// USD per million tokens (Google's paid tier, checked 2026-10-25). `next` is an announced price change.
const FLASH_2027 = { from: "2027-01-01T00:00:00Z", inPerM: 1.5, outPerM: 7.5 };
const DEFAULT_AI_PRICES = {
  "gemini-3.8-flash": { inPerM: 0.75, outPerM: 3.75, next: FLASH_2027 },
  "gemini-3.6-flash": { inPerM: 0.75, outPerM: 3.75, next: FLASH_2027 },
  "gemini-3.5-flash-lite": { inPerM: 0.3, outPerM: 2.5 },
  // Input is almost all audio (25 tokens/s), so the audio rate applies; text input is not priced separately.
  "gemini-3.5-transcribe": { inPerM: 2.0, outPerM: 12.0 },
  default: { inPerM: 0.75, outPerM: 3.75, next: FLASH_2027 }
};

// Required in production; the process refuses to start without them.
const REQUIRED_IN_PRODUCTION = [
  "DATABASE_URL",
  "WHATSAPP_APP_SECRET",
  "WHATSAPP_VERIFY_TOKEN",
  "WHATSAPP_ACCESS_TOKEN",
  "WHATSAPP_PHONE_NUMBER_ID",
  "GEMINI_API_KEY",
  "PUBLIC_BASE_URL",
  "WEB_PUSH_PUBLIC_KEY",
  "WEB_PUSH_PRIVATE_KEY",
  "LEAD_HASH_KEY"
];

const num = (v, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) && v !== "" && v !== undefined ? n : fallback;
};

const int = (v, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) && v !== "" && v !== undefined ? Math.round(n) : fallback;
};

/** The Firebase service account for app pushes. `unreadable` is true when a value was set but is not usable (logged once by getConfig). */
function parseServiceAccount(raw) {
  const text = String(raw || "").trim();
  if (!text) return { account: null, unreadable: false };
  try {
    const j = JSON.parse(text);
    if (j && j.project_id && j.client_email && j.private_key) {
      // Some hosts store the key with its line breaks escaped as \n.
      return { account: { projectId: j.project_id, clientEmail: j.client_email, privateKey: String(j.private_key).replace(/\\n/g, "\n") }, unreadable: false };
    }
  } catch {
    // Reported as unreadable below.
  }
  return { account: null, unreadable: true };
}

function parsePrices(raw) {
  if (!raw) return { ...DEFAULT_AI_PRICES };
  try {
    return { ...DEFAULT_AI_PRICES, ...JSON.parse(raw) };
  } catch {
    throw new Error("AI_PRICES_JSON is not valid JSON");
  }
}

function parseRevenueCatPublicKeys(raw) {
  const text = String(raw || "").trim();
  if (!text) return null;
  try {
    const j = JSON.parse(text);
    if (!j || typeof j !== "object" || Array.isArray(j)) return null;
    const out = {};
    if (typeof j.ios === "string" && j.ios.trim()) out.ios = j.ios.trim();
    if (typeof j.android === "string" && j.android.trim()) out.android = j.android.trim();
    return Object.keys(out).length ? out : null;
  } catch {
    return null;
  }
}

function httpsUrl(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    return u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

/**
 * Builds the configuration from an environment map (process.env by default).
 * Throws in production when a required variable is missing.
 */
function loadConfig(env = process.env) {
  const isProd = env.NODE_ENV === "production";
  // The staging copy (lib/staging.js) sends nothing: no WhatsApp, Telegram or push, whatever variables were copied over.
  const staging = String(env.STAGING || "").trim().toLowerCase() === "true";
  // Until PUBLIC_BASE_URL is set, Render's own https://<service>.onrender.com address is used.
  const baseUrl = String(env.PUBLIC_BASE_URL || "").trim() || String(env.RENDER_EXTERNAL_URL || "").trim();

  // WhatsApp is on unless WHATSAPP_ENABLED says false/0/off/no; switched off, its variables aren't required.
  const whatsappEnabled = !staging && !/^(false|0|off|no)$/i.test(String(env.WHATSAPP_ENABLED || "").trim());

  if (isProd) {
    const required = REQUIRED_IN_PRODUCTION.filter((k) => (whatsappEnabled || !k.startsWith("WHATSAPP_")) && !(staging && /^(WEB_PUSH_|LEAD_HASH_KEY)/.test(k)));
    const missing = required.filter((k) => !String(k === "PUBLIC_BASE_URL" ? baseUrl : env[k] || "").trim());
    if (missing.length) {
      throw new Error(`Missing required environment variables: ${missing.join(", ")}`);
    }
  }

  const publicBaseUrl = String(baseUrl || `http://localhost:${env.PORT || 3000}`).replace(/\/+$/, "");
  // Staging links and the way back to live are built from this address.
  if (staging && !/^https:\/\/staging\./i.test(publicBaseUrl)) throw new Error("STAGING=true needs PUBLIC_BASE_URL=https://staging.<the site's host>");
  if (isProd && !/^https:\/\//.test(publicBaseUrl)) {
    throw new Error("PUBLIC_BASE_URL must be an https:// URL in production");
  }

  const supportTelegram = String(env.SUPPORT_TELEGRAM || "").trim().replace(/^@/, "");
  if (supportTelegram && !/^[A-Za-z0-9_]{5,32}$/.test(supportTelegram)) {
    throw new Error(`SUPPORT_TELEGRAM "${supportTelegram}" is not a Telegram username (5-32 letters, digits or _; no spaces or dots). Fix it or leave it empty.`);
  }

  const appPushAccount = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT);

  return {
    isProd,
    port: int(env.PORT, 3000),
    // Proxy hops in front of the app (req.ip = the client as the first trusted proxy saw it). 0 = none; prod default 1 (Traefik).
    trustProxyHops: Math.min(5, Math.max(0, int(env.TRUST_PROXY_HOPS, isProd ? 1 : 0))),
    publicBaseUrl,
    bodyLimit: env.BODY_LIMIT || "512kb",
    // Quick app fixes (services/appFixes.js): the token the app repo's workflow uploads a fix with. Unset or short = no uploads.
    appFixes: { token: String(env.APP_FIXES_TOKEN || "").trim().length >= 32 ? env.APP_FIXES_TOKEN.trim() : null },
    whatsapp: {
      enabled: whatsappEnabled,
      appSecret: env.WHATSAPP_APP_SECRET || "",
      verifyToken: env.WHATSAPP_VERIFY_TOKEN || "",
      // Unsigned webhooks are accepted only when explicitly allowed outside production.
      allowUnsigned: !isProd && env.WEBHOOK_ALLOW_UNSIGNED === "true",
      // The only number WhatsApp talks to (lib/waOwnerOnly.js): the CRM owner's. Egyptian national form is converted.
      // On by default: WhatsApp serves the owner's number only (login and help). WHATSAPP_OWNER_ONLY=false turns it off (tests only).
      // The forwarding number (services/waIntake.js): off (null) unless "on" (every broker) or a list of phones (a pilot).
      intake: (() => {
        const v = String(env.WHATSAPP_INTAKE || "").trim();
        if (/^on$/i.test(v)) return "all";
        const phones = v.split(",").map((p) => Phone.normalizePhone(p)).filter(Boolean);
        return phones.length ? phones : null;
      })(),
      ownerOnly: env.WHATSAPP_OWNER_ONLY !== "false",
      ownerNumber: (() => {
        const d = String(env.WHATSAPP_ALLOWED_NUMBER || "").replace(/\D/g, "");
        return d.startsWith("0") ? `20${d.slice(1)}` : d;
      })()
    },
    // Telegram bot (Release 3T): on when the token is set; the webhook refuses everything without the secret.
    telegram: {
      enabled: !staging && Boolean(String(env.TELEGRAM_BOT_TOKEN || "").trim()),
      webhookSecret: env.TELEGRAM_WEBHOOK_SECRET || "",
      botUsername: String(env.TELEGRAM_BOT_USERNAME || "").replace(/^@/, "").trim()
    },
    // Store links (sign-up page, invites): https only. Both or neither: the apps launch together, so one link alone = "coming soon".
    appInstall: (() => {
      const android = httpsUrl(env.APP_ANDROID_URL);
      const ios = httpsUrl(env.APP_IOS_URL);
      return android && ios ? { android, ios } : { android: null, ios: null };
    })(),
    db: {
      url: env.DATABASE_URL || "",
      poolMax: int(env.DB_POOL_MAX, 20),
      statementTimeoutMs: int(env.DB_STATEMENT_TIMEOUT_MS, 10000),
      ssl:
        env.DATABASE_SSL === "true" ||
        (isProd && env.DATABASE_SSL !== "false" && !String(env.DATABASE_URL || "").includes("localhost")),
      sslCa: String(env.DATABASE_SSL_CA || "").trim(),
      migrateOnBoot: env.MIGRATE_ON_BOOT !== "false"
    },
    flyer: {
      // Rendering runs in a worker thread so satori/sharp never block webhook handling.
      worker: env.FLYER_WORKER ? env.FLYER_WORKER !== "false" : env.NODE_ENV !== "test",
      maxQueue: int(env.FLYER_MAX_QUEUE, 12),
      timeoutMs: int(env.FLYER_TIMEOUT_MS, 45000)
    },
    // The full units export is built in a worker thread too (lib/excel.js).
    excel: {
      worker: env.EXCEL_WORKER ? env.EXCEL_WORKER !== "false" : env.NODE_ENV !== "test",
      timeoutMs: int(env.EXCEL_TIMEOUT_MS, 60000)
    },
    // Message credits (1 credit = 1 WhatsApp message the bot sends) and their ceilings.
    credits: {
      monthly: int(env.WA_CREDITS_MONTHLY, 4000),
      warnPct: 80,
      ceilingPct: int(env.WA_CREDITS_CEILING_PCT, 110),
      globalMonthly: int(env.WA_GLOBAL_MONTHLY_CEILING, 8000),
      loginMonthly: int(env.WA_LOGIN_MONTHLY_CEILING, 200),
      priceEgp: num(env.WA_PRICE_EGP, 0.21)
    },
    // Keyed hash of an erased client's phone (lead_erasures); outside production a fixed development key.
    // AES-256-GCM key (32 bytes, base64) for Facebook Page tokens at rest (lib/secretBox.js); outside production a test key is used.
    security: { tokenEncryptionKey: env.TOKEN_ENCRYPTION_KEY || "" },
    leads: {
      hashKey: env.LEAD_HASH_KEY || (staging ? "staging-sample-data-hash-key" : isProd ? "" : "dev-only-lead-hash-key")
    },
    // The public support address and WhatsApp-only number (legal pages); kept here so no route hardcodes them (tests/unit/slug-links.test.js).
    supportEmail: "support@wehdathub.com",
    supportPhone: "+201505596682",
    webPush: {
      publicKey: env.WEB_PUSH_PUBLIC_KEY || "",
      privateKey: env.WEB_PUSH_PRIVATE_KEY || "",
      subject: env.WEB_PUSH_SUBJECT || "mailto:support@wehdathub.com"
    },
    // Alerts to the mobile app (lib/channels/apppush.js): the Firebase service account JSON (FIREBASE_SERVICE_ACCOUNT). Empty = off.
    appPush: { serviceAccount: staging ? null : appPushAccount.account, unreadable: appPushAccount.unreadable },
    // Optional transactional email (lib/email.js): Resend API key + sender address. Empty = off.
    email: {
      resendApiKey: staging ? "" : String(env.RESEND_API_KEY || "").trim(),
      from: String(env.EMAIL_FROM || "").trim()
    },
    // Error alerts to the owner (lib/errorReports.js): a Telegram message through the bot, to the owner's chat.
    alerts: {
      telegramToken: staging ? "" : env.TELEGRAM_BOT_TOKEN || "",
      telegramChatId: String(env.ALERT_TELEGRAM_CHAT_ID || "").trim(),
      everyMin: Math.max(1, int(env.ALERT_EVERY_MIN, 60))
    },
    // "Talk to a person" (services/onboarding.js): the owner's Telegram username.
    support: {
      telegram: supportTelegram
    },
    scheduler: {
      // On by default outside tests; tests call tick({ now }) with a fixed clock instead.
      enabled: env.SCHEDULER_ENABLED ? env.SCHEDULER_ENABLED !== "false" : env.NODE_ENV !== "test",
      tickMs: Math.max(5000, int(env.SCHEDULER_TICK_MS, 60000))
    },
    // The product owner's broker ids (OWNER_BROKER_IDS, comma-separated): only they see /app/owner (services/dashboards.js).
    owner: {
      brokerIds: String(env.OWNER_BROKER_IDS || "").split(",").map((s) => s.trim().toLowerCase()).filter((s) => /^[0-9a-f-]{36}$/.test(s)),
      // The phone apps' crash report page (Firebase console), linked from the owner's Quality screen. Empty = no link.
      crashUrl: /^https:\/\/\S+$/.test(env.OWNER_CRASH_URL || "") ? env.OWNER_CRASH_URL : null
    },
    // The map (web/routes/map.js): the public address of the .pmtiles map file (Cloudflare R2). Empty = the Map page says it is not set up.
    map: {
      tilesUrl: /^https:\/\/[^\s"'<>]+\.pmtiles(\?[^\s"'<>]*)?$/i.test(String(env.MAP_TILES_URL || "").trim()) ? String(env.MAP_TILES_URL).trim() : ""
    },
    // How much the quick search reader must understand (place, type, budget: 0-3) before AI-first skips the AI. 4 = never skip.
    search: { aiFirstMinConfidence: int(env.SEARCH_AI_FIRST_MIN_CONFIDENCE, 3) },
    // App Store / Google Play Solo Monthly subscriptions synced via RevenueCat (optional at boot; fails closed with 503 when unset).
    revenueCat: {
      publicKeys: parseRevenueCatPublicKeys(env.REVENUECAT_PUBLIC_KEYS),
      secretKey: String(env.REVENUECAT_SECRET_KEY || "").trim() || null,
      webhookAuth: String(env.REVENUECAT_WEBHOOK_AUTH || "").trim() || null,
      webhookHmacSecret: String(env.REVENUECAT_WEBHOOK_HMAC_SECRET || "").trim() || null,
      entitlementId: String(env.REVENUECAT_ENTITLEMENT_ID || "solo_access").trim() || "solo_access",
      soloProductIds: String(env.REVENUECAT_SOLO_PRODUCT_IDS || "wehdathub_solo_monthly")
        .split(",").map((s) => s.trim()).filter(Boolean),
      apiBaseUrl: String(env.REVENUECAT_API_BASE_URL || "https://api.revenuecat.com").replace(/\/+$/, ""),
      syncTimeoutMs: Math.max(1000, int(env.REVENUECAT_SYNC_TIMEOUT_MS, 8000))
    },
    ai: {
      prices: parsePrices(env.AI_PRICES_JSON),
      // Gemini calls this server sends per minute, all features together; the rest wait their turn. Under the project's
      // per-model limits in AI Studio (Dec 2026: Flash-Lite 4,000, 3.6 and 3.8 Flash 1,000 a minute).
      perMinute: int(env.AI_REQUESTS_PER_MINUTE, 300),
      quotas: {
        agencyDaily: int(env.AI_QUOTA_AGENCY_DAILY, 300),
        brokerDaily: int(env.AI_QUOTA_BROKER_DAILY, 150)
      }
    }
  };
}

let cached = null;
/** Process-wide configuration, loaded once. */
function getConfig() {
  if (!cached) {
    cached = loadConfig();
    if (cached.appPush.unreadable) console.warn("FIREBASE_SERVICE_ACCOUNT is set but unreadable: app push is off");
    if (String(process.env.DEMO_LOGIN_ENABLED || "").toLowerCase() === "true" && cached.owner.brokerIds.length > 0) {
      console.warn("DEMO_LOGIN_ENABLED is true and OWNER_BROKER_IDS is non-empty: ensure the demo broker UUID is not listed in OWNER_BROKER_IDS");
    }
  }
  return cached;
}

/** Test hook: forget the cached configuration so the next getConfig() re-reads env. */
function resetConfig() {
  cached = null;
}

/** Estimated USD cost of one AI call from configured per-model prices. */
function estimateCostUsd(model, tokensIn = 0, tokensOut = 0, prices = getConfig().ai.prices, now = new Date()) {
  const base = prices[model] || prices.default;
  const p = base.next && now >= new Date(base.next.from) ? base.next : base;
  return Number((((tokensIn || 0) * p.inPerM + (tokensOut || 0) * p.outPerM) / 1e6).toFixed(6));
}

/** Absolute public URL for a path, built from PUBLIC_BASE_URL. */
function publicUrl(path = "/") {
  return getConfig().publicBaseUrl + (String(path).startsWith("/") ? path : `/${path}`);
}

module.exports = {
  DEFAULT_AI_PRICES,
  REQUIRED_IN_PRODUCTION,
  loadConfig,
  getConfig,
  resetConfig,
  estimateCostUsd,
  publicUrl
};
