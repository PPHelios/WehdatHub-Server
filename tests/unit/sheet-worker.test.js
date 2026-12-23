// Reading a workbook in the worker thread gives the same rows and error codes as reading it in place.
const ExcelJS = require("exceljs");

afterEach(() => { delete process.env.EXCEL_WORKER; });

const load = (worker) => {
  process.env.EXCEL_WORKER = String(worker);
  let Sheets;
  jest.isolateModules(() => { Sheets = require("../../lib/sheets"); });
  return Sheets;
};

test("same rows and tabs from the worker", async () => {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet("A").addRows([["Phone", "Name"], ["01000000000", "x"], [], ["01111111111", new Date("2026-01-02T00:00:00Z")]]);
  const buffer = Buffer.from(await wb.xlsx.writeBuffer());
  const here = load(false);
  const off = load(true);
  expect(await off.xlsxRows(buffer)).toEqual(await here.xlsxRows(buffer));
  expect(await off.xlsxSheets(buffer)).toEqual(await here.xlsxSheets(buffer));
}, 30000);

test("an unreadable file keeps its error code", async () => {
  await expect(load(true).xlsxRows(Buffer.from("not a workbook"))).rejects.toMatchObject({ code: "NOT_XLSX" });
}, 30000);
