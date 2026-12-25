// lib/dealForm.js — Deal form fields (website and app send the same ones) → the input services/deals.js takes. One reading for both.
"use strict";

const Commission = require("../domain/commission");
const T = require("./text");
const { parseCommission } = require("./deals");
const { isManager } = require("./authz");

/** Form fields → services/deals.js input. */
const NEGATIVE = /^[-−–—]/;

/** The optional buyer and seller commission boxes (a % or an amount each) → { buyer, seller } or undefined when both are empty. */
function sidesFrom(body) {
  const typed = ["buyer", "seller"].map((side) => [side, String(body[`${side}_commission`] ?? "").trim()]);
  if (!typed.some(([, text]) => text)) return undefined;
  const sides = {};
  for (const [side, text] of typed) {
    if (!text) continue;
    const parsed = NEGATIVE.test(text) ? null : parseCommission(text);
    if (!parsed) sides.invalid = side;
    sides[side] = parsed || { mode: "amount", amount: 0 };
  }
  return sides;
}

function inputFromForm(body, broker) {
  const commission = parseCommission(String(body.commission || "")) || {};
  const extText = String(body.external || "").trim();
  const extPct = Commission.parsePct(extText);
  const extAmount = !extPct && extText && !NEGATIVE.test(extText) ? T.parseEgyptianPrice(T.normalizeDigits(extText))?.priceValue || null : null;
  const external = extPct ? { pct: extPct.pct, name: body.external_name } : extAmount ? { amount: extAmount, name: body.external_name } : null;
  // A minus sign is never an amount: "-5" used to be read as 5 and then failed as "commission over price".
  const priceText = String(body.price || "").trim();
  const price = priceText ? (NEGATIVE.test(priceText) ? -1 : T.parseEgyptianPrice(T.normalizeDigits(priceText))?.priceValue || -1) : null;
  const splitPct = Number(String(body.split_pct || "").replace(/[%٪\s]/g, ""));
  return {
    leadKey: String(body.lead || "").trim(),
    unitCode: String(body.unit || "").trim() || null,
    price,
    mode: commission.mode,
    // Typed but unreadable ("abc") is refused, never saved as 0.
    commissionInvalid: Boolean(String(body.commission || "").trim()) && !commission.mode,
    pct: commission.pct,
    amount: commission.amount,
    sides: sidesFrom(body),
    external,
    splits: body.split_with ? [{ brokerId: body.split_with, pct: splitPct }] : [],
    dealType: body.deal_type,
    status: body.status,
    financeDraft: body.finance_draft === "1" && body.status === "pending" && (!String(body.commission || "").trim() || Boolean(commission.mode)),
    markSold: body.mark_sold === "1",
    confirmDuplicate: body.confirm_duplicate === "1",
    confirmLeadSecondUnit: body.confirm_lead_second_unit === "1",
    notes: body.notes,
    closingBrokerId: isManager(broker) && body.closing_broker ? body.closing_broker : null
  };
}


/** A manager's correction: { mode, pct|amount, price?, external } or null when the commission is missing. */
function correctionFrom(body) {
  const sides = sidesFrom(body);
  const c = sides ? {} : parseCommission(String(body.commission || ""));
  if (!c) return null;
  const out = { ...c };
  if (sides) out.sides = sides;
  else if (body.buyer_commission !== undefined || body.seller_commission !== undefined) out.sides = null; // both boxes cleared
  const price = T.parseEgyptianPrice(T.normalizeDigits(String(body.price || "")))?.priceValue;
  if (price) out.price = price;
  // Only a sent field changes the co-broker share: a correction of the commission alone keeps it (a blank box clears it).
  if (body.external !== undefined && body.external !== null) {
    const ext = String(body.external).trim();
    const pct = Commission.parsePct(ext);
    out.external = pct ? { pct: pct.pct } : { amount: ext ? T.parseEgyptianPrice(T.normalizeDigits(ext))?.priceValue || 0 : 0 };
  }
  return out;
}

module.exports = { inputFromForm, correctionFrom, sidesFrom };
