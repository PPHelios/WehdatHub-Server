// tests/api/search-matching.test.js — Names in any order, part of a phone or code, spaces/dashes and Arabic spellings.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const Leads = require("../../services/leads");
const Owners = require("../../services/unitOwners");
const Catalogue = require("../../services/catalogue");
const UnitFilters = require("../../domain/unitFilters");

jest.setTimeout(120000);

let h;
let manager;
let lead;
beforeAll(async () => {
  h = await createHarness();
  manager = await h.seedBroker("manager");
  await Leads.captureLead(h.pool, manager, { phone: "01012345678", name: "أحمد محمود الشافعي" });
  [lead] = await h.query("SELECT * FROM leads WHERE agency_id = $1", [h.AGENCY_A]);
  await h.query("INSERT INTO unit_owners (agency_id, code, name, phones) VALUES ($1, 'O-0042', 'منى إبراهيم عبد الرحمن', ARRAY['201055556666'])", [h.AGENCY_A]);
  await h.query("INSERT INTO developers (agency_id, name, name_en) VALUES ($1, 'شركة أرابيلا', 'Arabella Group')", [h.AGENCY_A]);
  await h.insertListing({ code: "HP-301", compound: "هايد بارك" });
});
afterAll(() => closeHarness());

const leadNames = async (q) => (await Leads.listLeads(h.pool, manager, { q })).rows.map((r) => r.name);
const ownerCodes = async (q) => (await Owners.listFor(h.pool, manager, { q })).rows.map((o) => o.code);
async function unitCodes(filters, compound, compoundPart) {
  const where = ["agency_id = $1"];
  const args = [h.AGENCY_A];
  UnitFilters.appendTo(where, args, UnitFilters.conditions(UnitFilters.read(filters), { brokerId: manager.id, compound, compoundPart }));
  return (await h.query(`SELECT code FROM listings WHERE ${where.join(" AND ")}`, args)).map((r) => r.code);
}

test("leads: names skip the middle name in any order; part of a number or phone", async () => {
  const ref = String(lead.ref).padStart(4, "0");
  for (const q of ["احمد الشافعي", "الشافعى أحمد", ref, `L-${ref}`, "2345"]) expect(await leadNames(q)).toContain(lead.name);
  expect(await leadNames("احمد سعيد")).toEqual([]);
  expect(await leadNames("L-99999999")).toEqual([]);
});

test("owners: names, part of the code, last 4 digits only", async () => {
  for (const q of ["منى عبدالرحمن", "عبد الرحمن مني", "O-42", "42", "6666", "01055556666"]) expect(await ownerCodes(q)).toContain("O-0042");
  expect(await ownerCodes("5555")).toEqual([]); // middle digits
  expect(await ownerCodes("556666")).toEqual([]); // longer partial
  for (const q of ["6666", "O 42", "O-٠٠٤٢"]) expect((await Owners.suggest(h.pool, manager, q))[0]).not.toHaveProperty("phone");
});

test("units: spaces, dashes and Arabic spellings", async () => {
  for (const q of ["HP301", "hp 301", "هايد بارك", "هايدبارك", "HP-٣٠١"]) expect(await unitCodes({ q })).toContain("HP-301");
  expect(await unitCodes({}, "هايدبارك")).toContain("HP-301");
  expect(await unitCodes({}, "هايد", true)).toContain("HP-301");
  for (const q of ["HP302", "qqq", "HP-301-Z"]) expect(await unitCodes({ q })).toEqual([]);
});

test("developers: Arabic spelling and English words in any order", async () => {
  for (const q of ["ارابيلا", "group arabella"]) expect((await Catalogue.listDevelopersPage(h.pool, manager, { q })).total).toBe(1);
});
