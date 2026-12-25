// tests/unit/schedule-pdf.test.js — The schedule and payment offer PDF (lib/schedulePdf.js): nothing drawn outside the
// page's padding (checked on the pixels), mixed Arabic and English in reading order, every part of the plan shown.
"use strict";

const sharp = require("sharp");
const ClientPlans = require("../../domain/clientPlans");
const { rowLabel } = require("../../domain/paymentRows");
const { disclaimer, disclaimerShort } = require("../../domain/paymentOfferText");
const Pdf = require("../../lib/schedulePdf");
const Client = require("../../services/paymentOffersClient");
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
  ...base(lang, name), unit: { code: "PH-2041" }, title: name, price: 12500000, currency: "EGP", price_date: "2026-12-20",
  options: [{ title: name, result: result(40) }, { title: "Palm Hills 8 years", result: result(32) }, { result: result(4) }]
});

/**
 * Pixels drawn in the page's padding (a little short of it, for the edges of glyphs). The brand band at the top runs to
 * the paper's edges: beside it only the band's own colour may be, and below it the padding is white.
 */
async function inPadding(svg) {
  const { W, H, PAD } = Pdf.PAGE;
  const { data, info } = await sharp(Buffer.from(svg)).flatten({ background: "#ffffff" }).raw().toBuffer({ resolveWithObject: true });
  const at = (x, y) => data.subarray((y * W + x) * info.channels, (y * W + x) * info.channels + 3);
  const band = at(0, 0);
  const isBand = (p) => p[0] === band[0] && p[1] === band[1] && p[2] === band[2];
  let bandEnd = 0;
  while (bandEnd < H && isBand(at(0, bandEnd))) bandEnd++;
  expect(bandEnd).toBeGreaterThan(60);
  expect(bandEnd).toBeLessThan(320);
  const edge = PAD - 2;
  let found = 0;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const side = x < edge || x >= W - edge;
      // The row where the band ends is blended.
      if (y < bandEnd - 1) found += side && !isBand(at(x, y)) ? 1 : 0;
      else if (y > bandEnd && (side || y >= H - edge)) found += at(x, y)[0] < 250 ? 1 : 0;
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

const picture = async (width, height, background) => `data:image/png;base64,${(await sharp({ create: { width, height, channels: 3, background } }).png().toBuffer()).toString("base64")}`;
const long20 = (options) => ({
  ...offerData("ar"),
  options: Array.from({ length: options }, () => ({ result: { ...result(80), by_year: Array.from({ length: 20 }, (_, i) => ({ year: i + 1, total: 1187500 })) } }))
});

test.each([1, 3])("%i option(s), 20 years, logo, cover and contact photo: inside the padding and under 1.5 MB", async (count) => {
  const data = long20(count);
  data.agency.logo = await picture(240, 120, "#cc3333");
  data.photo = await picture(Pdf.COVER.width, Pdf.COVER.height, "#3355aa");
  data.contact.photo = await picture(160, 160, "#888888");
  data.facts = ["📐 185م", "3 غرف", "تشطيب كامل", "استلام 2028", "a fifth that is left out"];
  for (const svg of await Pdf.renderPages(data)) expect(await inPadding(svg)).toBe(0);
  expect((await Pdf.renderSchedulePdf(data)).length).toBeLessThan(1.5 * 1024 * 1024);
});

test("no logo and no photo: nothing is drawn for them, and a hidden avatar shows no initial", () => {
  const images = (node) => (node?.type === "img" ? 1 : [].concat(node?.props?.children || []).reduce((a, c) => a + (typeof c === "object" ? images(c) : 0), 0));
  const data = offerData("en", "Palm Hills");
  expect(Pdf.pages(data).reduce((a, p) => a + images(p), 0)).toBe(0);
  const words = (node) => (typeof node === "string" ? node : [].concat(node?.props?.children || []).map(words).join("|"));
  const shown = words(Pdf.pages({ ...data, contact: { name: "Mona", phone: "+201001234567" } })[0]);
  const hidden = words(Pdf.pages({ ...data, contact: { name: "Mona", phone: "+201001234567", hideAvatar: true } })[0]);
  expect(shown).toContain("|M|");
  expect(hidden).not.toContain("|M|");
});

test("the offer's pictures: fetched for the PDF, left out when they fail or the role shows no photo", async () => {
  const bytes = await sharp({ create: { width: 600, height: 400, channels: 3, background: "#884422" } }).png().toBuffer();
  const asked = [];
  const original = global.fetch;
  global.fetch = async (url) => {
    asked.push(String(url));
    return /logos/.test(url) ? Promise.reject(new Error("down")) : { ok: true, arrayBuffer: async () => bytes };
  };
  try {
    const make = (role) => {
      const broker = { name: "Mona", role, avatar_path: "avatars/a.jpg", phone_number: "201001234567", is_active: true };
      const pool = { query: async (q) => ({ rows: [/agencies/.test(q) ? { name: "A", logo_url: "logos/l.png" } : broker] }) };
      const run = compute({ price: 1000000, start: "2026-12-25", plan: { down_payment_pct: 10, years: 2 } });
      return Client.renderPdf(pool, { id: "12345678", agency_id: "a", broker_id: "b", lang: "ar", snapshot: { title: "T", code: "X-1", price: 1000000, currency: "EGP", photo_keys: ["listings/x.jpg"], options: [{ result: run }] } });
    };
    expect((await make("broker")).pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(asked.filter((u) => /avatars/.test(u))).toHaveLength(1);
    await make("owner");
    expect(asked.filter((u) => /avatars/.test(u))).toHaveLength(1);
  } finally {
    global.fetch = original;
  }
  expect(Client.coverFacts({ specs: ["🏢 الدور 2 · تشطيب كامل", "📐 185م · 3 غرف · 2 حمام", "✨ x"] })).toEqual(["185م", "3 غرف", "2 حمام", "الدور 2"]);
});

test("a white logo gets a dark tile in the header, a dark logo keeps the white one", async () => {
  const mark = await sharp({ create: { width: 60, height: 60, channels: 4, background: "#ffffff" } }).png().toBuffer();
  const original = global.fetch;
  const draw = jest.spyOn(Pdf, "renderSchedulePdf").mockResolvedValue(Buffer.from("%PDF-"));
  const pool = { query: async () => ({ rows: [{ name: "A", logo_url: "logos/l.png" }] }) };
  const tile = async (ink) => {
    const bytes = await sharp({ create: { width: 120, height: 120, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: await sharp(mark).linear(ink, 0).png().toBuffer() }]).png().toBuffer();
    global.fetch = async () => ({ ok: true, arrayBuffer: async () => bytes });
    await Client.renderPdf(pool, { id: "12345678", agency_id: "a", lang: "en", snapshot: { title: "T", price: 1, currency: "EGP", options: [] } });
    const { agency } = draw.mock.calls.at(-1)[0];
    const find = (node) => [].concat(node?.props?.children || []).reduce((hit, c) => hit || (c?.type === "img" ? node : typeof c === "object" ? find(c) : null), null);
    return find(Pdf.pages({ ...offerData("en", "Palm Hills"), agency })[0]).props.style.background;
  };
  try {
    const dark = await tile(0.1);
    const light = await tile(1);
    expect(light).not.toBe(dark);
    expect(dark).toBe(require("../../domain/designTokens").COLORS.light.card);
  } finally {
    global.fetch = original;
    draw.mockRestore();
  }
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
  for (const s of ["Cost by year", "Payment at delivery", "Total to pay: 13,125,000 EGP", "Price as of 20/12/2026"]) expect(offer).toContain(s);
  expect(offer).not.toMatch(/valid until/i);
});

test("row names in both languages", () => {
  expect(rowLabel({ kind: "installment", n: 3 }, "ar")).toBe("قسط 3");
  expect(rowLabel({ kind: "down" }, "en")).toBe("Down payment");
  expect(rowLabel({ kind: "fee", label: "Club" }, "en")).toBe("Club");
});
