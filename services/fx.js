// services/fx.js — Reads and saves each agency's dollar and euro rates (stored in the agency's settings, key "fx"),
// with a short change log ("fx_log", last 20 changes). Only the owner or a manager may save.
"use strict";

const F = require("../domain/fx");
const { currencyDigits } = require("../domain/dealMoney");
const Vis = require("../lib/visibility");
const { withTransaction, logOperation } = require("../lib/db");

const LOG_MAX = 20;

/** Effective rates, including the default for currencies the agency has not set. */
async function loadRates(db, agencyId) {
  const { rates } = await loadRateStatus(db, agencyId);
  return rates;
}

/** Effective rates plus which currencies are still using DEFAULT_RATE (not yet saved by the agency). */
async function loadRateStatus(db, agencyId) {
  const { rows } = await db.query("SELECT crm_settings->'fx' AS fx FROM agencies WHERE id = $1", [agencyId]);
  const saved = F.ratesFrom(rows[0]?.fx);
  const usingDefault = F.CURRENCIES.filter((c) => saved[c] === null);
  return {
    rates: { USD: saved.USD ?? F.DEFAULT_RATE, EUR: saved.EUR ?? F.DEFAULT_RATE },
    saved,
    usingDefault
  };
}

/** The currencies (of those in the agency's active units) that have no rate yet. */
async function missingRates(db, agencyId, rates) {
  const { rows } = await db.query(
    `SELECT DISTINCT details->>'currency' AS c FROM listings
      WHERE ${Vis.units("listings")} AND agency_id = $1 AND status = 'active' AND details->>'currency' = ANY($2::text[])`,
    [agencyId, F.CURRENCIES]
  );
  return F.missing(rows.map((r) => r.c), rates);
}

/**
 * Saves the rates from a form ({ USD, EUR } as typed). Blank clears a rate. Returns { ok, rates } or { error }.
 * `broker` is the person saving; the log keeps their name, the time, and each old and new value.
 */
async function saveRates(db, broker, input) {
  const next = {};
  for (const c of F.CURRENCIES) {
    const v = F.parseRate(input?.[c]);
    if (v === undefined) return { error: "invalid_rate", currency: c };
    next[c] = v;
  }
  // The row lock only works inside a transaction: read, compare and write happen together.
  const out = await withTransaction(db, async (tx) => {
  const { rows } = await tx.query("SELECT crm_settings->'fx' AS fx, crm_settings->'fx_log' AS log FROM agencies WHERE id = $1 FOR UPDATE", [broker.agency_id]);
  const referenceCurrency = String(input?.referenceCurrency || "").trim().toUpperCase();
  if (referenceCurrency) {
    const rate = String(input?.referenceRate ?? "").trim();
    if (currencyDigits(referenceCurrency) === null || referenceCurrency === "EGP" || F.CURRENCIES.includes(referenceCurrency) ||
        (rate && (!/^\d{1,12}(?:\.\d{1,12})?$/.test(rate) || Number(rate) <= 0))) return { error: "invalid_rate" };
    next[referenceCurrency] = rate || null;
  }
  const before = F.ratesFrom(rows[0]?.fx);
  const previousRate = (currency) => F.CURRENCIES.includes(currency) ? before[currency] : rows[0]?.fx?.[currency] ?? null;
  const changes = Object.keys(next).filter((currency) => previousRate(currency) !== next[currency])
    .map((currency) => ({ currency, from: previousRate(currency), to: next[currency] }));
  if (!changes.length) return { ok: true, rates: next, changed: false };
  const entry = { at: new Date().toISOString(), by: broker.name || broker.id, changes };
  const log = [...(Array.isArray(rows[0]?.log) ? rows[0].log : []), entry].slice(-LOG_MAX);
  await tx.query(
    "UPDATE agencies SET crm_settings = crm_settings || jsonb_build_object('fx', COALESCE(crm_settings->'fx', '{}'::jsonb) || $2::jsonb, 'fx_log', $3::jsonb), updated_at = now() WHERE id = $1",
    [broker.agency_id, JSON.stringify(next), JSON.stringify(log)]
  );
  return { ok: true, rates: next, changed: true };
  });
  if (out.changed) logOperation(db, { agency_id: broker.agency_id, broker_id: broker.id, operation_type: "fx_rates_saved", status: "success", metadata: { currencies: Object.keys(next).filter((c) => next[c] !== undefined) } });
  return out;
}


module.exports = { loadRates, loadRateStatus, missingRates, saveRates };
