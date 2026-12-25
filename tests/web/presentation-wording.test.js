// tests/web/presentation-wording.test.js — The project presentation's wording: a studio and one room read correctly, an
// area shows once when it is the same, a cash plan has no frequency, and a notice says when units are left out.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const Catalogue = require("../../services/catalogue");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
  await h.approvePlaces([["badya", "Badya", null]]);
});
afterAll(closeHarness);

test("present page wording", async () => {
  const [admin] = await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.admin.id]);
  const project = (await Catalogue.saveProject(h.pool, admin, { name: "Badya" })).project;
  const unit = { compound: "Badya", listing_type: "sale", project_id: project.id, details: { catalogue: true } };
  await h.insertListing({ ...unit, code: "S-1", property_type: "studio", bedrooms: 1, area_value: 55, price_value: 2000000 });
  await h.insertListing({ ...unit, code: "A-1", property_type: "apartment", bedrooms: 1, area_value: 80, price_value: 3000000 });
  await Catalogue.savePlan(h.pool, admin, project.id, { name: "Cash offer", down_payment_pct: "100", years: "0", frequency: "quarterly" });
  const { agent } = await signIn(h, "admin");
  const url = `/app/catalogue/projects/${project.id}/present`;
  let text = (await agent.get(url)).text;
  expect(text).not.toMatch(/1 غرف|1 bed\b.*استوديو|1 rooms/);
  expect(text).toMatch(/غرفة واحدة|1 bed/);
  expect(text).not.toMatch(/55–55|80–80/);
  expect(text).not.toMatch(/ربع سنوي|Quarterly/);
  expect(text).toMatch(/كاش|Cash/);
  expect(text).not.toContain("data-not-listed");

  await h.insertListing({ ...unit, code: "U-1", property_type: "apartment", bedrooms: 2, area_value: 90, price_value: 90000, details: { catalogue: true, currency: "USD" } });
  text = (await agent.get(url)).text;
  expect(text).toContain("data-not-listed");
  expect((await agent.get(`/app/catalogue/projects/${project.id}`)).text).not.toContain("data-units-cut");
});
