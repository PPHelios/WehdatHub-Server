// A messy cold-call upload read by the real file reader and the real import plan: every row has a known answer.
"use strict";
jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));
const { createHarness, closeHarness } = require("../harness/app");
const Sheets = require("../../lib/sheets");
const ColdCallImport = require("../../domain/coldCallImport");
const ColdCalls = require("../../services/coldCalls");
const Fx = require("../fixtures/aqar-prime/coldcalls");

jest.setTimeout(60000);
let h, manager;
beforeAll(async () => {
  h = await createHarness();
  manager = await h.seedBroker("manager");
  await h.pool.query("INSERT INTO cold_call_do_not_contact (agency_id, phone_e164) VALUES ($1, $2)", [h.AGENCY_A, Fx.DNC_PHONE]);
  await h.pool.query("INSERT INTO leads (agency_id, ref, name, phone_e164, phones, lawful_basis, stage, source) VALUES ($1, 9001, 'Known lead', $2, ARRAY[$2], 'consent', 'new', 'Call')", [h.AGENCY_A, Fx.LEAD_PHONE]);
});
afterAll(() => closeHarness());

const read = (buf) => Sheets.readTable(buf, { matcher: ColdCallImport.columnFor, minColumns: 1, noHeader: "No phone column", align: Sheets.contentAligner({ owner_phone: "phone", owner_name: "name" }, ["property_type", "area_value", "price_value", "bedrooms"]) });

async function xlsx(rows) {
  const ExcelJS = require("exceljs");
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Sheet1");
  rows.forEach((r) => ws.addRow(r));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

for (const layout of ["known", "unknown", "arabic", "none"]) {
  for (const kind of ["csv", "xlsx"]) {
    test(`${layout} headers, ${kind}: every row gets the answer it should`, async () => {
      const rows = Fx.grid(layout);
      const buf = kind === "csv" ? Buffer.from(Fx.toCsv(rows)) : await xlsx(rows);
      const table = await read(buf);
      expect(table.rows.length).toBeGreaterThanOrEqual(Fx.ROWS.length - 2); // the rows with no phone may carry only a name
      const plan = await ColdCalls.planSheet(h.pool, manager, table, { title: `Messy ${layout} ${kind}` });
      expect(plan.error).toBeUndefined();
      const byName = new Map(plan.items.map((i) => [i.name, i.kind === "ready" || i.kind === "existing_lead_flagged" ? "ready" : i.kind]));
      for (const r of Fx.ROWS) {
        if (r.expect === "no_phone") expect(byName.has(r.name)).toBe(false);
        else expect([r.name, byName.get(r.name)]).toEqual([r.name, r.expect]);
      }
      expect(plan.counts).toMatchObject({ ready: 12, invalid: 5, no_phone: 2, repeated: 1, do_not_contact: 1, existing_lead: 1 });
    });
  }
}

test("a 3,000-row file reads and plans in a few seconds: 60 bad phones, the rest ready", async () => {
  const fs = require("fs"), os = require("os"), path = require("path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aqar-up-"));
  await new Promise((resolve, reject) => require("child_process").execFile(process.execPath, [path.join(__dirname, "../../scripts/write-aqar-uploads.js"), dir], (e) => (e ? reject(e) : resolve())));
  const t0 = Date.now();
  const table = await read(fs.readFileSync(path.join(dir, "big-cold-calls.csv")));
  const plan = await ColdCalls.planSheet(h.pool, manager, table, { title: "Big" });
  expect(table.rows).toHaveLength(3000);
  expect(plan.counts).toMatchObject({ ready: 2940, invalid: 60 });
  expect(Date.now() - t0).toBeLessThan(10000);
});
