// tests/web/fix-plan-misc.test.js — FIX_PLAN 2026-12-21, items 1.1, 1.4, 1.5, 4.12, 4.14 to 4.17 and 4.19.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const ExcelJS = require("exceljs");
const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const Offers = require("../../services/projectOffers");
const ProjectRows = require("../../services/projectRows");
const LeadImport = require("../../domain/leadImport");
const { extractSourceFilter, normalize } = require("../../domain/assistantRouter");
const { failedRowsWorkbook } = require("../../lib/importFailed");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
  await h.seedBroker("manager");
});
afterAll(closeHarness);

const root = path.join(__dirname, "..", "..");
const addProject = async (notes = null) => (await h.query(
  "INSERT INTO projects (agency_id, name, notes, bedroom_options, price_from) VALUES ($1, 'Test Project', $2, '{3}', 3000000) RETURNING *",
  [h.AGENCY_A, notes]
))[0];

test("1.1 the manual ships in the Docker image", () => {
  const lines = fs.readFileSync(path.join(root, ".dockerignore"), "utf8").split(/\r?\n/);
  expect(lines).not.toContain("docs");
  expect(lines.indexOf("!docs/manual")).toBeGreaterThan(lines.indexOf("docs/*"));
});

test("1.4 guessed columns can be confirmed when the raw tabs were too big to keep", async () => {
  const { agent, csrf } = await signIn(h, "manager");
  const head = ["code", "compound", "type", "purpose", "price", "area", ""];
  const rows = [["BIG-1", "Hyde Park", "apartment", "sale", 5000000, 100, "01012345678"], ["BIG-2", "Hyde Park", "apartment", "sale", 6000000, 120, "01098765432"]];
  const r = await agent.post("/app/import/excel/grid").set("X-CSRF-Token", csrf)
    .send({ filename: "big.xlsx", tabs: [{ name: "Hyde Park", rows: [{ n: 1, v: head }, ...rows.map((v, i) => ({ n: i + 2, v }))] }] });
  await h.query("UPDATE web_imports SET payload = payload - 'grid' WHERE id = $1", [r.body.url.split("/").pop()]);
  expect((await agent.get(r.body.url)).text).toContain("data-confirm-columns");
  await agent.post(`${r.body.url}/mapping`).type("form").send({ _csrf: csrf, confirm_columns: "1" });
  expect((await agent.get(r.body.url)).text).not.toMatch(/data-needs-mapping-confirm|data-confirm-columns/);
  const applied = await agent.post(`${r.body.url}/apply`).type("form").send({ _csrf: csrf, all: "1" });
  expect(applied.headers.location).not.toMatch(/mapping=confirm/);
});

test("1.5 a second sync with the same stale project leaves one set of offers", async () => {
  const stale = await addProject("شقة 175 م سعرها = 6,200,000 مقدم 10% = 620,000 تقسيط 8 سنين");
  const count = async () => (await h.query("SELECT count(*)::int AS n FROM project_offers WHERE project_id = $1", [stale.id]))[0].n;
  expect(await Offers.syncProject(h.pool, h.AGENCY_A, stale)).toBe(true);
  const first = await count();
  expect(first).toBeGreaterThan(0);
  expect(await Offers.syncProject(h.pool, h.AGENCY_A, stale)).toBe(false);
  expect(await count()).toBe(first);
});

test("4.12 an offer with no bedroom count is found when the project lists that option", async () => {
  const p = await addProject();
  await h.query("INSERT INTO project_offers (agency_id, project_id, price) VALUES ($1, $2, 3000000)", [h.AGENCY_A, p.id]);
  const find = async (f) => {
    const { where, params } = ProjectRows.filters(f, 2);
    return h.query(`SELECT p.id FROM projects p WHERE p.agency_id = $1 AND ${where.join(" AND ")}`, [h.AGENCY_A, ...params]);
  };
  expect(await find({ bedrooms: 3, maxPrice: 4000000 })).toHaveLength(1);
  expect(await find({ bedrooms: 3, maxPrice: 2000000 })).toHaveLength(0);
  expect(await find({ bedrooms: 2, maxPrice: 4000000 })).toHaveLength(0);
});

test("4.14 a report answer from project data has Send on WhatsApp and Copy; a not-found one has neither", async () => {
  await addProject("شقة 175 م سعرها = 6,200,000 مقدم 10% = 620,000 تقسيط 8 سنين");
  const { agent, csrf } = await signIn(h, "manager");
  const ask = (q) => agent.post("/app/ask").type("form").send({ _csrf: csrf, q, mode: "primary" });
  const found = await ask("Test Project price");
  expect(found.text).toContain("data-send-whatsapp");
  expect(found.text).toContain('data-copy="self"');
  const miss = await ask("Zzzz club fee");
  expect(miss.text).toContain("data-assistant-report");
  expect(miss.text).not.toContain("data-send-whatsapp");
});

test("4.15 both names of the office visit mean Walk-in", () => {
  for (const name of ["زيارة المكتب", "زيارة الشركة"]) {
    expect(LeadImport.canonicalSource(name)).toBe("Walk-in");
    expect(extractSourceFilter(normalize(name))).toBe("Walk-in");
  }
});

test("4.16 the failed-rows file says the reason in words", async () => {
  for (const [lang, words] of [["ar", "تليفون المالك ناقص أو مش صحيح"], ["en", "Owner phone is missing or not valid"]]) {
    const { buffer } = await failedRowsWorkbook({ items: [], rows: [] }, { lang, result: { failed: [{ code: "A-1", reason: "owner_required" }] } });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer);
    const row = wb.worksheets[0].getRow(2).values;
    expect(row[row.length - 1]).toBe(words);
  }
});

test("4.17 the import reads the سبب التواصل column", () => {
  expect(LeadImport.columnFor("سبب التواصل")).toBe("lawful_basis");
});

test("4.19 manual screenshots: no identical files and no missing image", () => {
  const manual = path.join(root, "docs", "manual");
  const assets = path.join(manual, "_assets");
  const hashes = fs.readdirSync(assets).map((f) => crypto.createHash("sha256").update(fs.readFileSync(path.join(assets, f))).digest("hex"));
  expect(new Set(hashes).size).toBe(hashes.length);
  for (const f of fs.readdirSync(manual, { recursive: true }).filter((x) => String(x).endsWith(".md"))) {
    for (const [, src] of fs.readFileSync(path.join(manual, String(f)), "utf8").matchAll(/!\[[^\]]*\]\(([^)]*_assets\/[^)]+\.webp)\)/g)) {
      expect({ file: src, exists: fs.existsSync(path.resolve(manual, path.dirname(String(f)), src)) }).toEqual({ file: src, exists: true });
    }
  }
});
