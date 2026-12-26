// tests/unit/schedule-pdf-worker.test.js — Off-thread schedule PDF worker, queue cap, MAX_PAGES guard, and imageType export.
"use strict";

const { compute } = require("../../domain/paymentMath");
const Storage = require("../../lib/supabase");

jest.setTimeout(120000);

const smallData = () => {
  const run = compute({ price: 1000000, start: "2026-12-25", plan: { down_payment_pct: 10, years: 2 } });
  return {
    lang: "ar",
    agency: { name: "Test Agency" },
    contact: { name: "Broker", phone: "+20 100 123 4567" },
    unit: { code: "T-1" },
    title: "Test Offer",
    price: 1000000,
    currency: "EGP",
    price_date: "2026-12-25",
    today: "2026-12-25",
    options: [{ title: "Plan A", result: run }]
  };
};

const overLimitData = () => {
  const result = {
    currency: "EGP",
    price: 1000000,
    discount: 0,
    net: 1000000,
    down: 100000,
    down_pct: 10,
    installment: 90000,
    installments: 1,
    milestones_total: 0,
    at_delivery: 0,
    maintenance: 0,
    fees_total: 0,
    grand_total: 1000000,
    first12: { total: 190000, missing: [] },
    by_year: Array.from({ length: 20 }, (_, i) => ({ year: i + 1, total: 50000 })),
    rows: [
      { kind: "down", n: 0, month: 0, date: "2026-12-25", amount: 100000 },
      { kind: "installment", n: 1, month: 12, date: "2027-12-25", amount: 900000 }
    ]
  };
  return {
    lang: "en",
    agency: { name: "Big Agency" },
    contact: { name: "Broker", phone: "+20 100 123 4567" },
    title: "Huge Offer",
    price: 1000000,
    currency: "EGP",
    today: "2026-12-25",
    options: Array.from({ length: 22 }, (_, i) => ({ title: `Option ${i + 1}`, result }))
  };
};

let Pdf;

beforeEach(() => {
  process.env.PDF_WORKER = "true";
  jest.isolateModules(() => {
    Pdf = require("../../lib/schedulePdf");
  });
});

afterEach(async () => {
  delete process.env.PDF_WORKER;
  if (Pdf?.stopSchedulePdfWorker) await Pdf.stopSchedulePdfWorker();
});

test("renders a valid PDF buffer off-thread via schedulePdfWorker", async () => {
  const buf = await Pdf.renderSchedulePdf(smallData());
  expect(Buffer.isBuffer(buf)).toBe(true);
  expect(buf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
});

test("enforces concurrency=1 and maxQueue=4, rejecting the 6th concurrent call with QUEUE_FULL", async () => {
  const data = smallData();
  const pending = Array.from({ length: 6 }, () => Pdf.renderSchedulePdf(data));
  const results = await Promise.allSettled(pending);
  const rejected = results.filter((r) => r.status === "rejected");
  expect(rejected.length).toBe(1);
  expect(rejected[0].reason.code).toBe("QUEUE_FULL");
  const fulfilled = results.filter((r) => r.status === "fulfilled");
  expect(fulfilled.length).toBe(5);
  for (const r of fulfilled) expect(r.value.subarray(0, 5).toString("latin1")).toBe("%PDF-");
});

test("caps pages at MAX_PAGES and propagates PDF_TOO_LARGE from worker", async () => {
  expect(Pdf.MAX_PAGES).toBe(20);
  await expect(Pdf.renderSchedulePdf(overLimitData())).rejects.toMatchObject({ code: "PDF_TOO_LARGE" });
});

test("lib/supabase.js exports imageType and validates JPEG, PNG, WebP magic bytes", () => {
  expect(typeof Storage.imageType).toBe("function");
  expect(Storage.imageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]))).toBe("image/jpeg");
  expect(Storage.imageType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]))).toBe("image/png");
  expect(Storage.imageType(Buffer.from("RIFF\x24\x00\x00\x00WEBP", "latin1"))).toBe("image/webp");
  expect(Storage.imageType(Buffer.from("%PDF-1.4\n"))).toBeNull();
  expect(Storage.imageType(Buffer.from("not an image"))).toBeNull();
  expect(Storage.imageType(Buffer.from([0xff, 0xd8]))).toBeNull();
});
