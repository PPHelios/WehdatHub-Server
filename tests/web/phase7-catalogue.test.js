// tests/web/phase7-catalogue.test.js — QA phase 7: catalogue price sheets, increases, present page, insights, spend.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const Catalogue = require("../../services/catalogue");
const PriceSheets = require("../../services/priceSheets");
const Updates = require("../../services/catalogueUpdates");
const Insights = require("../../services/priceInsights");
const Sources = require("../../services/leadSources");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
  await h.approvePlaces([["badya", "Badya", null]]);
});
afterAll(closeHarness);

const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
const unit = async (code) => (await h.query("SELECT * FROM listings WHERE code = $1", [code]))[0];
const price = async (code) => Number((await unit(code)).price_value);
async function seedProject() {
  const admin = await row("admin");
  const project = (await Catalogue.saveProject(h.pool, admin, { name: "Badya", delivery_year: "2028" })).project;
  return { admin, project };
}
const cat = (project) => ({ broker_id: null, market: "primary", details: { catalogue: true }, project_id: project.id, inventory_type: "primary_unit", compound: "Badya" });
// A sheet with NO owner column, like the shipped sample.
const csv = (lines) => Buffer.from(lines.join("\n"), "utf8");
const HEAD = "Unit Code,Building,Type,Floor,Area,Bedrooms,Price,Status";

describe("price sheet apply", () => {
  test("P7-01: new units from a sheet with no owner phone are created (catalogue units need no owner)", async () => {
    const { admin, project } = await seedProject();
    const up = await PriceSheets.upload(h.pool, admin, project.id, csv([HEAD, "B1-1,,Apartment,3,165,3,9200000,Available"]));
    const r = await PriceSheets.apply(h.pool, admin, project.id, up.sheet.id);
    expect(r).toMatchObject({ ok: true, created: 1 });
    const l = (await h.query("SELECT price_value, details FROM listings WHERE project_id = $1", [project.id]))[0];
    expect(Number(l.price_value)).toBe(9200000);
    expect(l.details.catalogue).toBe(true);
  });

  test("P7-01: web apply works without owner; a second apply is the 'already applied' 409", async () => {
    const { admin, project } = await seedProject();
    const up = await PriceSheets.upload(h.pool, admin, project.id, csv([HEAD, "B1-1,,Apartment,3,165,3,9200000,Available"]));
    const { agent, csrf } = await signIn(h, "admin");
    const ok = await agent.post(`/app/catalogue/projects/${project.id}/sheets/${up.sheet.id}/apply`).type("form").send({ _csrf: csrf });
    expect(ok.status).toBe(303);
    const again = await agent.post(`/app/catalogue/projects/${project.id}/sheets/${up.sheet.id}/apply`).type("form").send({ _csrf: csrf });
    expect(again.status).toBe(409);
  });

  test("apply is atomic and retry-safe: a failure on the second new unit leaves no unit and the sheet a preview; the retry creates both once", async () => {
    const { admin, project } = await seedProject();
    const up = await PriceSheets.upload(h.pool, admin, project.id, csv([HEAD, "A1,,Apartment,1,100,2,5000000,Available", "A2,,Apartment,1,100,2,6000000,Available"]));
    const Store = require("../../lib/listingStore");
    const real = Store.createListing;
    let n = 0;
    const spy = jest.spyOn(Store, "createListing").mockImplementation((...a) => (++n === 2 ? Promise.resolve({ limit: { used: 1, limit: 1, plan: "solo" } }) : real(...a)));
    expect(await PriceSheets.apply(h.pool, admin, project.id, up.sheet.id)).toMatchObject({ error: "unit_limit" });
    spy.mockRestore();
    expect((await h.query("SELECT count(*)::int AS n FROM listings WHERE project_id = $1", [project.id]))[0].n).toBe(0);
    expect((await h.query("SELECT status FROM price_sheets WHERE id = $1", [up.sheet.id]))[0].status).toBe("preview");
    expect(await PriceSheets.apply(h.pool, admin, project.id, up.sheet.id)).toMatchObject({ ok: true, created: 2 });
    expect((await PriceSheets.apply(h.pool, admin, project.id, up.sheet.id)).error).toBe("stale");
    expect((await h.query("SELECT count(*)::int AS n FROM listings WHERE project_id = $1", [project.id]))[0].n).toBe(2);
  });

  test("P7-03: a unit sold after the preview stays sold; a unit the sheet itself brought back is reactivated", async () => {
    const { admin, project } = await seedProject();
    await h.insertListing({ ...cat(project), code: "S-1", developer_unit_code: "S1", price_value: 5000000, area_value: 100, property_type: "apartment" });
    await h.insertListing({ ...cat(project), code: "S-2", developer_unit_code: "S2", price_value: 6000000, area_value: 100, property_type: "apartment", status: "sold" });
    const up = await PriceSheets.upload(h.pool, admin, project.id, csv([HEAD, "S1,,Apartment,1,100,2,5100000,Available", "S2,,Apartment,1,100,2,6100000,Available"]));
    expect(up.sheet.entries.find((e) => e.dev_code === "S2").old_status).toBe("sold");
    // S-1 is sold by hand after the preview was made.
    await h.query("UPDATE listings SET status = 'sold' WHERE code = 'S-1'");
    await PriceSheets.apply(h.pool, admin, project.id, up.sheet.id);
    expect((await unit("S-1")).status).toBe("sold");
    expect(await price("S-1")).toBe(5100000); // the price still follows the sheet
    expect((await unit("S-2")).status).toBe("active"); // the preview showed "available again"
    expect(await price("S-2")).toBe(6100000);
  });
});

describe("sheet sync auto-apply", () => {
  test("P7-02: a failed apply keeps the preview, stores no hash, and does not claim 'applied'", async () => {
    const { project } = await seedProject();
    const SheetSync = require("../../services/sheetSync");
    const csvText = [HEAD, "B1-1,,Apartment,3,165,3,9200000,Available"].join("\n");
    await h.query("UPDATE projects SET sheet_sync = $2::jsonb WHERE id = $1", [project.id, JSON.stringify({ id: "abc", auto_apply: true })]);
    // Make apply fail: a plan with a unit cap of zero.
    const Store = require("../../lib/listingStore");
    const spy = jest.spyOn(Store, "createListing").mockResolvedValue({ limit: { used: 1, limit: 1, plan: "solo" } });
    const p = (await h.query("SELECT * FROM projects WHERE id = $1", [project.id]))[0];
    const r = await SheetSync.checkProject(h.pool, p, { fetchImpl: async () => ({ ok: true, status: 200, headers: { get: () => "text/csv" }, arrayBuffer: async () => Buffer.from(csvText), text: async () => csvText, body: null }) });
    spy.mockRestore();
    expect(r).toMatchObject({ status: "preview", error: "unit_limit" });
    const sync = (await h.query("SELECT sheet_sync FROM projects WHERE id = $1", [project.id]))[0].sheet_sync;
    expect(sync.status).toBe("preview");
    expect(sync.hash).toBeUndefined();
  });
});

describe("increases", () => {
  test("P7-04: undo of a future increase AFTER the job applied it restores the exact old prices", async () => {
    const { admin, project } = await seedProject();
    await h.insertListing({ ...cat(project), code: "I-1", price_value: 1000000, area_value: 100 });
    await h.insertListing({ ...cat(project), code: "I-2", price_value: 2000000, area_value: 100 });
    const t0 = new Date("2026-10-31T10:00:00Z");
    const out = await Updates.interpret(h.pool, admin, { text: "10% increase on Badya from next month", now: t0 });
    expect(out.ok).toBe(true);
    await Updates.apply(h.pool, admin, out.update.id, { now: t0 });
    expect(await price("I-1")).toBe(1000000);
    const due = new Date("2026-11-01T08:00:00Z");
    expect(await PriceSheets.applyDueIncreases(h.pool, { now: due })).toEqual({ applied: 1, units: 2 });
    expect([await price("I-1"), await price("I-2")]).toEqual([1100000, 2200000]);
    const res = await Updates.undo(h.pool, admin, out.update.id, { now: new Date("2026-11-01T09:00:00Z") });
    expect(res).toEqual({ ok: true, restored: 2, skipped: 0 });
    expect([await price("I-1"), await price("I-2")]).toEqual([1000000, 2000000]);
  });

  test("P7-09: if applying an immediate increase throws, no scheduled row is left behind", async () => {
    const { admin, project } = await seedProject();
    await h.insertListing({ ...cat(project), code: "J-1", price_value: 1000000, area_value: 100 });
    const orig = h.pool.connect.bind(h.pool);
    let boom = true;
    const spy = jest.spyOn(h.pool, "connect").mockImplementation(async () => {
      if (boom) { boom = false; throw new Error("db down"); }
      return orig();
    });
    await expect(PriceSheets.scheduleIncrease(h.pool, admin, project.id, { pct: "10", effectiveOn: "2020-01-01" })).rejects.toThrow("db down");
    spy.mockRestore();
    expect((await h.query("SELECT status FROM price_increases WHERE project_id = $1", [project.id])).map((r) => r.status)).toEqual(["cancelled"]);
    expect(await price("J-1")).toBe(1000000);
    await PriceSheets.scheduleIncrease(h.pool, admin, project.id, { pct: "10", effectiveOn: "2020-01-01" });
    expect(await price("J-1")).toBe(1100000); // raised once
  });
});

describe("client pages", () => {
  test("P7-05: present + calculator show only active EGP units; sold, archived and USD units are left out; no 200-row cap", async () => {
    const { project } = await seedProject();
    await h.insertListing({ ...cat(project), code: "P-A", price_value: 5000000, area_value: 100, property_type: "apartment", bedrooms: 2 });
    await h.insertListing({ ...cat(project), code: "P-B", price_value: 4000000, area_value: 90, property_type: "apartment", bedrooms: 2, status: "sold" });
    await h.insertListing({ ...cat(project), code: "P-C", price_value: 100000, area_value: 90, property_type: "apartment", bedrooms: 2, details: { catalogue: true, currency: "USD" } });
    const units = await Catalogue.availableUnits(h.pool, await row("admin"), project.id);
    expect(units.map((u) => u.code)).toEqual(["P-A"]);
    const { agent } = await signIn(h, "admin");
    const present = await agent.get(`/app/catalogue/projects/${project.id}/present`);
    expect(present.status).toBe(200);
    expect(present.text).toContain("1 ");
    expect(present.text).not.toContain("4,000,000");
    expect(present.text).not.toContain("٤٬٠٠٠٬٠٠٠");
    const calc = await agent.get(`/app/catalogue/projects/${project.id}/calculator`);
    expect(calc.text).toContain("P-A");
    expect(calc.text).not.toContain("P-B");
    expect(calc.text).not.toContain("P-C");
    expect(calc.text).not.toMatch(/>quarterly</);
  });
});

describe("price insights", () => {
  test("P7-06: USD units never enter an EGP median; a USD unit has no market line", async () => {
    for (let i = 0; i < 6; i++) await h.insertListing({ code: `E-${i}`, compound: "Mivida", listing_type: "sale", area_value: 100, price_value: 5000000 });
    await h.insertListing({ code: "E-USD", compound: "Mivida", listing_type: "sale", area_value: 100, price_value: 900000000, details: { currency: "USD" } });
    const rows = await Insights.byPlace(h.pool, h.AGENCY_A);
    expect(rows).toEqual([{ place: "Mivida", listing_type: "sale", units: 6, median: 50000, low: 50000, high: 50000 }]);
    const usd = await unit("E-USD");
    expect(await Insights.forUnit(h.pool, usd)).toBeNull();
    const egp = await unit("E-0");
    expect((await Insights.forUnit(h.pool, egp)).median).toBe(50000);
  });

  test("P7-10: the Arabic note says 'متوسط N وحدة', not the English word broker", () => {
    const line = Insights.noteLine({ perM2: 60000, median: 50000, units: 6, diffPct: 20, place: "X", like: {} }, { listing_type: "sale" }, "ar");
    expect(line).toContain("أعلى 20% من متوسط 6 وحدة");
    expect(line).not.toContain("بروكر");
  });
});

describe("catalogue text and spend", () => {
  test("P7-08: notes and previous projects keep their lines; spaces inside a line still collapse", async () => {
    const admin = await row("admin");
    const r = await Catalogue.saveDeveloper(h.pool, admin, { name: "Dev", past_projects: "One\r\nTwo  x\n\n\n\nThree", notes: "a\nb" });
    expect(r.ok).toBe(true);
    const d = (await h.query("SELECT past_projects, notes FROM developers WHERE name = 'Dev'"))[0];
    expect(d.past_projects).toBe("One\nTwo x\n\nThree");
    expect(d.notes).toBe("a\nb");
  });

  test("P7-07: a plan needing approval is not copied to units", async () => {
    const { admin, project } = await seedProject();
    await Catalogue.saveRules?.(h.pool, admin, project.id, {});
    await h.insertListing({ ...cat(project), code: "N-1", price_value: 1000000, area_value: 100 });
    const plan = (await Catalogue.savePlan(h.pool, admin, project.id, { name: "ok", down_payment_pct: "10", years: "8" })).plan;
    await h.query("UPDATE project_plans SET exception_status = 'needs_approval' WHERE id = $1", [plan.id]);
    await Catalogue.syncUnits(h.pool, project.id);
    expect(((await unit("N-1")).payment_terms.plans || []).map((p) => p.name)).toEqual([]);
    expect(await Catalogue.approvePlan(h.pool, await row("broker"), project.id, plan.id)).toEqual({ error: "forbidden" });
    expect(await Catalogue.approvePlan(h.pool, admin, project.id, plan.id)).toEqual({ ok: true });
    expect(((await unit("N-1")).payment_terms.plans || []).map((p) => p.name)).toEqual(["ok"]);
  });

  test("P7-16: an edit that names no district/city keeps the typed ones; one that names them changes them", async () => {
    const admin = await row("admin");
    const id = (await Catalogue.saveProject(h.pool, admin, { name: "Old Proj", district: "New Cairo", city: "Cairo" })).project.id;
    await Catalogue.saveProject(h.pool, admin, { id, name: "Old Proj", notes: "x" });
    expect((await h.query("SELECT district, city, notes FROM projects WHERE id = $1", [id]))[0]).toEqual({ district: "New Cairo", city: "Cairo", notes: "x" });
    await Catalogue.saveProject(h.pool, admin, { id, name: "Old Proj", district: "Obour", city: "Qalyubia" });
    expect((await h.query("SELECT district, city FROM projects WHERE id = $1", [id]))[0]).toEqual({ district: "Obour", city: "Qalyubia" });
  });

  test("P7-18: a bad amount among several saves nothing", async () => {
    const admin = await row("admin");
    const bad = await Sources.saveSpend(h.pool, admin, { month: "2026-10", spend: { Facebook: "1000", Google: "12abc" } });
    expect(bad).toMatchObject({ error: "amount", source: "Google" });
    expect((await h.query("SELECT count(*)::int AS n FROM ad_spend"))[0].n).toBe(0);
    expect(await Sources.saveSpend(h.pool, admin, { month: "2026-10", spend: { Facebook: "1000", Google: "2,500" } })).toEqual({ ok: true, saved: 2 });
  });

  test("P7-19: win/loss API answers 422 for a bad or over-long range, 200 for a good one", async () => {
    const { broker } = await signIn(h, "admin");
    const api = require("supertest")(h.app.app);
    const code = await require("../../lib/webAuth").issueLoginCode(h.pool, { id: broker.id, agency_id: broker.agency_id });
    const { body: { token } } = await api.post("/api/v1/auth/code/verify").send({ phone: broker.phone, code });
    const get = (q) => api.get("/api/v1/insights/winloss").query(q).set("Authorization", "Bearer " + token);
    expect((await get({ from: "2026-13-40", to: "2026-12-01" })).status).toBe(422);
    expect((await get({ from: "2024-01-01", to: "2026-12-01" })).status).toBe(422);
    expect((await get({ from: "2026-11-01", to: "2026-11-30" })).status).toBe(200);
  });
});
