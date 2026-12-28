// server.js — Webhook Ingress, Routing Dispatcher & Render Lifecycle Supervisor
// The message dispatcher is routes/dispatch.js, the turn pipeline routes/turns.js and Telegram updates
// routes/telegramIngress.js.
"use strict";

// `node server.js` reads .env. The tests require this file instead of running it, so they keep their own environment.
if (require.main === module) require("dotenv").config();

const express = require("express");
const Credits = require("./services/credits");
const crypto = require("crypto");

const { getConfig } = require("./config");
const Db = require("./lib/db");
const { runMigrations } = require("./lib/migrate");

const TgLink = require("./lib/tgLink");
const TapGuard = require("./lib/tapGuard");
const Flyer = require("./lib/flyer");
const ErrorReports = require("./lib/errorReports");
const { dispatchMessage } = require("./routes/dispatch");
const { createTurnPipeline } = require("./routes/turns");
const { createTelegramIngress } = require("./routes/telegramIngress");
const { createTelegramUpdates } = require("./routes/telegramUpdates");
const WaIntake = require("./services/waIntake");
const { mountWeb } = require("./web");
const { mountApi } = require("./api");
const { createScheduler } = require("./lib/scheduler");
const { buildJobs } = require("./lib/jobs");


/**
 * Builds the Express app and message pipeline around an injected pg-compatible pool.
 * Tests pass an in-process Postgres; production passes the lib/db.js pool (see bootstrap below).
 */
function createApp({ pool, config = getConfig(), jobs, tapGuard = TapGuard.createTapGuard() }) {
  const APP_SECRET = config.whatsapp.appSecret;
  const VERIFY_TOKEN = config.whatsapp.verifyToken;

  // Every WhatsApp message is counted against the monthly cap before it is sent (lib/whatsapp.js refuses without this).
  require("./lib/whatsapp").setReserve((auth, kind) => require("./services/waUsage").reserve(pool, { auth, kind }));

  // Drain Protocol State (Distributed Multi-Pod Invariant)
  const state = { inFlight: 0, isDraining: false };
  // tapGuard drops repeated button taps (double taps, re-taps while a slow review runs): lib/tapGuard.js.

  const app = express();
  app.disable("x-powered-by");
  // Search engines never list the staging copy.
  if (require("./lib/staging").isStaging()) app.use((_req, res, next) => { res.set("X-Robots-Tag", "noindex, nofollow"); next(); });
  // "Send to client" redirects to WhatsApp after a form post; the sample numbers may be real people, so staging stays here.
  if (require("./lib/staging").isStaging()) app.use((req, res, next) => {
    const redirect = res.redirect.bind(res);
    res.redirect = (...args) => (/^(https:\/\/(wa\.me|api\.whatsapp\.com)\/|whatsapp:|tel:)/i.test(String(args[args.length - 1])) ? res.status(200).type("text/plain").send("WhatsApp is off on staging / الواتساب مقفول في نسخة التجربة") : redirect(...args));
    next();
  });
  // Smaller pages and downloads over slow mobile connections (images and other already-compressed types are skipped by default).
  app.use(require("compression")());
  // Timing for every route (web, public pages, mobile API, webhook): slow pages and per-route counts.
  app.use(require("./lib/slowRequests").middleware(pool));

  // Plans, bundles and credits per action come from the database (owner page); keep the in-memory copy fresh.
  app.use((_req, _res, next) => {
    // Fire and forget (it never throws): a TTL refresh must not stall the request.
    Credits.ensureFresh(pool);
    next();
  });

  // Capture raw body for cryptographic HMAC verification
  app.use(
    express.json({
      limit: config.bodyLimit,
      // The Excel grid (every tab, read in the browser) is bigger than a webhook ever is: its own route reads it with its own limit.
      type: (req) => req.path !== "/app/import/excel/grid" && Boolean(req.is("application/json")),
      verify: (req, _res, buf) => {
        if (req.path === "/webhook" || req.path === "/webhook/leadgen" || req.path === "/webhooks/revenuecat") req.rawBody = buf;
      }
    })
  );

  const { runTurn, handleWebhookBody, handleInboundMessage, bootRecovery } = createTurnPipeline({ pool, config, tapGuard, state });
  const { handleTelegramUpdate } = createTelegramIngress({ pool, tapGuard, runTurn });
  const telegramUpdates = createTelegramUpdates(pool, handleTelegramUpdate, state);

  /**
   * SEC-01: Cryptographic Webhook HMAC-SHA256 Verification
   */
  function verifyWebhookSignature(req) {
    // Fail closed: without a secret nothing is accepted, unless explicitly allowed in local dev.
    if (!APP_SECRET) return config.whatsapp.allowUnsigned;
    const signature = req.headers["x-hub-signature-256"];
    if (!signature) return false;

    const expected =
      "sha256=" +
      crypto.createHmac("sha256", APP_SECRET).update(req.rawBody).digest("hex");
    try {
      return crypto.timingSafeEqual(
        Buffer.from(signature, "utf8"),
        Buffer.from(expected, "utf8")
      );
    } catch {
      return false;
    }
  }

  // Constant-time compare: unequal lengths are rejected up front (timingSafeEqual throws on them).
  function safeEqual(a, b) {
    const x = Buffer.from(a, "utf8");
    const y = Buffer.from(b, "utf8");
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  }

  /**
   * Meta Webhook Verification Endpoint (GET)
   */
  app.get("/webhook", (req, res) => {
    if (!config.whatsapp.enabled) return res.sendStatus(404);
    const mode = req.query["hub.mode"];
    const token = req.query["hub.verify_token"];
    const challenge = req.query["hub.challenge"];

    if (mode === "subscribe" && VERIFY_TOKEN && typeof token === "string" && safeEqual(token, VERIFY_TOKEN)) {
      return res.status(200).type("text/plain").send(String(challenge));
    }
    return res.sendStatus(403);
  });

  /**
   * Inbound Webhook Ingress (POST)
   */
  app.post("/webhook", async (req, res) => {
    // Graceful Drain: Stop accepting webhooks during pod shutdown (Render multi-pod rollout)
    if (state.isDraining) {
      return res.status(503).send("SERVICE_DRAINING");
    }

    // WhatsApp switched off (WHATSAPP_ENABLED=false): acknowledge so Meta doesn't retry, and do nothing.
    if (!config.whatsapp.enabled) return res.status(200).send("WHATSAPP_DISABLED");

    // 1. Authenticate Meta Signature (SEC-01)
    if (!verifyWebhookSignature(req)) {
      return res.status(401).send("Invalid signature");
    }

    // What brokers forward is saved before the answer: if it could not be, Meta sends it again (services/waIntake.js, off by default).
    try {
      await WaIntake.receive(pool, req.body);
    } catch (err) {
      await ErrorReports.capture(err, { pool, source: "webhook", metadata: { type: "wa_intake" } });
      return res.status(500).send("NOT_SAVED");
    }

    // Fast acknowledgment to prevent Meta HTTP timeout retries
    res.status(200).send("EVENT_RECEIVED");

    await handleWebhookBody(req.body);
  });

  /**
   * Facebook Lead Ads webhook (the same Meta app and secret as /webhook): GET is Meta's verify handshake; POST carries
   * { object: "page", entry: [{ changes: [{ field: "leadgen", value }] }] }. Each lead is fetched and saved by
   * services/leadIntake.js handleLeadgen (it never throws). 200 once the signature is good, except 503 on a temporary failure so Meta redelivers.
   */
  app.get("/webhook/leadgen", (req, res) => {
    const token = req.query["hub.verify_token"];
    if (req.query["hub.mode"] === "subscribe" && VERIFY_TOKEN && typeof token === "string" && safeEqual(token, VERIFY_TOKEN)) {
      return res.status(200).type("text/plain").send(String(req.query["hub.challenge"]));
    }
    return res.sendStatus(403);
  });

  app.post("/webhook/leadgen", async (req, res) => {
    if (state.isDraining) return res.status(503).send("SERVICE_DRAINING");
    if (!req.rawBody || !verifyWebhookSignature(req)) return res.status(401).send("Invalid signature");
    const { handleLeadgen } = require("./services/leadIntake");
    let retry = false;
    if (req.body?.object === "page") {
      for (const entry of Array.isArray(req.body.entry) ? req.body.entry : []) {
        for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
          if (change?.field !== "leadgen") continue;
          const out = await handleLeadgen(pool, change.value || {}).catch((err) => console.error("Leadgen failed:", err.code || err.message));
          if ([429, 500, 503].includes(out?.status)) retry = true;
        }
      }
    }
    // A temporary failure answers 503 so Meta sends the lead again; handleLeadgen dedupes on external_id.
    if (retry) return res.status(503).send("TEMPORARY");
    return res.status(200).send("EVENT_RECEIVED");
  });

  // "📤 Send on WhatsApp" from Telegram when the wa.me link is too long for a button: a redirect to the stored link.
  app.get("/go/wa/:token", async (req, res) => {
    const url = await TgLink.waLinkOf(pool, req.params.token);
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex" });
    return url ? res.redirect(302, url) : res.status(404).send("Not found");
  });

  /**
   * Telegram webhook (Release 3T): only Telegram knows the secret_token we gave setWebhook, so a request without the
   * matching header is refused (fail closed: without a configured secret nothing is accepted).
   */
  app.post("/telegram/webhook", async (req, res) => {
    if (state.isDraining) return res.status(503).send("SERVICE_DRAINING");
    const secret = config.telegram.webhookSecret;
    const sent = String(req.get("X-Telegram-Bot-Api-Secret-Token") || "");
    const ok = Boolean(secret) && safeEqual(sent, secret);
    if (!ok) return res.sendStatus(401);
    const update = await telegramUpdates.accept(req.body);
    res.status(200).send("OK");
    if (update) await telegramUpdates.process(update).catch(() => console.error("Telegram update deferred for recovery"));
  });

  /**
   * RevenueCat webhook (App Store / Google Play Solo Monthly subscriptions):
   * fail-closed dual-layer auth (Authorization + raw-body HMAC-SHA256) and durable idempotency ledger.
   */
  app.post("/webhooks/revenuecat", async (req, res) => {
    if (state.isDraining) return res.status(503).send("SERVICE_DRAINING");
    const StoreBilling = require("./services/storeBilling");
    const { logStdout } = require("./lib/db");
    const auth = StoreBilling.verifyWebhookAuth(req, config);
    if (!auth.ok) {
      if (auth.status === 503) {
        logStdout("warn", "store.webhook.disabled", {
          hasAuth: Boolean(config.revenueCat?.webhookAuth),
          hasHmac: Boolean(config.revenueCat?.webhookHmacSecret)
        });
        return res.status(503).json({ error: "webhook_disabled" });
      }
      logStdout("warn", "store.webhook.auth_failed", {
        reason: auth.reason,
        hasRawBody: Boolean(req.rawBody && req.rawBody.length)
      });
      return res.status(401).json({ error: "unauthorized" });
    }
    const event = req.body?.event;
    if (!event || typeof event.id !== "string" || !event.id.trim() || typeof event.type !== "string" || !event.type.trim()) {
      logStdout("warn", "store.webhook.invalid_payload", {
        hasId: Boolean(event && typeof event.id === "string" && event.id.trim()),
        hasType: Boolean(event && typeof event.type === "string" && event.type.trim())
      });
      return res.status(400).json({ error: "invalid_payload" });
    }
    try {
      const claim = await StoreBilling.claimWebhookEvent(pool, event);
      if (claim.state === "duplicate") {
        logStdout("info", "store.webhook.duplicate", {
          eventId: event.id,
          eventType: event.type,
          prevOutcome: claim.prevOutcome
        });
        return res.status(200).json({ ok: true, duplicate: true });
      }
      if (claim.state === "in_flight") {
        return res.status(503).json({ error: "in_flight" });
      }
      const out = await StoreBilling.handleWebhookEvent(pool, event, { config });
      return res.status(out.status).json(out.body);
    } catch (err) {
      await require("./lib/errorReports").capture(err, { pool, source: "webhook", metadata: { eventId: event.id, eventType: event.type } });
      return res.status(503).json({ error: "webhook_failed" });
    }
  });

  /**
   * Render Health Check Probe
   */
  app.get("/health", async (_req, res) => {
    if (state.isDraining) {
      return res.status(503).json({ status: "draining" });
    }

    try {
      await pool.query("SELECT 1");
      res
        .status(200)
        .json({ status: "healthy", timestamp: new Date().toISOString() });
    } catch (err) {
      console.warn("Health check failed:", err.message);
      res.status(503).json({ status: "degraded" });
    }
  });

  // Quick app fixes: the phones' update server. Before the website, whose public pages answer any other two-part address.
  require("./services/appFixes").mountAppFixes(app, { pool });

  // For the outside check: scheduled jobs that stopped finishing. Apart from /health, which restarts the server when it fails.
  app.get("/health/jobs", async (_req, res) => {
    try {
      const { rows } = await pool.query("SELECT max(last_finished_at) AS last FROM crm_jobs");
      const stale = !rows[0].last || Date.now() - new Date(rows[0].last).getTime() > 30 * 60 * 1000;
      return res.status(stale ? 503 : 200).json({ status: stale ? "stopped" : "running" });
    } catch {
      return res.status(503).json({ status: "unknown" });
    }
  });

  // Release 2: the broker web app (/app/) and the public pages, after /webhook and /health.
  mountWeb(app, { pool, config });
  // The mobile app's JSON API (/api/v1), same sessions and rules as the website.
  mountApi(app, { pool, config });

  // Anything else that throws (webhooks, public pages): recorded and alerted, then a plain 500.
  // eslint-disable-next-line no-unused-vars
  app.use(async (err, req, res, _next) => {
    const status = err.status >= 400 && err.status < 500 ? err.status : 500; // 4xx: a bad request (e.g. broken JSON), not our bug
    if (status === 500) await ErrorReports.capture(err, { pool, source: "http", path: `${req.method} ${req.path}` });
    if (!res.headersSent) res.status(status).send(status === 500 ? "Error" : "Bad request");
  });

  /**
   * Pre-warms Cairo fonts into process memory
   */
  async function preWarmAssets() {
    try {
      await Promise.all([
        Flyer.loadFont("Cairo-Bold.ttf"),
        Flyer.loadFont("Cairo-Regular.ttf")
      ]);
      console.log("🎨 Cairo typography assets pre-warmed successfully.");
    } catch (err) {
      console.warn("⚠️ Typography pre-warming warning:", err.message);
    }
  }

  // Background jobs (follow-ups, match sweeps, retention…): one tick a minute, each job on one instance.
  const scheduler = createScheduler({
    pool,
    jobs: jobs || [...buildJobs({ pool, config }), telegramUpdates.job],
    tickMs: config.scheduler.tickMs,
    enabled: config.scheduler.enabled,
    onError: (err, job) => ErrorReports.capture(err, { pool, source: "job", metadata: { job: job.name } })
  });

  return {
    app,
    state,
    scheduler,
    handleWebhookBody,
    handleTelegramUpdate,
    handleInboundMessage,
    dispatchMessage,
    bootRecovery,
    preWarmAssets
  };
}

/* ====================================================================== */
/* Production bootstrap (skipped when required by tests)                  */
/* ====================================================================== */
async function start() {
  // Fails fast in production when required configuration is missing.
  const config = getConfig();
  const pool = Db.getPool();
  // Unhandled rejections and crashes land in error_events and alert the owner (lib/errorReports.js).
  ErrorReports.installProcessHandlers(pool);

  await require("./lib/staging").assertOwnDatabase(pool); // before anything is written
  if (config.db.migrateOnBoot) {
    const applied = await runMigrations(pool, { log: (m) => console.log(`[MIGRATE] ${m}`) });
    if (applied.length) console.log(`[MIGRATE] ${applied.length} migration(s) applied`);
  }


  await Credits.refresh(pool).catch((err) => console.warn("Plans load failed, using the starting copy:", err.message));
  // Staging: an empty database gets the sample office (lib/staging.js). Live: does nothing.
  await require("./lib/staging").ensureSample(pool).catch((err) => console.warn("Staging sample data failed:", err.message));
  const { app, state, scheduler, bootRecovery, preWarmAssets } = createApp({ pool, config });

  // Start Server & Bind Port Immediately for Render Health Probes
  const server = app.listen(config.port, () => {
    console.log(
      `🚀 WehdatHub Engine live on port ${config.port} (Node.js ${process.version})`
    );
    preWarmAssets();
    bootRecovery();
    require("./lib/tgSetup").setup().catch(() => {});
    // The sample offices new people look around in, when this version carries newer ones.
    require("./services/sampleOffice").prepare(pool).catch((err) => console.warn("Sample offices not loaded:", err.message));
    // After the port binds, so health probes never wait on it.
    if (scheduler.start()) console.log(`⏱️ Scheduler on (${scheduler.jobs.length} jobs)`);
  });

  /**
   * Render Graceful Termination & Drain Protocol (25-second window)
   */
  let shuttingDown = false;
  async function gracefulShutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}. Initiating Render drain protocol...`);
    state.isDraining = true;
    // The scheduler stops first: no new job starts while the instance drains.
    const jobsStopped = scheduler.stop().catch(() => {});
    const intakeStopped = require("./services/waIntake").drain().catch(() => {});
    const importsStopped = require("./services/leadImports").drain().catch(() => {});
    // Resolves when the open HTTP requests have finished (keep-alive sockets are dropped so they cannot hold it).
    const httpClosed = new Promise((resolve) => {
      server.close(() => {
        console.log("HTTP server closed to new connections.");
        resolve();
      });
      server.closeIdleConnections?.();
    });
    // Live streams never finish on their own.
    require("./lib/liveEvents").closeAll();

    const drainTimeout = setTimeout(async () => {
      console.warn(
        `Drain window elapsed with ${state.inFlight} tasks remaining. Forcing pool shutdown...`
      );
      await pool.end().catch(() => {});
      process.exit(1);
    }, 25000);

    const checkDrain = setInterval(async () => {
      if (state.inFlight === 0) {
        clearInterval(checkDrain);
        // Running jobs and open requests finish before the pool closes; the 25 s timer above still cuts them off.
        await Promise.all([jobsStopped, httpClosed, intakeStopped, importsStopped]);
        console.log(
          "All in-flight turns completed. Closing PostgreSQL pool..."
        );
        await Flyer.stopFlyerWorker().catch(() => {});
        await require("./lib/schedulePdf").stopSchedulePdfWorker().catch(() => {});
        await require("./lib/opsDaily").flush(pool).catch(() => {});
        await pool.end().catch(() => {});
        clearTimeout(drainTimeout);
        console.log("Graceful shutdown complete.");
        process.exit(0);
      }
    }, 250);
  }

  process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
  process.on("SIGINT", () => gracefulShutdown("SIGINT"));
}

if (require.main === module) {
  start().catch((err) => {
    console.error("Startup failed:", err.message);
    process.exit(1);
  });
}

module.exports = { createApp };
