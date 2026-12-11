// tests/api/aqarPrimeSearch.test.js — App search on the Aqar Prime test agency, checked against the hand-counted answers in
// tests/fixtures/aqar-prime/search-expected.js. The same loader seeds the OCI test agency (scripts/seed-aqar-prime.js).
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const { seedAqarPrime } = require("../../scripts/seed-aqar-prime");
const { PEOPLE } = require("../fixtures/aqar-prime/dataset");
const { CASES } = require("../fixtures/aqar-prime/search-expected");

jest.setTimeout(120000);

let h;
let agencyId;
beforeAll(async () => {
  h = await createHarness();
  agencyId = h.AGENCY_A;
  // Units only: the CRM deals would sell two units and change the search answers.
  await seedAqarPrime(h.pool, agencyId, { crm: false });
});
afterAll(() => closeHarness());

// The owner sees every unit of the agency, so the answer does not depend on team visibility.
async function tokenFor(key) {
  const p = PEOPLE.find((x) => x.key === key);
  const rows = await h.query("SELECT id, agency_id FROM brokers WHERE agency_id = $1 AND phone_normalized = $2", [agencyId, `2${p.phone}`]);
  const code = await WebAuth.issueLoginCode(h.pool, { id: rows[0].id, agency_id: rows[0].agency_id });
  return (await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: p.phone, code })).body.token;
}

const sameSet = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

describe("Aqar Prime app search", () => {
  let token;
  beforeAll(async () => {
    token = await tokenFor("owner");
  });

  test.each(CASES.map((c) => [c.group, c.q, c]))("%s: %s", async (_group, q, c) => {
    const params = { q, ...(c.drop ? { drop: "1" } : {}) };
    if (c.status && ["sold", "archived"].includes(c.status)) params.status = c.status;
    const r = await request(h.app.app).get("/api/v1/search").query(params).set("Authorization", `Bearer ${token}`);
    expect(r.status).toBe(200);

    if (c.status === "ask") {
      expect(r.body.status).toBe("ask");
      return;
    }
    const codes = r.body.items.map((i) => i.code);
    if (c.status === "none") expect(r.body.status).toBe("none");
    if (c.ordered) expect(codes).toEqual(c.codes);
    else expect(sameSet(codes, c.codes)).toBe(true);
    if (c.counts) expect(r.body.counts).toMatchObject(c.counts);
    if (c.ignoredTerms) expect(r.body.ignoredTerms).toEqual(c.ignoredTerms);
  });

  test("Arabic and English spellings of one request return the same units in the same order", async () => {
    const ar = await request(h.app.app).get("/api/v1/search").query({ q: "شقة 3 غرف في التجمع" }).set("Authorization", `Bearer ${token}`);
    const en = await request(h.app.app).get("/api/v1/search").query({ q: "Apartment New Cairo 3 bedrooms" }).set("Authorization", `Bearer ${token}`);
    expect(en.body.items.map((i) => i.code)).toEqual(ar.body.items.map((i) => i.code));
  });

  test("a sold unit never appears in the default (active) answer", async () => {
    const r = await request(h.app.app).get("/api/v1/search").query({ q: "شقة في هايد بارك" }).set("Authorization", `Bearer ${token}`);
    expect(r.body.items.map((i) => i.code)).not.toContain("AQP-004");
    expect(r.body.items.map((i) => i.code)).not.toContain("AQP-005");
  });
});
