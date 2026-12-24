// lib/staging.js — The staging copy of the site (STAGING=true): its own database and photo storage, sample data only, no
// messages, sign-in for the test phones with a fixed code. On the live site everything here is off, except the link to
// staging when STAGING_URL is set.
"use strict";

const Phone = require("../domain/phone");

/** The one sample agency of a staging database (TEST_SWITCH_AGENCY_ID defaults to it there). */
const AGENCY_ID = "0a9a7c00-0000-4000-8000-000000000001";

const isStaging = (env = process.env) => String(env.STAGING || "").trim().toLowerCase() === "true";
const testPhones = (env = process.env) =>
  String(env.TEST_SWITCH_PHONE || "").split(",").map((p) => Phone.normalizePhone(p.trim())).filter((p) => p && Phone.isEgyptMobile(p));

/** The other site: from staging back to live (the host without "staging."), from live to STAGING_URL. Null = no link. */
function otherSiteUrl(env = process.env) {
  const https = (raw) => (/^https:\/\/[^\s"'<>]+$/i.test(raw) ? raw.replace(/\/+$/, "") : null);
  if (!isStaging(env)) return https(String(env.STAGING_URL || "").trim());
  return https(String(env.MAIN_URL || "").trim() || String(env.PUBLIC_BASE_URL || "").trim().replace("://staging.", "://"));
}

/** The fixed sign-in code: only on staging, only for a test phone. */
function codeAccepted(broker, code, env = process.env) {
  const want = String(env.STAGING_LOGIN_CODE || "").trim();
  if (!isStaging(env) || !/^\d{6}$/.test(want) || !broker) return false;
  if (!testPhones(env).includes(String(broker.phone_normalized || ""))) return false;
  return require("./webAuth").safeEqual(String(code || "").trim(), want);
}

/** Staging must have its own database: refuses a wrong address, and a database that already holds real agencies. */
async function assertOwnDatabase(pool, env = process.env) {
  if (!isStaging(env)) return;
  if (!/^https:\/\/staging\./i.test(String(env.PUBLIC_BASE_URL || ""))) throw new Error("STAGING=true needs PUBLIC_BASE_URL=https://staging.…");
  const there = (await pool.query("SELECT to_regclass('public.agencies') AS t")).rows[0].t;
  if (!there) return;
  const { rows } = await pool.query("SELECT count(*)::int AS n FROM agencies WHERE id <> $1", [AGENCY_ID]);
  if (rows[0].n) throw new Error("STAGING=true but DATABASE_URL holds other agencies: not a staging database");
}

/** Makes the sample agency and fills it when the database has none (first boot). */
async function ensureSample(pool, env = process.env) {
  if (!isStaging(env)) return false;
  await pool.query(
    "INSERT INTO agencies (id, name, slug, code_prefix, plan, pilot, approval) VALUES ($1, 'Aqar Prime', 'aqar-prime', 'AQP', 'office', true, 'approved') ON CONFLICT DO NOTHING",
    [AGENCY_ID]
  );
  // The date is written only when a load finished, so a half-done one is redone on the next start.
  if (await refreshedAt(pool)) return false;
  await refresh(pool, env);
  return true;
}

let running = null;
/** Clears the sample data and loads it again around today. Sign-ins of the test accounts stay. One run at a time. */
function refresh(pool, env = process.env, { now = new Date() } = {}) {
  if (!isStaging(env)) return Promise.reject(new Error("not_staging"));
  if (!running) running = load(pool, env, now).finally(() => { running = null; });
  return running;
}

async function load(pool, env, now) {
  const { withTransaction } = require("./db");
  const Notifications = require("./notifications");
  const { wipe } = require("../scripts/reset-aqar-prime");
  const phones = testPhones(env);
  if (!phones.length) throw new Error("TEST_SWITCH_PHONE is not set");
  const notify = Notifications.notifyBroker; // the loader switches notifications off for itself
  await pool.query("DELETE FROM app_settings WHERE key = 'staging_refreshed_at'");
  try {
    await withTransaction(pool, async (db) => {
      await db.query("SET LOCAL statement_timeout = 0");
      await wipe(db, AGENCY_ID, { keepPhones: phones, keepTables: ["web_sessions", "broker_sessions", "device_tokens", "broker_passkeys", "push_subscriptions"] });
    });
    await require("../scripts/seed-aqar-prime-large").seedLarge(pool, AGENCY_ID, { now, selfPhones: phones });
    await require("../scripts/seed-staging-extras").seedExtras(pool, AGENCY_ID, { now, selfPhones: phones });
    await pool.query(
      "INSERT INTO app_settings (key, value, updated_at) VALUES ('staging_refreshed_at', $1::jsonb, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()",
      [JSON.stringify(now.toISOString())]
    );
  } finally {
    Notifications.notifyBroker = notify;
  }
}

async function refreshedAt(pool) {
  const { rows } = await pool.query("SELECT value FROM app_settings WHERE key = 'staging_refreshed_at'");
  return rows[0]?.value || null;
}

module.exports = { AGENCY_ID, assertOwnDatabase, isStaging, testPhones, otherSiteUrl, codeAccepted, ensureSample, refresh, refreshedAt };
