// lib/sheets.js — Reads an uploaded workbook (.xlsx, exceljs) or CSV in memory into mapped rows. The header row is
// found among the top rows by the caller's column matcher; formulas are never evaluated or kept (a cached result
// is read, a CSV cell starting with "=" stays plain text).
"use strict";

const path = require("path");
const { Worker } = require("worker_threads");
const ExcelJS = require("exceljs");
const U = require("./util");
const ZipLimit = require("./zipLimit");
const { columnFor } = require("../domain/sheetImport");
const SheetGrid = require("./sheetGrid");
const { getConfig } = require("../config");

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_ROWS = SheetGrid.MAX_TOTAL_ROWS; // the same cap the import page states
const HEADER_SCAN = 10;
// The XML of a full import (5,000 rows by 80 columns) is about 20 MB; above this a workbook is refused before it is loaded.
const MAX_UNPACKED = 50 * 1024 * 1024;

const fail = (code, message) => Object.assign(new Error(message), { code });

const cellValue = (cell) => {
  const v = cell.value;
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return v;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "object" && "formula" in v) return v.result ?? null; // formula: its value, never the formula
  if (typeof v === "object" && "result" in v) return v.result ?? null;
  return cell.text;
};

/**
 * Rows of raw values ([{ rowNumber, values: [] }], values indexed from 1) → the mapped table.
 * @param {Function} matcher - header text → column key (or null)
 * @param {number} minColumns - known columns a header row must name
 */
function mapTable(rows, { matcher = columnFor, minColumns = 3, noHeader = "No header row with known columns (code, compound, price, area, …)", align = null } = {}) {
  let headerAt = -1;
  let map = {};
  for (let i = 0; i < Math.min(HEADER_SCAN, rows.length); i++) {
    const m = {};
    rows[i].values.forEach((v, col) => {
      const key = v === null || v === undefined ? null : matcher(String(v));
      if (key && !Object.values(m).includes(key)) m[col] = key;
    });
    if (Object.keys(m).length >= minColumns) {
      headerAt = i;
      map = m;
      break;
    }
  }
  // No header the matcher knows ("Contact", "Mobile No."): when the caller can read columns by content, the first row is the
  // header if it holds no phone, otherwise the data starts at the first row.
  if (headerAt < 0 && align) {
    const guess = align(rows.slice(1), {});
    const phoneCol = Object.keys(guess).find((c) => guess[c] === "phone");
    if (phoneCol !== undefined && rows.length > 1) {
      headerAt = SheetGrid.profile([rows[0].values[phoneCol]])?.phone ? -1 : 0;
      map = headerAt === 0 ? guess : align(rows, {});
    }
  }
  if (headerAt < 0 && !(align && Object.keys(map).length)) throw fail("NO_HEADER", noHeader);
  // Columns the header did not name, read by what they hold (the units import's own content rules).
  if (align) map = { ...align(rows.slice(headerAt + 1), map), ...map };

  const headers = [];
  const unmapped = [];
  (rows[headerAt]?.values || []).forEach((v, col) => {
    const h = String(v ?? "").trim();
    if (!h) return;
    headers.push(h);
    if (!map[col]) unmapped.push(h);
  });

  const out = [];
  const skipped = []; // rows with text but nothing in a known column: reported, never dropped silently
  for (const row of rows.slice(headerAt + 1)) {
    const cells = {};
    let any = false;
    for (const [col, key] of Object.entries(map)) {
      const v = row.values[Number(col)];
      if (v !== null && v !== undefined && String(v).trim() !== "") {
        cells[key] = v;
        any = true;
      }
    }
    if (!any) {
      if (row.values.some((v, i) => i > 0 && v !== null && v !== undefined && String(v).trim() !== "")) skipped.push({ rowNumber: row.rowNumber });
      continue;
    }
    out.push({ rowNumber: row.rowNumber, cells });
    if (out.length > MAX_ROWS) throw fail("TOO_MANY_ROWS", `More than ${MAX_ROWS} rows`);
  }
  return { headers, mapped: Object.values(map), unmapped, rows: out, skipped };
}

/** The workbook, loaded only when what it unpacks to is within the limit. */
async function loadWorkbook(buffer) {
  if (!U.isValidZipBuffer(buffer)) throw fail("NOT_XLSX", "Not an .xlsx workbook");
  const wb = new ExcelJS.Workbook();
  try {
    await ZipLimit.unpackedSize(buffer, MAX_UNPACKED);
    await wb.xlsx.load(buffer);
  } catch (err) {
    if (err.code === "TOO_LARGE") throw fail("TOO_LARGE", "The workbook holds too much data");
    throw fail("NOT_XLSX", "Not an .xlsx workbook");
  }
  return wb;
}

const readQueue = U.createLimiter(1); // one workbook at a time; upload slots already bound how many can wait

/** Runs parseHere[what] in a worker thread, so reading a large workbook does not hold up other requests. */
function parseOffThread(what, buffer) {
  const { worker: useWorker, timeoutMs } = getConfig().excel;
  if (!useWorker) return parseHere[what](buffer);
  return readQueue(() => new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, "sheetWorker.js"), { workerData: { what, buffer }, resourceLimits: { maxOldGenerationSizeMb: 512 } });
    const timer = setTimeout(() => done(fail("TOO_LARGE", "The workbook holds too much data")), timeoutMs);
    const done = (err, data) => {
      clearTimeout(timer);
      worker.terminate().catch(() => {});
      if (err) reject(err);
      else resolve(data);
    };
    worker.on("message", (m) => (m.ok ? done(null, m.data) : done(fail(m.code, m.error))));
    worker.on("error", () => done(fail("TOO_LARGE", "The workbook holds too much data")));
    worker.on("exit", () => done(fail("NOT_XLSX", "Not an .xlsx workbook")));
  }));
}

/** The first sheet of an .xlsx as raw rows. */
async function xlsxRows(buffer) {
  if (!buffer || buffer.length > MAX_BYTES) throw fail("TOO_LARGE", "File is larger than 5 MB");
  return parseOffThread("rows", buffer);
}

async function parseRows(buffer) {
  const wb = await loadWorkbook(buffer);
  const sheet = wb.worksheets[0];
  if (!sheet) throw fail("NO_HEADER", "The workbook has no sheet");
  const rows = [];
  for (let r = 1; r <= sheet.rowCount; r++) {
    const values = [];
    sheet.getRow(r).eachCell({ includeEmpty: false }, (cell, col) => {
      // Header cells are matched on their text; data cells keep numbers and dates.
      values[col] = r <= HEADER_SCAN && typeof cell.value === "string" ? cell.text : cellValue(cell);
    });
    rows.push({ rowNumber: r, values });
    if (rows.length > MAX_ROWS + HEADER_SCAN + 1000) break; // blank-row padding never makes a sheet unbounded
  }
  return rows;
}

/**
 * @returns {Promise<{ headers: string[], mapped: Object, unmapped: string[], rows: [{ rowNumber, cells }], skipped: [{ rowNumber }] }>}
 * @throws {Error} code NOT_XLSX | TOO_LARGE | NO_HEADER | TOO_MANY_ROWS
 */
async function readInventorySheet(buffer) {
  return mapTable(await xlsxRows(buffer));
}

/** Bytes → text: UTF-8 (with or without a BOM), UTF-16 (Excel's "Unicode text"), else Windows-1256 (Arabic Excel's CSV). */
function decodeText(buffer) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return new TextDecoder("utf-16le").decode(buffer.subarray(2));
  if (buffer[0] === 0xfe && buffer[1] === 0xff) return new TextDecoder("utf-16be").decode(buffer.subarray(2));
  const body = buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf ? buffer.subarray(3) : buffer;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    return new TextDecoder("windows-1256").decode(body);
  }
}

/** The delimiter of the first line outside quotes: comma, semicolon (Arabic and European Excel) or tab. */
function sniffDelimiter(text) {
  const counts = { ",": 0, ";": 0, "\t": 0 };
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === "\n" || ch === "\r")) break;
    else if (!quoted && ch in counts) counts[ch]++;
  }
  const [best, n] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return n > 0 ? best : ",";
}

/** RFC 4180 rows (quotes, doubled quotes, line breaks inside quotes, CRLF). Values indexed from 1. */
function parseCsv(text, limitRows = MAX_ROWS + HEADER_SCAN + 1) {
  const delim = sniffDelimiter(text);
  const rows = [];
  let values = [null];
  let field = "";
  let quoted = false;
  let line = 1;
  let rowStart = 1;
  const endField = () => {
    values.push(field);
    field = "";
  };
  const endRow = () => {
    endField();
    if (values.some((v, i) => i > 0 && v.trim() !== "")) rows.push({ rowNumber: rowStart, values });
    values = [null];
    rowStart = line;
    if (rows.length > limitRows) throw fail("TOO_MANY_ROWS", `More than ${MAX_ROWS} rows`);
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else {
        if (ch === "\n") line++;
        field += ch;
      }
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === delim) endField();
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      line++;
      endRow();
    } else field += ch;
  }
  if (field !== "" || values.length > 1) endRow();
  return rows;
}

/**
 * A CSV upload → raw rows.
 * @throws {Error} code TOO_LARGE | NOT_TEXT | TOO_MANY_ROWS
 */
function csvRows(buffer) {
  if (!buffer || buffer.length > MAX_BYTES) throw fail("TOO_LARGE", "File is larger than 5 MB");
  const text = decodeText(buffer);
  if (/\u0000/.test(text.slice(0, 4096))) throw fail("NOT_TEXT", "Not a CSV file");
  return parseCsv(text);
}

/**
 * A lead file (.xlsx or .csv, told apart by its bytes) → the mapped table.
 * @param {Object} opts - mapTable options (matcher, minColumns, noHeader, allSheets)
 */
async function readTable(buffer, opts = {}) {
  if (!buffer || buffer.length > MAX_BYTES) throw fail("TOO_LARGE", "File is larger than 5 MB");
  const zip = buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b;
  if (!zip) {
    const rows = csvRows(buffer);
    if (!rows.length) throw fail("EMPTY_FILE", "File is empty");
    return mapTable(rows, opts);
  }
  if (!opts.allSheets) {
    const rows = await xlsxRows(buffer);
    if (!rows.length) throw fail("EMPTY_FILE", "File is empty");
    return mapTable(rows, opts);
  }
  const sheets = (await xlsxSheets(buffer)).filter((s) => !s.hidden);
  const rows = [];
  const headers = new Set();
  const mapped = new Set();
  const unmapped = new Set();
  const skipped = [];
  let matchedSheets = 0;
  for (const sheet of sheets) {
    if (!sheet.rows.length) continue;
    let table;
    try {
      table = mapTable(sheet.rows, opts);
    } catch (err) {
      if (err.code === "NO_HEADER") continue;
      throw err;
    }
    matchedSheets++;
    for (const h of table.headers) headers.add(h);
    for (const k of table.mapped) mapped.add(k);
    for (const u of table.unmapped) unmapped.add(u);
    for (const s of table.skipped) skipped.push(s);
    for (const r of table.rows) {
      rows.push(r);
      if (rows.length > MAX_ROWS) throw fail("TOO_MANY_ROWS", `More than ${MAX_ROWS} rows`);
    }
  }
  if (!matchedSheets) throw fail("NO_HEADER", opts.noHeader || "No header row with known columns");
  return { headers: [...headers], mapped: [...mapped], unmapped: [...unmapped], rows, skipped };
}

/** Every tab of a workbook as { name, rows } (rows as in xlsxRows). Used by plan reading, which reads all tabs. */
async function xlsxSheets(buffer) {
  return parseOffThread("sheets", buffer);
}

async function parseSheets(buffer) {
  const wb = await loadWorkbook(buffer);
  const out = [];
  wb.worksheets.forEach((sheet) => {
    const rows = [];
    for (let r = 1; r <= Math.min(sheet.rowCount, SheetGrid.MAX_TOTAL_ROWS + HEADER_SCAN + 1000); r++) {
      const values = [];
      sheet.getRow(r).eachCell({ includeEmpty: false }, (cell, col) => {
        values[col] = typeof cell.value === "string" ? cell.text : cellValue(cell);
      });
      rows.push({ rowNumber: r, values });
    }
    out.push({ name: sheet.name, rows, hidden: sheet.state !== "visible" });
  });
  return out;
}

const GRID_COLS = 80;
const gridCell = (c) => (typeof c === "number" ? (Number.isFinite(c) ? c : null) : typeof c === "string" ? (c.trim() === "" ? null : c.slice(0, 2000)) : null);

/** Raw rows (values indexed from 1) → the rows the browser sends: [{ n, v: [column A first] }], blank rows dropped. */
function gridRows(rows) {
  return rows.map((r) => ({ n: r.rowNumber, v: Array.from(r.values.slice(1, 1 + GRID_COLS), gridCell) })).filter((r) => r.v.some((x) => x !== null));
}

/** Every visible tab of an .xlsx as the browser's grid: [{ name, rows: [{ n, v }] }] (hidden and empty tabs skipped). */
async function xlsxGrid(buffer) {
  if (!buffer || buffer.length > MAX_BYTES) throw fail("TOO_LARGE", "File is larger than 5 MB");
  if (!U.isValidZipBuffer(buffer)) throw fail("NOT_XLSX", "Not an .xlsx workbook");
  const all = await xlsxSheets(buffer);
  const out = all.filter((t) => !t.hidden).map((t) => ({ name: t.name, rows: gridRows(t.rows) })).filter((t) => t.rows.length);
  out.hiddenTabs = all.filter((t) => t.hidden).map((t) => t.name);
  return out;
}

/** A CSV as a one-tab grid; the tab name is generic, so it is not taken for a compound. */
function csvGrid(buffer) {
  return [{ name: "Sheet1", rows: gridRows(csvRows(buffer)) }];
}

/**
 * An uploaded .xlsx or .csv (told apart by its bytes) read like the browser reads it: every visible tab as a grid, then
 * SheetGrid.buildSheet (header row, columns by content, tab name as compound, rent or sale from the name).
 * @returns {Promise<{ rows, skipped, tabs, mapped, defaults }>} the same sheet the grid route plans
 * @throws {Error} code NOT_XLSX | NOT_TEXT | TOO_LARGE | NO_TABS | NO_HEADER | TOO_MANY_ROWS | TOO_MANY_TABS
 */
async function readInventoryGrid(buffer, { filename = "" } = {}) {
  if (!buffer || buffer.length > MAX_BYTES) throw fail("TOO_LARGE", "File is larger than 5 MB");
  const zip = buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b;
  const tabs = zip ? await xlsxGrid(buffer) : csvGrid(buffer);
  const sheet = SheetGrid.buildSheet(tabs, { filename });
  // The raw tabs and the tabs left out are kept so the review can show them and re-read a tab with another column choice.
  sheet.rawTabs = tabs;
  sheet.skippedTabs = (tabs.hiddenTabs || []).map((name) => ({ name, reason: "hidden" }));
  // One tab: a row keeps its own row number in the sheet (as before), so the review's "row 4" is row 4 of the file.
  if (tabs.length === 1) for (const r of [...sheet.rows, ...sheet.skipped]) r.rowNumber = r.sheetRow;
  return sheet;
}

/**
 * A hook for mapTable({ align }): columns without a known header, recognised by their content with the units import's rules.
 * `rename` turns the units key into the caller's (owner_phone → phone); only keys in `rename`'s values or `keep` are used.
 */
function contentAligner(rename = {}, keep = []) {
  const allowed = new Set([...Object.values(rename), ...keep]);
  return (dataRows, map) => {
    const sample = dataRows.slice(0, 200);
    const cols = new Set();
    for (const r of sample) r.values.forEach((v, i) => { if (v !== null && v !== undefined && String(v).trim() !== "") cols.add(i); });
    const taken = Object.values(map).map((k) => Object.keys(rename).find((x) => rename[x] === k) || k);
    const found = SheetGrid.alignByContent(sample, [...cols].filter((c) => !(c in map)), taken);
    const out = {};
    for (const [col, key] of Object.entries(found)) if (allowed.has(rename[key] || key)) out[col] = rename[key] || key;
    // A name column and an area column both read as text: the name is the leftmost column that holds names.
    const nameKey = rename.owner_name;
    if (nameKey && allowed.has(nameKey) && !taken.includes("owner_name")) {
      for (const c of [...cols].sort((x, y) => x - y)) {
        if (c in map || out[c] === "phone" || (c in out && out[c] !== nameKey)) continue;
        if ((SheetGrid.profile(sample.map((r) => r.values[c]))?.nameish || 0) >= 0.8) {
          for (const k of Object.keys(out)) if (out[k] === nameKey) delete out[k];
          out[c] = nameKey;
          break;
        }
      }
    }
    return out;
  };
}

const parseHere = { rows: parseRows, sheets: parseSheets };

module.exports = { parseHere, contentAligner, MAX_BYTES, MAX_ROWS, readInventorySheet, readInventoryGrid, readTable, parseCsv, decodeText, mapTable, xlsxRows, xlsxSheets, xlsxGrid, csvGrid };
