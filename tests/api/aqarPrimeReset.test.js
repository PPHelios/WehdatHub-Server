// tests/api/aqarPrimeReset.test.js — The reset empties the Aqar Prime agency but keeps the two role-switch broker rows; the seed
// then loads the fixture with 15 photos per unit.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const fs = require("fs");
const os = require("os");
const path = require("path");
const { createHarness, closeHarness } = require("../harness/app");
const { seedAqarPrime } = require("../../scripts/seed-aqar-prime");
const { plan, wipe, KEEP_PHONES } = require("../../scripts/reset-aqar-prime");
const { withTransaction } = require("../../lib/db");

jest.setTimeout(180000);
let h;
const SWITCH = { phone: "201119998044", name: "Switch One", role: "owner" };
const SWITCH2 = { phone: "201119998045", name: "Switch Two", role: "manager" };

beforeAll(async () => {
  h = await createHarness();
  for (const p of [SWITCH, SWITCH2]) {
    await h.query("INSERT INTO brokers (agency_id, phone_number, name, role, preferred_lang, is_active) VALUES ($1, $2, $3, $4, 'ar', true)", [h.AGENCY_A, p.phone, p.name, p.role]);
  }
  await seedAqarPrime(h.pool, h.AGENCY_A);
});
afterAll(() => closeHarness());

test("reset removes the agency's data and keeps the two switch brokers with their roles", async () => {
  const before = await plan(h.pool, h.AGENCY_A);
  expect(before.leads).toBe(20);
  expect(before.listings).toBeGreaterThan(0);

  const { brokersDeleted, kept } = await withTransaction(h.pool, (db) => wipe(db, h.AGENCY_A));
  expect(brokersDeleted).toBeGreaterThan(0);
  expect(kept.map((k) => k.phone_normalized).sort()).toEqual([...KEEP_PHONES].sort());
  expect(kept.find((k) => k.phone_normalized === KEEP_PHONES[0]).role).toBe("owner");
  expect(kept.find((k) => k.phone_normalized === KEEP_PHONES[1]).role).toBe("manager");

  const after = await plan(h.pool, h.AGENCY_A);
  expect(after).toEqual({ brokers: 0 });
  expect((await h.query("SELECT count(*)::int AS n FROM agencies WHERE id = $1", [h.AGENCY_A]))[0].n).toBe(1);
});

test("seed with a photo folder gives each unit 15 photos drawn from the folder", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aqar-img-"));
  for (let i = 0; i < 16; i++) fs.writeFileSync(path.join(dir, `img${i}.webp`), `image-${i}`);
  fs.writeFileSync(path.join(dir, "img0 - Copy.webp"), "image-0");
  await seedAqarPrime(h.pool, h.AGENCY_A, { imageDir: dir });
  const rows = await h.query(
    "SELECT l.code_norm, count(i.id)::int AS n, count(DISTINCT i.url)::int AS d FROM listings l LEFT JOIN listing_images i ON i.listing_id = l.id WHERE l.agency_id = $1 GROUP BY l.code_norm",
    [h.AGENCY_A]
  );
  expect(rows.length).toBe(25);
  for (const r of rows) {
    expect(r.n).toBe(15);
    expect(r.d).toBe(15);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});
