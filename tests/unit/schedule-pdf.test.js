// tests/unit/schedule-pdf.test.js — The schedule and payment offer PDF (lib/schedulePdf.js): nothing drawn outside the
// page's padding (checked on the pixels), mixed Arabic and English in reading order, every part of the plan shown.
"use strict";

const sharp = require("sharp");
const ClientPlans = require("../../domain/clientPlans");
const { rowLabel } = require("../../domain/paymentRows");
const { disclaimer, disclaimerShort } = require("../../domain/paymentOfferText");
const Pdf = require("../../lib/schedulePdf");
const { compute } = require("../../domain/paymentMath");

jest.setTimeout(180000);

const NAME = "كمبوند Palm Hills New Cairo المرحلة 2";
const LONG = "مشروعطويلجدامنغيرمسافات".repeat(8) + " " + "Extraordinarily".repeat(12);
const listing = (name) => ({
  listing_type: "sale",
  price_value: 12500000,
  payment_terms: {
    plans: [{ name, down_payment_pct: 10, years: 10, frequency: "quarterly", discount_pct: 5, maintenance_pct: 8, delivery_after_months: 36, milestones: [{ pct: 5, due_after_months: 12 }], extra_fees: [{ label: name.slice(0, 60), amount: 250000 }] }]
  }
});
const base = (lang, name) => ({ lang, agency: { name }, contact: { name, phone: "+20 100 123 4567" }, today: "2026-12-25" });
const unitData = (lang, name = NAME) => ({
  ...base(lang, name),
  unit: { code: "PH-2041", headline: name },
  schedule: ClientPlans.schedule(listing(name), 0, { lang, start: new Date("2026-12-25T00:00:00Z") })
});
const result = (n) => ({
  currency: "EGP", price: 12500000, discount: 625000, net: 11875000, down: 1187500, down_pct: 10, installment: 296875, installments: n,
  milestones_total: 593750, at_delivery: 593750, maintenance: 1000000, fees_total: 250000, grand_total: 13125000, first12: { total: 2968750, missing: ["fees"] },
  by_year: Array.from({ length: 10 }, (_, i) => ({ year: i + 1, total: 1187500 })),
  rows: [
    { kind: "down", n: 0, month: 0, date: "2026-12-25", amount: 1187500 },
    ...Array.from({ length: n }, (_, i) => ({ kind: "installment", n: i + 1, month: 3 * (i + 1), date: "2027-03-25", amount: 296875 })),
    { kind: "delivery", n: 0, month: null, date: null, amount: 593750 },
    { kind: "fee", n: 0, month: null, date: null, amount: 250000, label: "Club House" }
  ]
});
const offerData = (lang, name = NAME) => ({
  ...base(lang, name), unit: { code: "PH-2041" }, title: name, price: 12500000, currency: "EGP", price_date: "2026-12-20", valid_until: "2027-01-01",
  options: [{ title: name, result: result(40) }, { title: "Palm Hills 8 years", result: result(32) }, { result: result(4) }]
});

/** Dark pixels in the page's padding (a little short of it, for the edges of glyphs). */
async function inPadding(svg) {
  const { W, H, PAD } = Pdf.PAGE;
  const { data, info } = await sharp(Buffer.from(svg)).flatten({ background: "#ffffff" }).raw().toBuffer({ resolveWithObject: true });
  const edge = PAD - 2;
  let found = 0;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      if (x >= edge && x < W - edge && y >= edge && y < H - edge) continue;
      if (data[(y * W + x) * info.channels] < 250) found++;
    }
  return found;
}

test.each([
  ["unit schedule, Arabic", unitData("ar")],
  ["unit schedule, English", unitData("en")],
  ["unit schedule, very long names", unitData("ar", LONG)],
  ["offer with 3 options, Arabic", offerData("ar")],
  ["offer with 3 options, English", offerData("en")],
  ["offer, very long names", offerData("en", LONG)]
])("%s: nothing is drawn outside the padding", async (_, data) => {
  const svgs = await Pdf.renderPages(data);
  expect(svgs.length).toBeGreaterThan(1);
  for (const svg of svgs) expect(await inPadding(svg)).toBe(0);
});

test("an offer drawn from the shared math's own results stays inside the page", async () => {
  const run = (plan) => compute({ price: 12500000, start: "2026-12-25", deliveryMonths: 36, plan, fees: [{ label: "Club", amount: 250000 }] });
  const options = [
    { result: run({ down_payment_pct: 10, years: 8, discount_pct: 5, delivery_pct: 5, maintenance_pct: 8, milestones: [{ pct: 5, due_after_months: 12 }] }) },
    { result: run({ down_payment_pct: 100, years: 0 }) }
  ];
  expect(options.every((o) => o.result.ok)).toBe(true);
  for (const svg of await Pdf.renderPages({ ...offerData("ar"), options })) expect(await inPadding(svg)).toBe(0);
});

test("mixed text keeps its reading order", () => {
  const read = (s, rtl = true) => Pdf.segments(s, rtl).map((x) => x.lead.join("") + (x.words ?? x.core) + x.trail.join(""));
  expect(read(NAME)).toEqual(["كمبوند", "Palm Hills New Cairo", "المرحلة", "2"]);
  expect(read("المقدم 10%: 1,187,500 جنيه")).toEqual(["المقدم", "10%:", "1,187,500", "جنيه"]);
  expect(read("32 × 296,875 جنيه")).toEqual(["32", "×", "296,875", "جنيه"]);
  expect(read("10% / 8 سنين")).toEqual(["10%", "/", "8", "سنين"]);
  expect(read("للتواصل: +20 100 123 4567")).toEqual(["للتواصل:", "+20 100 123 4567"]);
  expect(read("Plan: خطة 10% (خصم 5%)", false)).toEqual(["Plan:", "خطة 10% (خصم 5%)"]);
  expect(Pdf.segments("(خصم 5%)", true).map((x) => [x.lead, x.trail])).toEqual([[["("], []], [[], [")"]]]);
});

test("discount, milestones, fees, totals, repeated unit and plan, and the disclaimer on every page", () => {
  const words = (node) => (typeof node === "string" ? node : [].concat(node?.props?.children || []).map(words).join(" "));
  const all = Pdf.pages(unitData("en", "Ten years")).map(words);
  for (const s of ["Discount 5%", "Milestone 5% after 12 months", "Maintenance 8%", "250,000 EGP", "Total to pay: 13,125,000 EGP"]) expect(all[0]).toContain(s);
  expect(all[0]).toContain(disclaimer("en"));
  for (const later of all.slice(1)) {
    expect(later).toContain(disclaimerShort("en"));
    expect(later).toContain("PH-2041 · Plan: Ten years");
  }
  const offer = Pdf.pages(offerData("en", "Palm Hills")).map(words).join(" ");
  for (const s of ["Cost by year", "Payment at delivery", "Total to pay: 13,125,000 EGP", "Valid until 01/01/2027", "Price as of 20/12/2026"]) expect(offer).toContain(s);
});

test("row names in both languages", () => {
  expect(rowLabel({ kind: "installment", n: 3 }, "ar")).toBe("قسط 3");
  expect(rowLabel({ kind: "down" }, "en")).toBe("Down payment");
  expect(rowLabel({ kind: "fee", label: "Club" }, "en")).toBe("Club");
});
