// domain/refusals.js — What a client's earlier refusals say about a unit in their matches: "Refused a similar unit: price", or "Cheaper than
// the one they refused". Pure. It only adds a line: a unit is never hidden or moved for it, and a detail nobody recorded says nothing.
"use strict";

const Describe = require("./describe");
const { L } = require("../lib/copy");

const MAX_LINES = 2;
const CHEAPER = 0.95; // at least 5% less, so a rounding difference is not "cheaper"
const DEARER = 1.5; // half as much again is another class of unit: its price was not what they refused
const SIZE_NEAR = 0.1;
const WORDS = { price: ["السعر", "price"], location: ["المكان", "location"], size: ["المساحة", "size"], delivery: ["التسليم", "delivery"], payment: ["نظام السداد", "payment plan"] };

const num = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) || Number(v) <= 0 ? null : Number(v));
const key = (v) => String(v || "").trim().toLowerCase();
const samePlace = (a, b) => (key(a.compound) || key(b.compound) ? key(a.compound) === key(b.compound) : Boolean(key(a.district)) && key(a.district) === key(b.district));
const sameKind = (a, b) => a.listing_type === b.listing_type && a.property_type === b.property_type;
const samePricing = (a, b) => Describe.currencyOf(a) === Describe.currencyOf(b) && (a.details?.rent_period || "monthly") === (b.details?.rent_period || "monthly");
const year = (u) => (u.is_ready ? 0 : num(u.delivery_year));

/** For each reason: true when the refusal speaks against this unit, false when this unit is better on it, null when it says nothing. */
const COMPARE = {
  price: (unit, past) => {
    const [a, b] = [num(unit.price_value), num(past.price_value)];
    if (!a || !b || !sameKind(unit, past) || !samePricing(unit, past) || a > b * DEARER) return null;
    return a > b * CHEAPER;
  },
  location: (unit, past) => (unit.listing_type === past.listing_type && samePlace(unit, past) ? true : null),
  size: (unit, past) => {
    const [a, b] = [num(unit.area_value), num(past.area_value)];
    return a && b && sameKind(unit, past) && Math.abs(a - b) <= b * SIZE_NEAR ? true : null;
  },
  delivery: (unit, past) => {
    const [a, b] = [year(unit), year(past)];
    return a === null || !b || !sameKind(unit, past) ? null : a >= b;
  },
  payment: (unit, past) => (sameKind(unit, past) && Boolean(key(unit.compound)) && samePlace(unit, past) ? true : null)
};

/** @param {{ reason: string|null, unit: object }[]} refused newest first. @returns lines in the shape of domain/matchReasons.js, at most two. */
function refusalReasons(refused, unit, lang = "ar") {
  const same = (refused || []).find((r) => r.unit.id === unit.id);
  if (same) return [{ key: "refused:unit", state: "no", text: WORDS[same.reason] ? L(lang, `رفض الوحدة دي قبل كده: ${WORDS[same.reason][0]}`, `Refused this unit before: ${WORDS[same.reason][1]}`) : L(lang, "رفض الوحدة دي قبل كده", "Refused this unit before") }];
  const out = [];
  for (const reason of Object.keys(WORDS)) {
    const said = (refused || []).filter((r) => r.reason === reason).map((r) => ({ unit: r.unit, against: COMPARE[reason](unit, r.unit) }));
    const against = said.find((s) => s.against === true);
    // Better than one refused unit but not another is not "better".
    const better = against ? null : said.find((s) => s.against === false);
    if (against) out.push({ key: `refused:${reason}`, state: "no", text: L(lang, `رفض وحدة شبهها: ${WORDS[reason][0]} (${against.unit.code})`, `Refused a similar unit: ${WORDS[reason][1]} (${against.unit.code})`) });
    else if (better && reason === "price") out.push({ key: "refused:price", state: "yes", text: L(lang, `أرخص من اللي رفضها (${better.unit.code})`, `Cheaper than the one they refused (${better.unit.code})`) });
    else if (better) out.push({ key: "refused:delivery", state: "yes", text: L(lang, `تسليمها أقرب من اللي رفضها (${better.unit.code})`, `Earlier delivery than the one they refused (${better.unit.code})`) });
  }
  return out.slice(0, MAX_LINES);
}

module.exports = { refusalReasons };
