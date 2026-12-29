// tests/unit/xlsx-read.test.js — The browser's workbook reader: every visible tab, one at a time, from a real .xlsx.
"use strict";

const ExcelJS = require("exceljs");
const ZipRead = require("../../web/static/zipread.js");
const XlsxRead = require("../../web/static/xlsxread.js");

async function workbook() {
  const wb = new ExcelJS.Workbook();
  const a = wb.addWorksheet("Villette");
  a.addRow(["code", "price", "note"]);
  a.addRow(["V1", 65000, "R&D <fast> \"x\""]);
  a.addRow([null, null, null]);
  a.addRow(["V2", "40k", "second"]);
  const hidden = wb.addWorksheet("Sheet103");
  hidden.addRow(["x"]);
  hidden.state = "hidden";
  wb.addWorksheet("Empty");
  const b = wb.addWorksheet("Mivida");
  b.getCell("C3").value = "far cell";
  b.getCell("A1").value = { formula: "1+1", result: 2 };
  return Buffer.from(await wb.xlsx.writeBuffer());
}

test("every visible tab with data is read; hidden and empty tabs are reported, not read", async () => {
  const zip = await ZipRead.open(new Blob([await workbook()]));
  const seen = [];
  const out = await XlsxRead.readWorkbook(zip, { onProgress: (p) => seen.push(p) });
  expect(out.tabs.map((t) => t.name)).toEqual(["Villette", "Mivida"]);
  expect(out.skipped).toEqual([{ name: "Sheet103", reason: "hidden" }, { name: "Empty", reason: "empty" }]);
  // Progress counts rows across the whole workbook: it never goes back, and ends with every row read.
  expect(seen.length).toBeGreaterThan(1);
  const rowsDone = seen.map((p) => p.rowsDone);
  expect([...rowsDone].sort((a, b) => a - b)).toEqual(rowsDone);
  const last = seen[seen.length - 1];
  expect(last.rowsDone).toBe(last.rowsTotal);
  expect(last.tabsDone).toBe(last.tabsTotal);
});

test("cells keep their column and row, text is decoded, numbers stay numbers, blank rows are dropped, formulas give their result", async () => {
  const out = await XlsxRead.readWorkbook(await ZipRead.open(new Blob([await workbook()])));
  const villette = out.tabs[0].rows;
  expect(villette.map((r) => r.n)).toEqual([1, 2, 4]);
  expect(villette[1].v).toEqual(["V1", 65000, 'R&D <fast> "x"']);
  expect(villette[2].v[1]).toBe("40k");
  const mivida = out.tabs[1].rows;
  expect(mivida[0]).toEqual({ n: 1, v: [2] });
  expect(mivida[1]).toEqual({ n: 3, v: [null, null, "far cell"] });
});

test("something that is not a workbook is refused", async () => {
  const wb = new ExcelJS.Workbook();
  await expect(XlsxRead.readWorkbook({ entries: [], text: async () => "" })).rejects.toMatchObject({ code: "NOT_XLSX" });
  expect(wb).toBeTruthy();
});

test("a vertical merge is filled down on rows that have data; horizontal merges are left alone", async () => {
  const wb = new ExcelJS.Workbook();
  const s = wb.addWorksheet("Merged");
  s.addRow(["compound", "code", "price"]);
  s.addRow(["Hyde Park", "A1", 1]);
  s.addRow([null, "A2", 2]);
  s.addRow([null, "A3", 3]);
  s.mergeCells("A2:A4");
  s.addRow(["Title across", null, null]);
  s.mergeCells("A5:C5");
  const out = await XlsxRead.readWorkbook(await ZipRead.open(new Blob([Buffer.from(await wb.xlsx.writeBuffer())])));
  expect(out.tabs[0].rows.map((r) => r.v[0])).toEqual(["compound", "Hyde Park", "Hyde Park", "Hyde Park", "Title across"]);
  expect(out.tabs[0].rows[4].v).toEqual(["Title across"]);
});

test("a label merged down from a header that is not on row 1 is not copied into the data rows", async () => {
  const wb = new ExcelJS.Workbook();
  const s = wb.addWorksheet("Offset");
  s.addRow(["Hyde Park inventory"]);
  s.addRow([null]);
  s.addRow(["code", "compound", "price"]);
  s.addRow(["A1", null, 1]);
  s.addRow(["A2", null, 2]);
  s.addRow(["A3", null, 3]);
  s.mergeCells("B3:B5");
  const out = await XlsxRead.readWorkbook(await ZipRead.open(new Blob([Buffer.from(await wb.xlsx.writeBuffer())])));
  const rows = out.tabs[0].rows;
  expect(rows.map((r) => r.v[0])).toEqual(["Hyde Park inventory", "code", "A1", "A2", "A3"]);
  expect(rows[2].v[1] ?? null).toBeNull();
  expect(rows[3].v[1] ?? null).toBeNull();
});

test("progress follows the bytes of the tabs (known from the zip directory) and ends complete", async () => {
  const zip = await ZipRead.open(new Blob([await workbook()]));
  const events = [];
  await XlsxRead.readWorkbook(zip, { onProgress: (p) => events.push(p) });
  const bytes = events.map((p) => p.bytesDone);
  expect([...bytes].sort((a, b) => a - b)).toEqual(bytes);
  expect(events[0].bytesTotal).toBeGreaterThan(0);
  expect(events[events.length - 1].bytesDone).toBe(events[0].bytesTotal);
});

test("more than 30000 non-empty rows in one tab throws TOO_LARGE instead of truncating silently", () => {
  const rowsXml = Array.from({ length: 30001 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${i + 1}</v></c></row>`).join("");
  const xml = `<worksheet><sheetData>${rowsXml}</sheetData></worksheet>`;
  expect(() => XlsxRead.parseSheet(xml, [])).toThrow(expect.objectContaining({ code: "TOO_LARGE" }));
});

test("non-empty cell beyond column 80 sets colsCut flag so the user can be warned", () => {
  const xml = `<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c><c r="CC1"><v>99</v></c></row></sheetData></worksheet>`;
  const rows = XlsxRead.parseSheet(xml, []);
  expect(rows).toHaveLength(1);
  expect(rows.colsCut).toBe(true);
});

test("numeric currency-formatted cells keep $ or € while unstyled cells stay plain numbers", async () => {
  const wb = new ExcelJS.Workbook();
  const s = wb.addWorksheet("Currencies");
  s.addRow(["code", "price", "area"]);
  const r1 = s.addRow(["U1", 1500, 160]);
  r1.getCell(2).numFmt = '#,##0"$"';
  const r2 = s.addRow(["U2", 2200, 210]);
  r2.getCell(2).numFmt = '#,##0"€"';
  const out = await XlsxRead.readWorkbook(await ZipRead.open(new Blob([Buffer.from(await wb.xlsx.writeBuffer())])));
  expect(out.tabs[0].rows[1].v).toEqual(["U1", "1500$", 160]);
  expect(out.tabs[0].rows[2].v).toEqual(["U2", "2200€", 210]);

  // Built-in USD format (id 5) on style 0 must not leak onto unstyled numeric cells (no s attribute).
  const xml = `<worksheet><sheetData><row r="1"><c r="A1" s="0"><v>1200</v></c><c r="B1"><v>160</v></c></row></sheetData></worksheet>`;
  const styles = new Map([[0, "$"]]);
  const parsed = XlsxRead.parseSheet(xml, [], undefined, styles);
  expect(parsed[0].v).toEqual(["1200$", 160]);
});

test("SheetImport and SheetGrid handle bilingual frequency, phone typos, Arabic garden type, empty phone yield, and headerless banners", () => {
  const SheetImport = require("../../domain/sheetImport");
  const SheetGrid = require("../../lib/sheetGrid");

  expect(SheetImport.columnFor("Frequency / نظام القسط")).toBe("payment_frequency");
  expect(SheetImport.columnFor("phone numper")).toBe("owner_phone");
  expect(SheetImport.propertyType("شقة بحديقة")).toBe("apartment");

  // Empty "number" column yields to adjacent unmapped phone column.
  const yielded = SheetGrid.buildSheet([{
    name: "Hyde Park",
    rows: [
      { n: 1, v: ["name", "number", "phone numper", "unit type", "price", "area"] },
      { n: 2, v: ["Ali", "", "01012345678", "apartment", "50k", 160] },
      { n: 3, v: ["Mona", "", "01122334455", "apartment", "60k", 180] }
    ]
  }], { filename: "RENT.xlsx" });
  expect(yielded.rows.map((r) => r.cells.owner_phone)).toEqual(["01012345678", "01122334455"]);

  // Corrupted phone header (no owner_phone in map) still recovers phones by content.
  const corrupted = SheetGrid.buildSheet([{
    name: "Porto New Cairo",
    rows: [
      { n: 1, v: ["faten soliman", "1029244950", "unit type", "price", "area"] },
      { n: 2, v: ["Ali", "1222183198", "duplex", "45k", 202] },
      { n: 3, v: ["Mona", "1222326503", "apartment", "15k", 143] }
    ]
  }], { filename: "RENT.xlsx" });
  expect(corrupted.rows.map((r) => r.cells.owner_phone)).toEqual(["1222183198", "1222326503"]);

  // Single-cell title banner at top of headerless tab is skipped.
  const banner = SheetGrid.buildSheet([{
    name: "Rent Inventory",
    rows: [
      { n: 1, v: ["Company Inventory 2026"] },
      { n: 2, v: ["NL-1", "Apartment", "165 sqm", "3 bedrooms / 2 bathrooms", "55k", "01012340001"] },
      { n: 3, v: ["NL-2", "Townhouse", "270m", "4 bedrooms / 4 bathrooms", "120k", "01012340002"] }
    ]
  }], { filename: "RENT.xlsx" });
  expect(banner.rows).toHaveLength(2);
  expect(banner.mapped).toContain("details_text");
});
