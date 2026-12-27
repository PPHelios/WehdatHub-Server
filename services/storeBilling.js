// services/storeBilling.js — App Store / Google Play Solo Monthly subscriptions synced via RevenueCat.
// Single source of truth stays in PostgreSQL: dual-authenticated idempotent webhook + immediate REST sync + hourly reconcile.
"use strict";

const crypto = require("crypto");
const { getConfig } = require("../config");
const { logStdout, withTransaction, logOperation } = require("../lib/db");
const ErrorReports = require("../lib/errorReports");
const Plans = require("../domain/plans");

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HMAC_REPLAY_SEC = 300;
const PLAY_RENEWAL_PENDING_MS = 6 * 60 * 60 * 1000;
const FALLBACK_GROSS_EGP = 299;
const DEFAULT_EG_VAT = 0.14;
const DEFAULT_COMMISSION = 0.15;

const forgetPlanState = (agencyId) => {
  require("../lib/planGuard").forget(agencyId);
  require("../lib/workspace").forget(agencyId);
};

const Billing = () => require("./billing");

/** Strips Google Play ':basePlan' suffix for product allowlist matching. */
function normalizeProductId(productId) {
  return String(productId || "").trim().split(":")[0];
}

/** Normalizes RevenueCat store identifiers into DB values. */
function normalizeStore(store) {
  const s = String(store || "").trim().toLowerCase();
  if (s === "app_store" || s === "mac_app_store") return "app_store";
  if (s === "play_store") return "play_store";
  return null;
}

/** Deterministic 17-char payments.reference keyed by (store, transactionId). */
function storeReference(store, transactionId) {
  const digest = crypto
    .createHash("sha256")
    .update(`${String(store || "").toLowerCase()}:${String(transactionId || "")}`)
    .digest("hex")
    .slice(0, 14)
    .toUpperCase();
  return `RC-${digest}`;
}

function safeEqual(a, b) {
  const ab = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

/** Parses RevenueCat X-RevenueCat-Webhook-Signature: t=<unix>,v1=<hex>. */
function parseHmacHeader(header) {
  const parts = {};
  for (const seg of String(header || "").split(",")) {
    const idx = seg.indexOf("=");
    if (idx <= 0) continue;
    const k = seg.slice(0, idx).trim();
    const v = seg.slice(idx + 1).trim();
    parts[k] = v;
  }
  const ts = Number(parts.t);
  return { t: parts.t || "", ts, v1: parts.v1 || "" };
}

/**
 * Fail-closed dual-layer webhook authentication.
 * Returns { ok: true } or { ok: false, status: 401|503, reason }.
 */
function verifyWebhookAuth(req, config = getConfig(), nowMs = Date.now()) {
  const rc = config?.revenueCat || {};
  const hasAuth = Boolean(rc.webhookAuth);
  const hasHmac = Boolean(rc.webhookHmacSecret);
  if (!hasAuth && !hasHmac) {
    return { ok: false, status: 503, reason: "disabled" };
  }
  if (hasAuth) {
    const sent = req.get ? String(req.get("authorization") || "") : String(req.headers?.authorization || "");
    if (!sent) return { ok: false, status: 401, reason: "missing_auth" };
    if (!safeEqual(sent, rc.webhookAuth)) return { ok: false, status: 401, reason: "bad_auth" };
  }
  if (hasHmac) {
    const sig = req.get
      ? String(req.get("x-revenuecat-webhook-signature") || "")
      : String(req.headers?.["x-revenuecat-webhook-signature"] || "");
    if (!sig) return { ok: false, status: 401, reason: "missing_sig" };
    const { t, ts, v1 } = parseHmacHeader(sig);
    if (!t || !Number.isFinite(ts) || !/^[0-9a-f]{64}$/i.test(v1)) {
      return { ok: false, status: 401, reason: "bad_sig" };
    }
    if (Math.abs(nowMs / 1000 - ts) > HMAC_REPLAY_SEC) {
      return { ok: false, status: 401, reason: "stale_sig" };
    }
    const raw = req.rawBody;
    if (!raw || (!Buffer.isBuffer(raw) && typeof raw !== "string")) {
      return { ok: false, status: 401, reason: "bad_sig" };
    }
    const rawStr = Buffer.isBuffer(raw) ? raw.toString("utf8") : raw;
    const expected = crypto
      .createHmac("sha256", rc.webhookHmacSecret)
      .update(`${t}.${rawStr}`, "utf8")
      .digest("hex");
    if (!safeEqual(v1.toLowerCase(), expected.toLowerCase())) {
      return { ok: false, status: 401, reason: "bad_sig" };
    }
  }
  return { ok: true };
}

/** Deduplicated valid UUIDs from app_user_id, original_app_user_id, and aliases. */
function extractCandidateAgencyIds(event) {
  const raw = [event?.app_user_id, event?.original_app_user_id, ...(Array.isArray(event?.aliases) ? event.aliases : [])];
  const seen = new Set();
  const out = [];
  for (const v of raw) {
    const s = String(v || "").trim().toLowerCase();
    if (!UUID_RE.test(s) || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

function validUuidList(arr) {
  if (!Array.isArray(arr)) return [];
  const seen = new Set();
  const out = [];
  for (const v of arr) {
    const s = String(v || "").trim().toLowerCase();
    if (!UUID_RE.test(s) || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

/** Computes whole-EGP gross and estimated net proceeds (sandbox always returns 0 / 0). */
function computeAmountsEgp(event, egpPerUsd = Plans.FX?.egpPerUsd || 50) {
  const isSandbox = String(event?.environment || "").toUpperCase() === "SANDBOX";
  const currency = event?.currency ? String(event.currency).toUpperCase() : null;
  const priceInCurrency = Number.isFinite(Number(event?.price_in_purchased_currency)) && event?.price_in_purchased_currency !== null
    ? Number(event.price_in_purchased_currency)
    : null;
  const priceUsd = Number.isFinite(Number(event?.price)) && event?.price !== null
    ? Number(event.price)
    : null;
  const hasTax = Number.isFinite(Number(event?.tax_percentage)) && event?.tax_percentage !== null;
  const hasComm = Number.isFinite(Number(event?.commission_percentage)) && event?.commission_percentage !== null;

  if (isSandbox) {
    return {
      amountEgp: 0,
      receivedEgp: 0,
      currency,
      priceInCurrency,
      priceUsd,
      taxPct: hasTax ? Number(event.tax_percentage) : 0,
      commissionPct: hasComm ? Number(event.commission_percentage) : 0,
      estimated: false
    };
  }

  let amountEgp;
  let estimated = false;
  if (currency === "EGP" && priceInCurrency !== null && priceInCurrency > 0) {
    amountEgp = Math.max(1, Math.round(priceInCurrency));
  } else if (priceUsd !== null && priceUsd > 0 && Number.isFinite(Number(egpPerUsd)) && Number(egpPerUsd) > 0) {
    amountEgp = Math.max(1, Math.round(priceUsd * Number(egpPerUsd)));
  } else {
    amountEgp = FALLBACK_GROSS_EGP;
    estimated = true;
  }

  const taxPct = hasTax ? Number(event.tax_percentage) : (currency === "EGP" || estimated ? DEFAULT_EG_VAT : 0);
  const commissionPct = hasComm ? Number(event.commission_percentage) : DEFAULT_COMMISSION;
  const netRaw = (amountEgp / (1 + Math.max(0, taxPct))) * (1 - Math.max(0, Math.min(0.99, commissionPct)));
  const receivedEgp = Math.max(1, Math.min(amountEgp, Math.round(netRaw)));

  return { amountEgp, receivedEgp, currency, priceInCurrency, priceUsd, taxPct, commissionPct, estimated };
}

/** Fetches subscriber state from RevenueCat REST API v1. */
async function fetchSubscriber(agencyId, config = getConfig(), { fetchImpl = globalThis.fetch } = {}) {
  const rc = config?.revenueCat || {};
  if (!rc.secretKey) return { ok: false, status: 503, error: "unconfigured" };
  if (!fetchImpl) return { ok: false, status: 503, error: "no_fetch" };
  const url = `${rc.apiBaseUrl || "https://api.revenuecat.com"}/v1/subscribers/${encodeURIComponent(String(agencyId))}`;
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${rc.secretKey}`,
        Accept: "application/json"
      },
      signal: AbortSignal.timeout(rc.syncTimeoutMs || 8000)
    });
    if (res.status === 404) return { ok: true, found: false, subscriber: null };
    if (!res.ok) return { ok: false, status: res.status, error: `http_${res.status}` };
    const json = await res.json();
    return { ok: true, found: true, subscriber: json?.subscriber || null };
  } catch (err) {
    const isTimeout = err?.name === "TimeoutError" || err?.name === "AbortError";
    return { ok: false, status: 503, error: isTimeout ? "timeout" : String(err?.code || err?.name || "fetch_failed") };
  }
}

/** Inserts an idempotent store payment row (ON CONFLICT reference DO NOTHING) and records plan terms without price. */
async function upsertStorePayment(client, {
  agencyId,
  store,
  productId,
  transactionId,
  originalTransactionId = null,
  sandbox = false,
  purchasedAt,
  expiresAt,
  amounts
}) {
  const txId = String(transactionId || originalTransactionId || "").trim();
  if (!txId || !store) return { inserted: false, reference: null, paymentId: null };
  const reference = storeReference(store, txId);
  const gift = Boolean(sandbox);
  const amountEgp = gift ? 0 : Math.max(1, Number(amounts?.amountEgp || FALLBACK_GROSS_EGP));
  const receivedEgp = gift ? 0 : Math.max(1, Math.min(amountEgp, Number(amounts?.receivedEgp || amountEgp)));
  const detail = {
    channel: "store",
    store,
    productId: productId || null,
    transactionId: txId,
    originalTransactionId: originalTransactionId || null,
    sandbox: gift,
    currency: amounts?.currency || null,
    priceInCurrency: amounts?.priceInCurrency ?? null,
    priceUsd: amounts?.priceUsd ?? null,
    taxPct: amounts?.taxPct ?? null,
    commissionPct: amounts?.commissionPct ?? null,
    estimated: Boolean(amounts?.estimated)
  };
  const { rows } = await client.query(
    `INSERT INTO payments (agency_id, kind, plan, months, amount_egp, received_egp, gift, reference, status, confirmed_at, period_start, period_end, detail)
     VALUES ($1, 'plan', 'solo', 1, $2, $3, $4, $5, 'confirmed', $6, $6, $7, $8::jsonb)
     ON CONFLICT (reference) DO NOTHING
     RETURNING id`,
    [
      agencyId,
      amountEgp,
      receivedEgp,
      gift,
      reference,
      new Date(purchasedAt).toISOString(),
      new Date(expiresAt).toISOString(),
      JSON.stringify(detail)
    ]
  );
  if (!rows[0]) return { inserted: false, reference, paymentId: null };
  await Billing().keepTerms(client, rows[0].id, "solo");
  return { inserted: true, reference, paymentId: rows[0].id };
}

/** Null-safe SQL expression clamping paid_until to clampParam while preserving any future web_paid_until. */
const preserveWebPaidSql = (clampParam) =>
  `CASE WHEN web_paid_until IS NOT NULL THEN GREATEST(LEAST(paid_until, ${clampParam}), web_paid_until) ELSE LEAST(paid_until, ${clampParam}) END`;

const shortHash = (v) => crypto.createHash("sha256").update(String(v || "")).digest("hex").slice(0, 12);
const msToDate = (ms) => {
  const n = Number(ms);
  return Number.isFinite(n) && n > 0 ? new Date(n) : null;
};
const isAllowedProduct = (productId, config) => {
  const norm = normalizeProductId(productId);
  if (!norm) return false;
  const allow = (config?.revenueCat?.soloProductIds || ["wehdathub_solo_monthly"]).map(normalizeProductId);
  return allow.includes(norm);
};

async function activeSeats(client, agencyId) {
  const { rows } = await client.query("SELECT count(*)::int AS n FROM brokers WHERE agency_id = $1 AND is_active", [agencyId]);
  return rows[0]?.n || 0;
}

async function lockAgencyRow(client, agencyId) {
  await client.query("SELECT 1 FROM agencies WHERE id = $1 FOR UPDATE", [agencyId]);
  return Billing().agencyRow(client, agencyId);
}

/** Atomically claims a webhook event id for processing. */
async function claimWebhookEvent(pool, event) {
  const eventId = String(event.id);
  const eventType = String(event.type || "").toUpperCase();
  const environment = String(event.environment || "PRODUCTION").toUpperCase();
  const store = normalizeStore(event.store);
  const tsMs = Number.isFinite(Number(event.event_timestamp_ms)) ? Math.round(Number(event.event_timestamp_ms)) : null;

  const ins = await pool.query(
    `INSERT INTO store_webhook_events (event_id, event_type, environment, store, app_user_id, product_id, transaction_id, original_transaction_id, event_timestamp_ms, outcome)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'processing')
     ON CONFLICT (event_id) DO NOTHING
     RETURNING event_id`,
    [
      eventId,
      eventType,
      environment,
      store,
      event.app_user_id ? String(event.app_user_id).slice(0, 120) : null,
      event.product_id ? String(event.product_id).slice(0, 120) : null,
      event.transaction_id ? String(event.transaction_id).slice(0, 120) : null,
      event.original_transaction_id ? String(event.original_transaction_id).slice(0, 120) : null,
      tsMs
    ]
  );
  if (ins.rowCount > 0) return { state: "claimed" };

  const { rows } = await pool.query("SELECT outcome, received_at FROM store_webhook_events WHERE event_id = $1", [eventId]);
  const prev = rows[0];
  if (!prev) return { state: "in_flight" };
  if (prev.outcome === "processed" || prev.outcome === "ignored") {
    return { state: "duplicate", prevOutcome: prev.outcome };
  }
  const reclaim = await pool.query(
    `UPDATE store_webhook_events
        SET outcome = 'processing', attempts = attempts + 1, received_at = NOW(), error_text = NULL
      WHERE event_id = $1 AND (outcome = 'failed' OR (outcome = 'processing' AND received_at < NOW() - INTERVAL '2 minutes'))
      RETURNING event_id`,
    [eventId]
  );
  if (reclaim.rowCount > 0) return { state: "claimed", reclaimed: true };
  return { state: "in_flight" };
}

async function finishWebhookEvent(pool, eventId, { outcome, agencyId = null, detail = null, errorText = null }) {
  await pool.query(
    `UPDATE store_webhook_events
        SET outcome = $2,
            agency_id = COALESCE($3, agency_id),
            detail = $4::jsonb,
            error_text = $5,
            processed_at = NOW()
      WHERE event_id = $1`,
    [eventId, outcome, agencyId, detail ? JSON.stringify(detail) : null, errorText ? String(errorText).slice(0, 500) : null]
  );
}

/** Extracts normalized state from a RevenueCat v1 subscriber payload. */
function parseSubscriberSnapshot(subscriber, config, now = new Date()) {
  const rc = config?.revenueCat || {};
  const entId = rc.entitlementId || "solo_access";
  const allow = (rc.soloProductIds || ["wehdathub_solo_monthly"]).map(normalizeProductId);
  const ent = subscriber?.entitlements?.[entId] || null;
  const subs = subscriber?.subscriptions || {};
  let subKey = null;
  let sub = null;
  if (ent?.product_identifier && subs[ent.product_identifier]) {
    subKey = ent.product_identifier;
    sub = subs[ent.product_identifier];
  } else {
    for (const [k, v] of Object.entries(subs)) {
      if (allow.includes(normalizeProductId(k))) {
        subKey = k;
        sub = v;
        break;
      }
    }
  }

  const productId = ent?.product_identifier || subKey || null;
  const store = normalizeStore(sub?.store);
  const purchaseDate = ent?.purchase_date || sub?.purchase_date ? new Date(ent?.purchase_date || sub?.purchase_date) : null;
  const expiresAt = ent?.expires_date || sub?.expires_date ? new Date(ent?.expires_date || sub?.expires_date) : null;
  const graceEnd = sub?.grace_period_expires_date ? new Date(sub.grace_period_expires_date) : null;
  const refundedAt = sub?.refunded_at ? new Date(sub.refunded_at) : null;
  const isRefundedAfterPurchase = Boolean(refundedAt && (!purchaseDate || refundedAt >= purchaseDate));
  const rawActive = Boolean(ent && !isRefundedAfterPurchase && (ent.expires_date === null || (expiresAt && expiresAt > now)));
  const effectiveExpires = graceEnd && graceEnd > (expiresAt || new Date(0)) ? graceEnd : expiresAt;
  const active = rawActive || Boolean(graceEnd && graceEnd > now && !isRefundedAfterPurchase);
  const sandbox = Boolean(sub?.is_sandbox);

  let status = null;
  if (ent || sub) {
    if (isRefundedAfterPurchase && !active) status = "refunded";
    else if (graceEnd && graceEnd > now && !isRefundedAfterPurchase) status = "grace";
    else if (sub?.billing_issues_detected_at && active) status = "billing_issue";
    else if (sub?.auto_resume_date) status = "paused";
    else if (sub?.unsubscribe_detected_at && active) status = "cancelled";
    else if (active) status = "active";
    else status = "expired";
  }

  const autoRenew = Boolean(active && !sub?.unsubscribe_detected_at && !sub?.auto_resume_date);
  return {
    hasData: Boolean(ent || sub),
    productId,
    store,
    purchaseDate,
    expiresAt: effectiveExpires,
    graceEnd,
    active,
    sandbox,
    status,
    autoRenew,
    transactionId: sub?.store_transaction_id || null,
    originalTransactionId: sub?.original_store_transaction_id || sub?.store_transaction_id || null,
    billingIssueAt: sub?.billing_issues_detected_at ? new Date(sub.billing_issues_detected_at) : null,
    managementUrl: subscriber?.management_url || null
  };
}

/** Checks if a subscriber snapshot has an active entitlement for the configured Solo product. */
async function verifyGroundTruth(agencyId, config, fetchImpl, now = new Date()) {
  if (!config?.revenueCat?.secretKey) return { checked: false, ok: true, snap: null };
  const r = await fetchSubscriber(agencyId, config, { fetchImpl });
  if (!r.ok) return { checked: true, ok: false, error: r.error, status: r.status, snap: null };
  if (!r.found || !r.subscriber) return { checked: true, ok: true, snap: { hasData: false, active: false, status: null } };
  return { checked: true, ok: true, snap: parseSubscriberSnapshot(r.subscriber, config, now) };
}

/** Applies an active store snapshot onto a locked agency row (does not downgrade non-Solo/pilot). */
async function applyActiveSnapshot(client, agency, snap, now, pool) {
  const agencyId = agency.id;
  if (await Billing().isClosed(client, agencyId)) {
    return { outcome: "ignored", reason: "closed_agency" };
  }
  const seats = await activeSeats(client, agencyId);
  const elig = Billing().storeEligible(agency, seats, now);
  if (!elig.eligible && elig.reason !== "web_paid_active") {
    return { outcome: "ignored", reason: "non_solo_conflict", detail: elig.reason };
  }
  const exp = snap.expiresAt || new Date(now.getTime() + 30 * 86400000);
  if (elig.reason === "web_paid_active") {
    ErrorReports.alertOwner(
      `⚠️ Store subscription active alongside web-paid Solo\nAgency: ${agency.name} (${agencyId.slice(0, 8)})\nStore: ${snap.store || "unknown"}`,
      { category: "payments", pool }
    ).catch(() => {});
  }
  const { rows: [updated] } = await client.query(
    `UPDATE agencies
        SET plan = 'solo',
            paid_until = GREATEST(COALESCE(web_paid_until, '-infinity'::timestamptz), COALESCE(paid_until, '-infinity'::timestamptz), $2::timestamptz),
            store_provider = COALESCE($3, store_provider),
            store_product_id = COALESCE($4, store_product_id),
            store_original_tx_id = COALESCE($5, store_original_tx_id),
            store_status = $6,
            store_auto_renew = $7,
            store_expires_at = GREATEST(COALESCE(store_expires_at, '-infinity'::timestamptz), $2::timestamptz),
            store_billing_issue_at = $8,
            store_management_url = COALESCE($9, store_management_url),
            store_sandbox = $10,
            store_synced_at = $11,
            grace_extra_until = NULL,
            updated_at = NOW()
      WHERE id = $1
      RETURNING id, paid_until, store_status`,
    [
      agencyId,
      exp.toISOString(),
      snap.store,
      snap.productId,
      snap.originalTransactionId,
      snap.status || "active",
      Boolean(snap.autoRenew),
      snap.billingIssueAt ? snap.billingIssueAt.toISOString() : null,
      snap.managementUrl,
      Boolean(snap.sandbox),
      now.toISOString()
    ]
  );
  if (snap.transactionId && snap.store) {
    const amounts = computeAmountsEgp({
      environment: snap.sandbox ? "SANDBOX" : "PRODUCTION",
      currency: null,
      price_in_purchased_currency: null,
      price: null
    });
    await upsertStorePayment(client, {
      agencyId,
      store: snap.store,
      productId: snap.productId,
      transactionId: snap.transactionId,
      originalTransactionId: snap.originalTransactionId,
      sandbox: snap.sandbox,
      purchasedAt: snap.purchaseDate || now,
      expiresAt: exp,
      amounts
    });
  }
  return { outcome: "processed", updated };
}

async function resolveAgencyId(pool, event) {
  const candidates = extractCandidateAgencyIds(event);
  if (candidates.length) {
    const { rows } = await pool.query("SELECT id FROM agencies WHERE id = ANY($1::uuid[]) LIMIT 1", [candidates]);
    if (rows[0]) return rows[0].id;
  }
  if (event?.original_transaction_id) {
    const { rows } = await pool.query(
      "SELECT id FROM agencies WHERE store_original_tx_id = $1 LIMIT 1",
      [String(event.original_transaction_id)]
    );
    if (rows[0]) return rows[0].id;
  }
  return null;
}

async function notifyBillingIssue(pool, agencyId, store, now) {
  try {
    const { rows } = await pool.query(
      "SELECT id, agency_id, name, role, is_active, preferred_lang, phone_number, notify_prefs, telegram_chat_id FROM brokers WHERE agency_id = $1 AND is_active AND lower(role) = 'owner'",
      [agencyId]
    );
    const Notifications = require("../lib/notifications");
    const storeLabel = store === "play_store" ? "Google Play" : "App Store";
    for (const owner of rows) {
      const en = owner.preferred_lang === "en";
      await Notifications.notifyBroker(pool, owner, {
        kind: "system_alert",
        dedupeKey: `store_billing_issue:${agencyId}:${now.toISOString().slice(0, 10)}`,
        title: en ? `⚠️ Action needed on your ${storeLabel} subscription` : `⚠️ مشكلة في تجديد اشتراك ${storeLabel}`,
        body: en
          ? `We couldn't renew your subscription. Update your payment method in ${storeLabel} to avoid interruption.`
          : `معرفناش نجدد اشتراكك. حدّث طريقة الدفع في ${storeLabel} عشان الخدمة متقفش.`,
        now
      });
    }
  } catch (err) {
    logStdout("warn", "store.sub.billing_issue_notify_failed", { agencyId, error: String(err?.message || err) });
  }
}

/**
 * Processes a claimed RevenueCat webhook event.
 * Returns { status: 200|503, body, outcome }.
 */
async function handleWebhookEvent(pool, event, { config = getConfig(), fetchImpl = globalThis.fetch, now = new Date() } = {}) {
  const started = Date.now();
  const eventId = String(event.id);
  const eventType = String(event.type || "").toUpperCase();
  const environment = String(event.environment || "PRODUCTION").toUpperCase();
  const isSandbox = environment === "SANDBOX";
  const store = normalizeStore(event.store);

  const done = async (outcome, { agencyId = null, detail = null, status = 200, body = { ok: true }, errorText = null } = {}) => {
    await finishWebhookEvent(pool, eventId, { outcome, agencyId, detail, errorText });
    logStdout(outcome === "failed" ? "error" : "info", outcome === "failed" ? "store.webhook.failed" : "store.webhook.processed", {
      eventId,
      eventType,
      store,
      env: environment,
      agencyId,
      outcome,
      duration_ms: Date.now() - started,
      ...(detail?.reason ? { reason: detail.reason } : {})
    });
    return { status, body, outcome };
  };

  try {
    if (eventType === "TEST") {
      logStdout("info", "store.webhook.test", { eventId });
      return await done("ignored", { detail: { reason: "test_event" } });
    }

    if (eventType === "TRANSFER") {
      const fromIds = validUuidList(event.transferred_from);
      const toIds = validUuidList(event.transferred_to);
      const allIds = [...new Set([...fromIds, ...toIds])].sort();
      if (!allIds.length) {
        return await done("ignored", { detail: { reason: "transfer_no_uuids" } });
      }
      // Pre-fetch ground truth for destination agencies outside DB transaction.
      const toSnaps = new Map();
      if (config?.revenueCat?.secretKey) {
        for (const tid of toIds) {
          const check = await verifyGroundTruth(tid, config, fetchImpl, now);
          if (!check.ok) {
            return await done("failed", {
              status: 503,
              body: { error: "upstream_failed" },
              errorText: check.error,
              detail: { reason: "transfer_verify_failed" }
            });
          }
          toSnaps.set(tid, check.snap);
        }
      }
      const touched = [];
      let alertedFrom = false;
      await withTransaction(pool, async (client) => {
        const { rows: existing } = await client.query(
          "SELECT id FROM agencies WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE",
          [allIds]
        );
        const existingSet = new Set(existing.map((r) => r.id));
        for (const fid of fromIds) {
          if (!existingSet.has(fid)) continue;
          const ag = await Billing().agencyRow(client, fid);
          if (!ag) continue;
          if (ag.store_provider && (!ag.web_paid_until || new Date(ag.web_paid_until) <= now)) {
            alertedFrom = true;
          }
          await client.query(
            `UPDATE agencies
                SET paid_until = ${preserveWebPaidSql("$2::timestamptz")},
                    store_provider = NULL,
                    store_product_id = NULL,
                    store_original_tx_id = NULL,
                    store_status = NULL,
                    store_auto_renew = false,
                    store_expires_at = NULL,
                    store_billing_issue_at = NULL,
                    store_management_url = NULL,
                    store_sandbox = false,
                    store_synced_at = $2::timestamptz,
                    updated_at = NOW()
              WHERE id = $1`,
            [fid, now.toISOString()]
          );
          touched.push(fid);
        }
        for (const tid of toIds) {
          if (!existingSet.has(tid)) continue;
          const ag = await Billing().agencyRow(client, tid);
          if (!ag) continue;
          const snap = toSnaps.get(tid);
          if (snap && snap.active) {
            // Never insert a duplicate payment row during TRANSFER.
            await applyActiveSnapshot(client, ag, { ...snap, transactionId: null }, now, pool);
          } else if (!config?.revenueCat?.secretKey) {
            // Without REST key, do not invent expiry dates.
            logStdout("warn", "store.sub.transfer_no_secret", { agencyId: tid });
          }
          touched.push(tid);
        }
      });
      for (const id of touched) forgetPlanState(id);
      logStdout("warn", "store.sub.transferred", { fromAgencyIds: fromIds, toAgencyIds: toIds, store, sandbox: isSandbox });
      ErrorReports.alertOwner(
        `↔️ Store subscription transferred\nFrom: ${fromIds.map((x) => x.slice(0, 8)).join(", ") || "none"}\nTo: ${toIds.map((x) => x.slice(0, 8)).join(", ") || "none"}${alertedFrom ? "\nPrevious account has no active web-paid time." : ""}`,
        { category: "payments", pool }
      ).catch(() => {});
      return await done("processed", { agencyId: toIds[0] || fromIds[0] || null, detail: { transferredFrom: fromIds, transferredTo: toIds } });
    }

    const KNOWN = new Set([
      "INITIAL_PURCHASE",
      "RENEWAL",
      "SUBSCRIPTION_EXTENDED",
      "UNCANCELLATION",
      "BILLING_ISSUE",
      "CANCELLATION",
      "REFUND_REVERSED",
      "SUBSCRIPTION_PAUSED",
      "EXPIRATION",
      "TEMPORARY_ENTITLEMENT_GRANT"
    ]);
    if (!KNOWN.has(eventType)) {
      logStdout("info", "store.webhook.unhandled_type", { eventId, eventType });
      return await done("ignored", { detail: { reason: "unhandled_type", type: eventType } });
    }

    const agencyId = await resolveAgencyId(pool, event);
    if (!agencyId) {
      logStdout("warn", "store.webhook.unknown_agency", {
        eventId,
        eventType,
        store,
        env: environment,
        appUserIdHash: shortHash(event.app_user_id)
      });
      if (!isSandbox && (eventType === "INITIAL_PURCHASE" || eventType === "RENEWAL")) {
        ErrorReports.alertOwner(
          `⚠️ Unknown agency on PRODUCTION ${eventType}\nStore: ${store || "unknown"}\nProduct: ${event.product_id || "unknown"}`,
          { category: "payments", pool }
        ).catch(() => {});
      }
      return await done("ignored", { detail: { reason: "agency_not_found" } });
    }

    // Validate product allowlist on purchase/renewal/extend/refund events.
    if (["INITIAL_PURCHASE", "RENEWAL", "SUBSCRIPTION_EXTENDED"].includes(eventType) && !isAllowedProduct(event.product_id, config)) {
      logStdout("warn", "store.webhook.unknown_product", { eventId, eventType, store, productId: event.product_id || null });
      ErrorReports.alertOwner(
        `⚠️ Unknown store product in webhook\nAgency: ${agencyId.slice(0, 8)}\nEvent: ${eventType}\nProduct: ${event.product_id || "none"}`,
        { category: "payments", pool }
      ).catch(() => {});
      return await done("ignored", { agencyId, detail: { reason: "unknown_product", productId: event.product_id || null } });
    }

    const isRefund = eventType === "CANCELLATION" && String(event.cancel_reason || "").toUpperCase() === "CUSTOMER_SUPPORT";

    // Stale out-of-order EXPIRATION check BEFORE calling RevenueCat REST API.
    if (eventType === "EXPIRATION") {
      const expAt = msToDate(event.expiration_at_ms);
      const curRow = await Billing().agencyRow(pool, agencyId);
      const curExp = curRow?.store_expires_at ? new Date(curRow.store_expires_at) : null;
      if (expAt && curExp && expAt < curExp && curExp > now) {
        return await done("ignored", { agencyId, detail: { reason: "stale_expiration" } });
      }
    }

    // Ground-truth check before revoking on EXPIRATION or REFUND (and to re-sync on REFUND_REVERSED).
    let truth = { checked: false, ok: true, snap: null };
    if (eventType === "EXPIRATION" || isRefund || eventType === "REFUND_REVERSED") {
      truth = await verifyGroundTruth(agencyId, config, fetchImpl, now);
      if (!truth.ok) {
        await ErrorReports.capture(new Error(`RevenueCat verify failed: ${truth.error}`), { pool, source: "webhook", agencyId, metadata: { eventId, eventType } });
        return await done("failed", { agencyId, status: 503, body: { error: "upstream_failed" }, errorText: truth.error });
      }
    }

    const txRes = await withTransaction(pool, async (client) => {
      const agency = await lockAgencyRow(client, agencyId);
      if (!agency) return { outcome: "ignored", detail: { reason: "agency_not_found" } };

      const closed = await Billing().isClosed(client, agencyId);
      const isGrantEvent = ["INITIAL_PURCHASE", "RENEWAL", "SUBSCRIPTION_EXTENDED", "TEMPORARY_ENTITLEMENT_GRANT", "UNCANCELLATION", "REFUND_REVERSED"].includes(eventType);

      if (closed && isGrantEvent) {
        logStdout("warn", "store.sub.closed_agency", { agencyId, store, eventType, plan: agency.plan });
        ErrorReports.alertOwner(
          `⚠️ Store ${eventType} received for CLOSED agency\nAgency: ${agency.name} (${agencyId.slice(0, 8)})\nStore: ${store || "unknown"}\nSandbox: ${isSandbox}`,
          { category: "payments", pool }
        ).catch(() => {});
        return { outcome: "ignored", detail: { reason: "closed_agency" } };
      }

      if (eventType === "INITIAL_PURCHASE" || eventType === "RENEWAL") {
        const seats = await activeSeats(client, agencyId);
        const elig = Billing().storeEligible(agency, seats, now);
        if (!elig.eligible && elig.reason !== "web_paid_active") {
          logStdout("warn", "store.sub.non_solo_conflict", { agencyId, store, eventType, plan: agency.plan, reason: elig.reason });
          ErrorReports.alertOwner(
            `⚠️ Store ${eventType} on non-Solo/pilot agency — NOT downgraded\nAgency: ${agency.name} (${agencyId.slice(0, 8)})\nPlan: ${agency.plan} (${elig.reason})\nSandbox: ${isSandbox}`,
            { category: "payments", pool }
          ).catch(() => {});
          return { outcome: "ignored", detail: { reason: "non_solo_conflict", eligReason: elig.reason } };
        }
        const purchasedAt = msToDate(event.purchased_at_ms) || msToDate(event.event_timestamp_ms) || now;
        const expiresAt = msToDate(event.expiration_at_ms) || new Date(purchasedAt.getTime() + 30 * 86400000);
        const amounts = computeAmountsEgp(event);
        const pay = await upsertStorePayment(client, {
          agencyId,
          store: store || "app_store",
          productId: event.product_id || null,
          transactionId: event.transaction_id || event.original_transaction_id,
          originalTransactionId: event.original_transaction_id || null,
          sandbox: isSandbox,
          purchasedAt,
          expiresAt,
          amounts
        });
        if (elig.reason === "web_paid_active") {
          ErrorReports.alertOwner(
            `⚠️ Store ${eventType} arrived while web-paid Solo is active\nAgency: ${agency.name} (${agencyId.slice(0, 8)})\nStore: ${store || "unknown"}\nSandbox: ${isSandbox}`,
            { category: "payments", pool }
          ).catch(() => {});
        }
        await client.query(
          `UPDATE agencies
              SET plan = 'solo',
                  paid_until = GREATEST(COALESCE(web_paid_until, '-infinity'::timestamptz), COALESCE(paid_until, '-infinity'::timestamptz), $2::timestamptz),
                  store_provider = $3,
                  store_product_id = $4,
                  store_original_tx_id = COALESCE($5, store_original_tx_id),
                  store_status = 'active',
                  store_auto_renew = true,
                  store_expires_at = GREATEST(COALESCE(store_expires_at, '-infinity'::timestamptz), $2::timestamptz),
                  store_billing_issue_at = NULL,
                  store_sandbox = $6,
                  store_synced_at = $7::timestamptz,
                  grace_extra_until = NULL,
                  updated_at = NOW()
            WHERE id = $1`,
          [agencyId, expiresAt.toISOString(), store, event.product_id || null, event.original_transaction_id || null, isSandbox, now.toISOString()]
        );
        logStdout("info", eventType === "RENEWAL" ? "store.sub.renewed" : "store.sub.activated", {
          agencyId, store, sandbox: isSandbox, periodEnd: expiresAt.toISOString(), reference: pay.reference
        });
        return { outcome: "processed", detail: { reference: pay.reference, inserted: pay.inserted, sandbox: isSandbox } };
      }

      if (eventType === "SUBSCRIPTION_EXTENDED") {
        const expiresAt = msToDate(event.expiration_at_ms);
        if (!expiresAt) return { outcome: "ignored", detail: { reason: "missing_expiration" } };
        await client.query(
          `UPDATE agencies
              SET paid_until = GREATEST(COALESCE(paid_until, '-infinity'::timestamptz), $2::timestamptz),
                  store_expires_at = GREATEST(COALESCE(store_expires_at, '-infinity'::timestamptz), $2::timestamptz),
                  store_synced_at = $3::timestamptz,
                  updated_at = NOW()
            WHERE id = $1`,
          [agencyId, expiresAt.toISOString(), now.toISOString()]
        );
        logStdout("info", "store.sub.extended", { agencyId, store, sandbox: isSandbox, periodEnd: expiresAt.toISOString() });
        return { outcome: "processed", detail: { periodEnd: expiresAt.toISOString() } };
      }

      if (eventType === "TEMPORARY_ENTITLEMENT_GRANT") {
        const seats = await activeSeats(client, agencyId);
        const elig = Billing().storeEligible(agency, seats, now);
        if (!elig.eligible && elig.reason !== "web_paid_active") {
          return { outcome: "ignored", detail: { reason: "non_solo_conflict", eligReason: elig.reason } };
        }
        const grantEnd = new Date(now.getTime() + 24 * 60 * 60 * 1000);
        await client.query(
          `UPDATE agencies
              SET plan = 'solo',
                  paid_until = GREATEST(COALESCE(paid_until, '-infinity'::timestamptz), $2::timestamptz),
                  store_provider = COALESCE($3, store_provider),
                  store_status = 'active',
                  store_synced_at = $4::timestamptz,
                  updated_at = NOW()
            WHERE id = $1`,
          [agencyId, grantEnd.toISOString(), store, now.toISOString()]
        );
        return { outcome: "processed", detail: { grantEnd: grantEnd.toISOString() } };
      }

      if (eventType === "UNCANCELLATION") {
        await client.query(
          `UPDATE agencies
              SET store_auto_renew = true,
                  store_status = CASE WHEN store_expires_at > $2::timestamptz THEN 'active' ELSE store_status END,
                  store_synced_at = $2::timestamptz,
                  updated_at = NOW()
            WHERE id = $1`,
          [agencyId, now.toISOString()]
        );
        logStdout("info", "store.sub.uncancelled", { agencyId, store, sandbox: isSandbox });
        return { outcome: "processed", detail: { autoRenew: true } };
      }

      if (eventType === "BILLING_ISSUE") {
        const issueAt = msToDate(event.event_timestamp_ms) || now;
        const graceEnd = msToDate(event.grace_period_expiration_at_ms);
        const inGrace = Boolean(graceEnd && graceEnd > now);
        await client.query(
          `UPDATE agencies
              SET store_billing_issue_at = $2::timestamptz,
                  store_status = $3,
                  paid_until = CASE WHEN $4::timestamptz IS NOT NULL THEN GREATEST(COALESCE(paid_until, '-infinity'::timestamptz), $4::timestamptz) ELSE paid_until END,
                  store_expires_at = CASE WHEN $4::timestamptz IS NOT NULL THEN GREATEST(COALESCE(store_expires_at, '-infinity'::timestamptz), $4::timestamptz) ELSE store_expires_at END,
                  store_synced_at = $5::timestamptz,
                  updated_at = NOW()
            WHERE id = $1`,
          [agencyId, issueAt.toISOString(), inGrace ? "grace" : "billing_issue", inGrace ? graceEnd.toISOString() : null, now.toISOString()]
        );
        logStdout("warn", "store.sub.billing_issue", { agencyId, store, graceEnd: inGrace ? graceEnd.toISOString() : null });
        return { outcome: "processed", notifyBillingIssue: true, detail: { graceEnd: inGrace ? graceEnd.toISOString() : null } };
      }

      if (eventType === "CANCELLATION" && !isRefund) {
        const reason = String(event.cancel_reason || "UNKNOWN").toUpperCase();
        const billingError = reason === "BILLING_ERROR";
        await client.query(
          `UPDATE agencies
              SET store_auto_renew = false,
                  store_status = 'cancelled',
                  store_billing_issue_at = CASE WHEN $2::boolean THEN COALESCE(store_billing_issue_at, $3::timestamptz) ELSE store_billing_issue_at END,
                  store_synced_at = $3::timestamptz,
                  updated_at = NOW()
            WHERE id = $1`,
          [agencyId, billingError, now.toISOString()]
        );
        logStdout("info", "store.sub.cancelled", { agencyId, store, reason, autoRenew: false, expiresAt: agency.store_expires_at });
        return { outcome: "processed", detail: { cancelReason: reason } };
      }

      if (isRefund) {
        // Mark matching payment refunded (lock agency first, then payments).
        const txId = event.transaction_id ? String(event.transaction_id) : null;
        const origId = event.original_transaction_id ? String(event.original_transaction_id) : null;
        const { rows: payRows } = await client.query(
          `SELECT id, reference FROM payments
            WHERE agency_id = $1 AND detail->>'channel' = 'store' AND status = 'confirmed'
              AND (($2::text IS NOT NULL AND detail->>'transactionId' = $2)
                   OR ($2::text IS NULL AND $3::text IS NOT NULL AND detail->>'originalTransactionId' = $3))
            ORDER BY confirmed_at DESC NULLS LAST LIMIT 1 FOR UPDATE`,
          [agencyId, txId, origId]
        );
        let refundedRef = null;
        if (payRows[0]) {
          refundedRef = payRows[0].reference;
          await client.query(
            `UPDATE payments
                SET status = 'cancelled',
                    cancel_reason = 'refunded',
                    detail = detail || jsonb_build_object('refundedAt', $2::text, 'refundReason', 'CUSTOMER_SUPPORT')
              WHERE id = $1`,
            [payRows[0].id, now.toISOString()]
          );
        } else if (txId || origId) {
          const { rows: fallbackRows } = await client.query(
            `SELECT id, reference FROM payments
              WHERE agency_id = $1 AND detail->>'channel' = 'store' AND status = 'confirmed'
                AND $2::text IS NOT NULL AND detail->>'originalTransactionId' = $2
              ORDER BY confirmed_at DESC NULLS LAST LIMIT 1 FOR UPDATE`,
            [agencyId, origId]
          );
          if (fallbackRows[0]) {
            refundedRef = fallbackRows[0].reference;
            await client.query(
              `UPDATE payments
                  SET status = 'cancelled',
                      cancel_reason = 'refunded',
                      detail = detail || jsonb_build_object('refundedAt', $2::text, 'refundReason', 'CUSTOMER_SUPPORT')
                WHERE id = $1`,
              [fallbackRows[0].id, now.toISOString()]
            );
          }
        }
        const stillActive = Boolean(truth.checked && truth.snap?.active);
        let revokedAccess = false;
        if (!stillActive) {
          revokedAccess = true;
          await client.query(
            `UPDATE agencies
                SET store_status = 'refunded',
                    store_auto_renew = false,
                    paid_until = ${preserveWebPaidSql("$2::timestamptz")},
                    trial_ends_at = CASE
                      WHEN (web_paid_until IS NULL OR web_paid_until <= $2::timestamptz) AND trial_ends_at IS NOT NULL
                        THEN LEAST(trial_ends_at, $2::timestamptz)
                      ELSE trial_ends_at
                    END,
                    store_synced_at = $2::timestamptz,
                    updated_at = NOW()
              WHERE id = $1`,
            [agencyId, now.toISOString()]
          );
        }
        logStdout("warn", "store.sub.refunded", { agencyId, store, reference: refundedRef, sandbox: isSandbox, revokedAccess });
        ErrorReports.alertOwner(
          `↩️ Store subscription refunded\nAgency: ${agency.name} (${agencyId.slice(0, 8)})\nRef: ${refundedRef || "n/a"}\nAccess revoked: ${revokedAccess}\nSandbox: ${isSandbox}`,
          { category: "payments", pool }
        ).catch(() => {});
        return { outcome: "processed", detail: { refundedRef, revokedAccess } };
      }

      if (eventType === "REFUND_REVERSED") {
        const txId = event.transaction_id ? String(event.transaction_id) : null;
        const origId = event.original_transaction_id ? String(event.original_transaction_id) : null;
        const { rows: payRows } = await client.query(
          `SELECT id, reference FROM payments
            WHERE agency_id = $1 AND detail->>'channel' = 'store' AND status = 'cancelled' AND cancel_reason = 'refunded'
              AND (($2::text IS NOT NULL AND detail->>'transactionId' = $2)
                   OR ($3::text IS NOT NULL AND detail->>'originalTransactionId' = $3))
            ORDER BY confirmed_at DESC NULLS LAST LIMIT 1 FOR UPDATE`,
          [agencyId, txId, origId]
        );
        if (payRows[0]) {
          await client.query(
            `UPDATE payments
                SET status = 'confirmed',
                    cancel_reason = NULL,
                    detail = detail || jsonb_build_object('refundReversedAt', $2::text)
              WHERE id = $1`,
            [payRows[0].id, now.toISOString()]
          );
        }
        if (truth.checked && truth.snap?.active) {
          await applyActiveSnapshot(client, agency, { ...truth.snap, transactionId: null }, now, pool);
        }
        logStdout("info", "store.sub.refund_reversed", { agencyId, store, reference: payRows[0]?.reference || null, sandbox: isSandbox });
        ErrorReports.alertOwner(
          `✅ Store refund reversed\nAgency: ${agency.name} (${agencyId.slice(0, 8)})\nRef: ${payRows[0]?.reference || "n/a"}`,
          { category: "payments", pool }
        ).catch(() => {});
        return { outcome: "processed", detail: { reference: payRows[0]?.reference || null } };
      }

      if (eventType === "SUBSCRIPTION_PAUSED") {
        await client.query(
          `UPDATE agencies
              SET store_auto_renew = false,
                  store_status = 'paused',
                  store_synced_at = $2::timestamptz,
                  updated_at = NOW()
            WHERE id = $1`,
          [agencyId, now.toISOString()]
        );
        logStdout("info", "store.sub.paused", { agencyId, store, reason: "SUBSCRIPTION_PAUSED", autoRenew: false, expiresAt: agency.store_expires_at });
        return { outcome: "processed", detail: { paused: true } };
      }

      if (eventType === "EXPIRATION") {
        const expAt = msToDate(event.expiration_at_ms);
        const curExp = agency.store_expires_at ? new Date(agency.store_expires_at) : null;
        // Stale out-of-order EXPIRATION must not downgrade a newer renewal.
        if (expAt && curExp && expAt < curExp && curExp > now) {
          return { outcome: "ignored", detail: { reason: "stale_expiration" } };
        }
        if (truth.checked && truth.snap?.active) {
          await applyActiveSnapshot(client, agency, truth.snap, now, pool);
          return { outcome: "processed", detail: { reason: "still_active_synced" } };
        }
        const clampAt = expAt && expAt <= now ? expAt : now;
        await client.query(
          `UPDATE agencies
              SET store_status = 'expired',
                  store_auto_renew = false,
                  paid_until = ${preserveWebPaidSql("$2::timestamptz")},
                  trial_ends_at = CASE
                    WHEN (web_paid_until IS NULL OR web_paid_until <= $2::timestamptz) AND trial_ends_at IS NOT NULL
                      THEN LEAST(trial_ends_at, $2::timestamptz)
                    ELSE trial_ends_at
                  END,
                  store_synced_at = $3::timestamptz,
                  updated_at = NOW()
            WHERE id = $1`,
          [agencyId, clampAt.toISOString(), now.toISOString()]
        );
        logStdout("info", "store.sub.expired", { agencyId, store, reason: event.expiration_reason || "EXPIRED", autoRenew: false, expiresAt: clampAt.toISOString() });
        return { outcome: "processed", detail: { expiredAt: clampAt.toISOString() } };
      }

      return { outcome: "ignored", detail: { reason: "unhandled_type", type: eventType } };
    });

    if (txRes.outcome === "processed") forgetPlanState(agencyId);
    if (txRes.notifyBillingIssue) await notifyBillingIssue(pool, agencyId, store, now);
    return await done(txRes.outcome, { agencyId, detail: txRes.detail || null });
  } catch (err) {
    await ErrorReports.capture(err, { pool, source: "webhook", metadata: { eventId, eventType } });
    return await done("failed", {
      status: 503,
      body: { error: "webhook_failed" },
      errorText: String(err?.message || err)
    });
  }
}

/**
 * Authoritative client/job sync from RevenueCat REST API v1.
 * Includes Google Play <6h renewal-pending soft-check.
 */
async function syncAgencyFromRevenueCat(pool, agencyId, { reason = "client_sync", config = getConfig(), fetchImpl = globalThis.fetch, now = new Date() } = {}) {
  const started = Date.now();
  if (!config?.revenueCat?.secretKey) return { ok: false, error: "iap_unavailable", status: 503 };
  if (await Billing().isClosed(pool, agencyId)) return { ok: false, error: "account_closed", status: 409 };

  const preAgency = await Billing().agencyRow(pool, agencyId);
  if (!preAgency) return { ok: false, error: "not_found", status: 404 };
  const preSeats = await activeSeats(pool, agencyId);
  const preElig = Billing().storeEligible(preAgency, preSeats, now);
  if (!preElig.eligible && preElig.reason !== "web_paid_active") {
    return { ok: false, error: "solo_only", status: 409 };
  }

  const fetched = await fetchSubscriber(agencyId, config, { fetchImpl });
  if (!fetched.ok) {
    logStdout("error", "store.sync.upstream_failed", { agencyId, reason, httpStatus: fetched.status, duration_ms: Date.now() - started });
    await ErrorReports.capture(new Error(`RC sync failed (${fetched.error})`), { pool, source: "api", agencyId, metadata: { reason } });
    logOperation(pool, { agency_id: agencyId, operation_type: "iap_sync", status: "error", error_code: fetched.error, total_duration_ms: Date.now() - started, metadata: { reason } });
    return { ok: false, error: "iap_sync_failed", status: fetched.status === 429 ? 429 : 503 };
  }

  if (!fetched.found || !fetched.subscriber) {
    const allowance = Billing().publicAllowance(await Billing().allowance(pool, agencyId, { now }));
    logOperation(pool, { agency_id: agencyId, operation_type: "iap_sync", status: "success", total_duration_ms: Date.now() - started, metadata: { reason, active: false, found: false } });
    return { ok: true, synced: true, active: false, sandbox: false, status: null, allowance };
  }

  const snap = parseSubscriberSnapshot(fetched.subscriber, config, now);
  let active = snap.active;
  let status = snap.status;
  let updated = false;

  await withTransaction(pool, async (client) => {
    const agency = await lockAgencyRow(client, agencyId);
    if (!agency) return;
    if (snap.active) {
      const r = await applyActiveSnapshot(client, agency, snap, now, pool);
      updated = r.outcome === "processed";
    } else if (agency.store_provider) {
      // Google Play <6h renewal-pending soft-check: skip downgrading during sync/reconcile when no EXPIRATION webhook arrived.
      const exp = agency.store_expires_at ? new Date(agency.store_expires_at) : null;
      const playPending =
        agency.store_provider === "play_store" &&
        agency.store_auto_renew === true &&
        exp &&
        now > exp &&
        now - exp < PLAY_RENEWAL_PENDING_MS;
      if (playPending) {
        const { rows: expEv } = await client.query(
          "SELECT 1 FROM store_webhook_events WHERE agency_id = $1 AND event_type = 'EXPIRATION' AND received_at >= $2 LIMIT 1",
          [agencyId, exp.toISOString()]
        );
        if (!expEv.length) {
          logStdout("info", "store.sync.play_renewal_pending", { agencyId, reason, expiresAt: exp.toISOString() });
          active = Boolean(agency.paid_until && new Date(agency.paid_until) > now);
          status = agency.store_status;
          return;
        }
      }
      if (snap.hasData) {
        const nextStatus = snap.status || "expired";
        const clampAt = snap.expiresAt && snap.expiresAt <= now ? snap.expiresAt : now;
        await client.query(
          `UPDATE agencies
              SET store_status = $2,
                  store_auto_renew = false,
                  paid_until = ${preserveWebPaidSql("$3::timestamptz")},
                  store_management_url = COALESCE($4, store_management_url),
                  store_synced_at = $5::timestamptz,
                  updated_at = NOW()
            WHERE id = $1`,
          [agencyId, nextStatus, clampAt.toISOString(), snap.managementUrl, now.toISOString()]
        );
        status = nextStatus;
        updated = true;
      }
    }
  });

  if (updated) forgetPlanState(agencyId);
  const allowance = Billing().publicAllowance(await Billing().allowance(pool, agencyId, { now }));
  const duration_ms = Date.now() - started;
  logStdout("info", "store.sync.ok", { agencyId, reason, active, sandbox: snap.sandbox, status, duration_ms });
  logOperation(pool, { agency_id: agencyId, operation_type: "iap_sync", status: "success", total_duration_ms: duration_ms, metadata: { reason, active, sandbox: snap.sandbox, status } });
  return { ok: true, synced: true, active, sandbox: Boolean(snap.sandbox), status, allowance };
}

/** Hourly safety-net job reconciling near-expiry or stale store subscriptions. */
const reconcileJob = ({ config = null, fetchImpl = globalThis.fetch } = {}) => ({
  name: "store_reconcile",
  everyMs: 60 * 60 * 1000,
  run: async ({ pool, now = new Date() }) => {
    const started = Date.now();
    const cfg = config || getConfig();
    if (!cfg?.revenueCat?.secretKey) return { counts: { checked: 0, updated: 0, errors: 0 } };
    const { rows } = await pool.query(
      `SELECT id FROM agencies
        WHERE store_provider IS NOT NULL
          AND store_status IN ('active', 'grace', 'cancelled', 'billing_issue', 'paused')
          AND (store_expires_at < $1::timestamptz + INTERVAL '2 hours'
               OR store_synced_at IS NULL
               OR store_synced_at < $1::timestamptz - INTERVAL '24 hours')
        ORDER BY store_expires_at ASC NULLS FIRST
        LIMIT 50`,
      [now.toISOString()]
    );
    let checked = 0;
    let updated = 0;
    let errors = 0;
    let rateLimited = false;
    for (let i = 0; i < rows.length; i++) {
      if (i > 0 && process.env.NODE_ENV !== "test") await new Promise((r) => setTimeout(r, 250));
      try {
        const res = await syncAgencyFromRevenueCat(pool, rows[i].id, { reason: "reconcile", config: cfg, fetchImpl, now });
        checked++;
        if (res.ok && res.synced) updated++;
        else if (res.status === 429) { rateLimited = true; errors++; break; }
        else if (!res.ok) errors++;
      } catch {
        errors++;
      }
    }
    logStdout("info", "store.reconcile.done", { checked, updated, errors, rateLimited, duration_ms: Date.now() - started });
    return { counts: { checked, updated, errors } };
  }
});

module.exports = {
  normalizeProductId,
  normalizeStore,
  storeReference,
  verifyWebhookAuth,
  extractCandidateAgencyIds,
  computeAmountsEgp,
  fetchSubscriber,
  upsertStorePayment,
  preserveWebPaidSql,
  claimWebhookEvent,
  finishWebhookEvent,
  handleWebhookEvent,
  parseSubscriberSnapshot,
  syncAgencyFromRevenueCat,
  reconcileJob
};
