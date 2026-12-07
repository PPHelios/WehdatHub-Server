// Extras (AC, kitchen, pool...) rank results, they do not hide units whose extras were never recorded (Haytham 2026-11-12).
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const Q = require("../../domain/searchQuery");
const Search = require("../../services/search");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(() => closeHarness());

async function agencyOf(l) {
  return (await h.pool.query("SELECT agency_id FROM listings WHERE id = $1", [l.id])).rows[0].agency_id;
}
const ids = async (agency, text) => (await Search.runSearch(h.pool, agency, Q.fallbackParse(text), { pageSize: 20 })).rows.map((r) => r.code);

const mk = async (code, furnishing, extra = {}) => {
  const l = await h.insertListing({ code, compound: "Mivida", listing_type: "rent", bedrooms: 2, price_value: 30000 + Number(code.slice(1)), ...extra });
  if (furnishing) await h.query("UPDATE listings SET furnishing = $2 WHERE id = $1", [l.id, furnishing]);
  return l;
};

test('"with AC" lists AC only first, then kitchen and AC, then furnished, then units with nothing recorded', async () => {
  const first = await mk("A1", "ac");
  await mk("A2", "ac_kitchen");
  await mk("A3", "furnished");
  await mk("A4", null);
  await mk("A5", "unfurnished");
  await mk("A6", "kitchen");
  const agency = await agencyOf(first);
  expect(await ids(agency, "apartment for rent mivida with ac")).toEqual(["A1", "A2", "A3", "A4"]);
});

test('"with kitchen" lists kitchen only first, then kitchen and AC', async () => {
  const first = await mk("K1", "kitchen");
  await mk("K2", "ac_kitchen");
  await mk("K3", "ac");
  const agency = await agencyOf(first);
  expect(await ids(agency, "apartment for rent mivida with kitchen")).toEqual(["K1", "K2"]);
});

test('"kitchen and ac" lists that status first, then AC only or kitchen only, then furnished and semi-furnished, then blank', async () => {
  const first = await mk("B1", "ac_kitchen");
  await mk("B2", "ac");
  await mk("B3", "kitchen");
  await mk("B4", "semi_furnished");
  await mk("B5", "furnished");
  await mk("B6", null);
  await mk("B7", "unfurnished");
  const agency = await agencyOf(first);
  const got = await ids(agency, "apartment for rent mivida kitchen and ac");
  expect(got.slice(0, 3)).toEqual(["B1", expect.stringMatching(/^B[23]$/), expect.stringMatching(/^B[23]$/)]);
  expect(got.slice(3)).toHaveLength(3);
  expect(got.slice(3, 5).sort()).toEqual(["B4", "B5"]);
  expect(got[5]).toBe("B6");
  expect(got).not.toContain("B7");
});

test('"semi furnished" lists semi first, then kitchen and AC, AC only, kitchen only, then blank', async () => {
  const first = await mk("S1", "semi_furnished");
  await mk("S2", "ac_kitchen");
  await mk("S3", "ac");
  await mk("S4", "kitchen");
  await mk("S5", null);
  await mk("S6", "furnished");
  await mk("S7", "unfurnished");
  const agency = await agencyOf(first);
  expect(await ids(agency, "apartment for rent mivida semi furnished")).toEqual(["S1", "S2", "S3", "S4", "S5"]);
});

test('"furnished" lists furnished, then semi-furnished, then blank', async () => {
  const first = await mk("U1", "semi_furnished");
  await mk("U2", "furnished");
  await mk("U3", null);
  await mk("U4", "ac_kitchen");
  const agency = await agencyOf(first);
  expect(await ids(agency, "apartment for rent mivida furnished")).toEqual(["U2", "U1", "U3"]);
});

test('"fully finished" lists fully finished, then super lux, then ultra super lux, then blank; semi finished is left out', async () => {
  const first = await mk("G1", null, { finishing: "ultra_super_lux" });
  await mk("G2", null, { finishing: "super_lux" });
  await mk("G3", null, { finishing: "fully_finished" });
  await mk("G4", null);
  await mk("G5", null, { finishing: "semi_finished" });
  await h.query("UPDATE listings SET finishing = 'ultra_super_lux' WHERE code = 'G1'");
  await h.query("UPDATE listings SET finishing = 'super_lux' WHERE code = 'G2'");
  await h.query("UPDATE listings SET finishing = 'fully_finished' WHERE code = 'G3'");
  await h.query("UPDATE listings SET finishing = 'semi_finished' WHERE code = 'G5'");
  const agency = await agencyOf(first);
  expect(await ids(agency, "apartment for rent mivida fully finished")).toEqual(["G3", "G2", "G1", "G4"]);
});

test("AC / kitchen / both: the exact status first, then the others that cover it", async () => {
  const first = await mk("R1", "ac_kitchen");
  await mk("R2", "ac");
  await mk("R3", "kitchen");
  const agency = await agencyOf(first);
  expect((await ids(agency, "apartment for rent mivida with ac")).slice(0, 2)).toEqual(["R2", "R1"]);
  expect((await ids(agency, "apartment for rent mivida with kitchen")).slice(0, 2)).toEqual(["R3", "R1"]);
  expect(await ids(agency, "apartment for rent mivida kitchen and ac")).toEqual(["R1", "R2", "R3"]);
});
