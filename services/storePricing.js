// services/storePricing.js — Dynamic Solo store price (App Store / Google Play) using a formula
// (store commission %, VAT/tax %, extra cost buffer %, rounding) with optional per-period manual overrides.
// Stored in app_settings under key "store_pricing" and shown on the owner dashboard.
"use strict";

const Billing = require("./billing");
const Plans = require("../domain/plans");

const SETTING = "store_pricing";
const PERIODS = [1]; // App Store / Google Play offer Solo Monthly only.
const ROUND_OPTIONS = [1, 5, 10];
const DEFAULT_CFG = Object.freeze({
  commissionPct: 15,
  taxPct: 14,
  extraPct: 0,
  roundTo: 5,
  overrides: { 1: null }
});

/** Pure formula: covers tax, extra buffer, and store commission so web net revenue is preserved. */
function computeStorePrice(webPriceEgp, cfg = DEFAULT_CFG) {
  const web = Number(webPriceEgp);
  if (!Number.isFinite(web) || web <= 0) return null;
  const commission = Number(cfg.commissionPct ?? DEFAULT_CFG.commissionPct) / 100;
  const tax = Number(cfg.taxPct ?? DEFAULT_CFG.taxPct) / 100;
  const extra = Number(cfg.extraPct ?? DEFAULT_CFG.extraPct) / 100;
  const roundTo = ROUND_OPTIONS.includes(Number(cfg.roundTo)) ? Number(cfg.roundTo) : DEFAULT_CFG.roundTo;
  const denom = 1 - commission;
  if (denom <= 0) return null;
  const raw = (web * (1 + tax) * (1 + extra)) / denom;
  return Math.max(roundTo, Math.round(raw / roundTo) * roundTo);
}

function normalizeCfg(raw = {}) {
  const num = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
  const overrides = {};
  for (const m of PERIODS) {
    const v = raw?.overrides?.[m] ?? raw?.overrides?.[String(m)];
    overrides[m] = Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null;
  }
  const roundTo = Number(raw?.roundTo);
  return {
    commissionPct: Math.min(89, Math.max(0, num(raw?.commissionPct, DEFAULT_CFG.commissionPct))),
    taxPct: Math.min(100, Math.max(0, num(raw?.taxPct, DEFAULT_CFG.taxPct))),
    extraPct: Math.min(100, Math.max(0, num(raw?.extraPct, DEFAULT_CFG.extraPct))),
    roundTo: ROUND_OPTIONS.includes(roundTo) ? roundTo : DEFAULT_CFG.roundTo,
    overrides
  };
}

async function getConfig(db) {
  const saved = await Billing.getSetting(db, SETTING, {});
  return normalizeCfg(saved);
}

/** Returns { cfg, web: {1}, formula: {1}, store: {1}, isOverride: {1} } for Solo Monthly. */
async function soloStorePrices(db) {
  const cfg = await getConfig(db);
  const solo = Plans.planById("solo");
  const web = {};
  const formula = {};
  const store = {};
  const isOverride = {};
  for (const m of PERIODS) {
    const w = Plans.priceFor(solo, m);
    const f = w ? computeStorePrice(w, cfg) : null;
    const o = cfg.overrides[m];
    web[m] = w;
    formula[m] = f;
    isOverride[m] = o !== null;
    store[m] = o !== null ? o : f;
  }
  return { cfg, web, formula, store, isOverride };
}

const parsePct = (raw, max) => {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0 || n > max) return null;
  return Math.round(n * 100) / 100;
};

const parseOverride = (raw) => {
  const s = String(raw ?? "").trim();
  if (!s) return { ok: true, value: null };
  if (!/^\d+$/.test(s)) return { ok: false };
  const n = Number(s);
  if (!Number.isInteger(n) || n <= 0 || n > 1000000) return { ok: false };
  return { ok: true, value: n };
};

async function save(db, body = {}, by = null) {
  const commissionPct = parsePct(body.commission_pct, 89);
  const taxPct = parsePct(body.tax_pct, 100);
  const extraPct = parsePct(body.extra_pct, 100);
  const roundTo = Number(body.round_to);
  if (commissionPct === null || taxPct === null || extraPct === null || !ROUND_OPTIONS.includes(roundTo)) {
    return { error: "invalid" };
  }
  const overrides = {};
  for (const m of PERIODS) {
    const parsed = parseOverride(body[`override_${m}`]);
    if (!parsed.ok) return { error: "invalid" };
    overrides[m] = parsed.value;
  }
  const cfg = { commissionPct, taxPct, extraPct, roundTo, overrides };
  await Billing.setSetting(db, SETTING, { ...cfg, by, at: new Date().toISOString() });
  return { ok: true, cfg };
}

module.exports = { SETTING, PERIODS, ROUND_OPTIONS, DEFAULT_CFG, computeStorePrice, getConfig, soloStorePrices, save };
