// lib/peopleGrid.js — Shared multi-tab browser-grid mapper for Cold Calling and Lead Import.
// Modeled on lib/sheetGrid.js: header scan + content-based profiling (Arabic-Indic digits supported) + column overrides.
"use strict";

const Phone = require("../domain/phone");
const LeadImport = require("../domain/leadImport");
const ColdCallImport = require("../domain/coldCallImport");
const { toAsciiDigits } = require("../domain/read/numbers");

const MAX_TOTAL_ROWS = 5000;
const MAX_RAW_ROWS = 30000;
const MAX_TABS = 60;
const MAX_COLS = 80;
const HEADER_SCAN = 10;
const SAMPLE = 200;

const fail = (code, message) => Object.assign(new Error(message), { code });
const EMPTY = new Set(["", "-", "—", "n/a", "na", "null", "none", "لا يوجد"]);
const blank = (v) => v === null || v === undefined || !/[\p{L}\p{N}]/u.test(String(v)) || EMPTY.has(String(v).trim().toLowerCase());
const text = (v) => String(v ?? "").trim();

function matcherFor(mode) {
  return mode === "cold_calls" ? ColdCallImport.columnFor : LeadImport.columnFor;
}

/** Validates raw tabs sent from browser xlsxread.js; throws NO_TABS | TOO_MANY_TABS | TOO_MANY_ROWS. */
function validateTabsPayload(tabsIn) {
  if (!Array.isArray(tabsIn) || !tabsIn.length) throw fail("NO_TABS", "The workbook has no tab with data");
  if (tabsIn.length > MAX_TABS) throw fail("TOO_MANY_TABS", `More than ${MAX_TABS} tabs`);
  let rawRows = 0;
  const tabs = [];
  for (const t of tabsIn) {
    const rows = [];
    for (const r of Array.isArray(t?.rows) ? t.rows : []) {
      if (!Array.isArray(r?.v) || !Number.isInteger(r.n) || r.n < 1) continue;
      if (++rawRows > MAX_RAW_ROWS) throw fail("TOO_MANY_ROWS", `More than ${MAX_RAW_ROWS} rows`);
      rows.push({ n: r.n, v: r.v.slice(0, MAX_COLS).map((c) => (typeof c === "number" && Number.isFinite(c) ? c : typeof c === "string" ? c.slice(0, 2000) : null)) });
    }
    tabs.push({ name: String(t?.name ?? "").slice(0, 80), rows });
  }
  return tabs;
}

/** Finds header row among top HEADER_SCAN rows (at least 2 known columns, or 1 phone column). */
function findHeader(rows, matcher) {
  let best = null;
  for (let i = 0; i < Math.min(HEADER_SCAN, rows.length); i++) {
    const map = {};
    rows[i].values.forEach((v, col) => {
      const key = blank(v) ? null : matcher(String(v));
      if (key && !Object.values(map).includes(key)) map[col] = key;
    });
    const keys = Object.values(map);
    const n = keys.length;
    const valid = n >= 2 || (n === 1 && keys[0] === "phone");
    if (valid && (!best || n > best.n)) best = { at: i, map, n };
  }
  return best ? { at: best.at, map: best.map } : null;
}

/** Checks if a raw cell holds at least one valid normalized phone number. */
function looksLikePhone(v) {
  if (blank(v)) return false;
  const raw = typeof v === "number" ? String(v) : text(v);
  const first = raw.split(/\s*[,،;/|\n]\s*|\s+(?:or|او|أو)\s+/i)[0];
  return Boolean(Phone.toE164(String(first || "").replace(/^\s*p:/i, "")));
}

function profile(values) {
  const v = values.filter((x) => !blank(x)).slice(0, SAMPLE);
  const n = v.length;
  if (!n) return null;
  const share = (fn) => v.filter(fn).length / n;
  const s = (x) => toAsciiDigits(text(x));
  return {
    n,
    phone: share(looksLikePhone),
    long: share((x) => !looksLikePhone(x) && s(x).length > 25),
    nameish: share((x) => !looksLikePhone(x) && /^[A-Za-z\u0600-\u06FF][A-Za-z\u0600-\u06FF .'/-]{1,40}$/.test(s(x)))
  };
}

function alignByContent(rows, columns, taken, mode) {
  const map = {};
  const used = new Set(taken);
  const profiles = columns.map((col) => ({ col, p: profile(rows.map((r) => r.values[col])) })).filter((x) => x.p && x.p.n >= 1);
  const kinds = [
    ["phone", "phone", 0.5],
    ["phone2", "phone", 0.5],
    ["name", "nameish", 0.5],
    [mode === "cold_calls" ? "area_or_compound" : "notes", "long", 0.4]
  ];
  for (const [key, kind, min] of kinds) {
    if (used.has(key)) continue;
    const best = profiles
      .filter((x) => !(x.col in map) && x.p[kind] >= min)
      .sort((a, b) => b.p[kind] - a.p[kind] || a.col - b.col)[0];
    if (best) {
      map[best.col] = key;
      used.add(key);
    }
  }
  // Any remaining non-phone short column when name is taken -> notes/area_or_compound
  const fallbackKey = mode === "cold_calls" ? "area_or_compound" : "notes";
  if (!used.has(fallbackKey)) {
    const rest = profiles.find((x) => !(x.col in map) && x.p.phone < 0.3);
    if (rest) map[rest.col] = fallbackKey;
  }
  return map;
}

function readTab(tab, { mode = "leads", override = null } = {}) {
  const rows = tab.rows.map((r) => ({ rowNumber: r.n, values: [null, ...r.v.slice(0, MAX_COLS)] }));
  const info = { name: tab.name, mode: "none", rows: 0, mapped: [], ignored: [], cols: [] };
  if (!rows.length) return { rows: [], info: { ...info, reason: "empty" } };

  const matcher = matcherFor(mode);
  const header = findHeader(rows, matcher);
  const map = header ? { ...header.map } : {};
  const forced = new Set();
  for (const [col, key] of Object.entries(override || {})) {
    const c = Number(col);
    if (!Number.isInteger(c) || c < 1) continue;
    forced.add(c);
    for (const other of Object.keys(map)) if (map[other] === key && Number(other) !== c) delete map[other];
    if (key) map[c] = key;
    else delete map[c];
  }

  let dataFrom = header ? header.at + 1 : 0;
  const width = Math.max(...rows.map((r) => r.values.length));
  const dataRows = rows.slice(dataFrom);

  // If the header-mapped phone column is empty/non-phone and wasn't explicitly forced, release it so content profiling can recover the real column.
  if (header) {
    const phoneEntry = Object.entries(map).find(([, key]) => key === "phone");
    if (phoneEntry) {
      const phoneCol = Number(phoneEntry[0]);
      if (!forced.has(phoneCol)) {
        const p = profile(dataRows.map((r) => r.values[phoneCol]));
        if (!p || p.phone < 0.2) delete map[phoneCol];
      }
    }
  }

  const unmapped = [];
  for (let c = 1; c < width; c++) {
    if (c in map || forced.has(c)) continue;
    const h = header ? rows[header.at].values[c] : null;
    if (blank(h)) unmapped.push(c);
    else info.ignored.push(text(h));
  }

  const aligned = alignByContent(dataRows, unmapped, Object.values(map), mode);
  if (Object.keys(aligned).length) Object.assign(map, aligned);

  // Fallback for corrupted/unrecognized phone headers (e.g. a phone number pasted into the header row).
  if (!Object.values(map).includes("phone")) {
    const candidates = [];
    for (let c = 1; c < width; c++) {
      if (c in map || forced.has(c)) continue;
      const p = profile(dataRows.map((r) => r.values[c]));
      if (p && p.n >= 1 && p.phone >= 0.7) candidates.push({ col: c, share: p.phone });
    }
    const best = candidates.sort((a, b) => b.share - a.share || a.col - b.col)[0];
    if (best) {
      map[best.col] = "phone";
      const hText = header ? text(rows[header.at].values[best.col]) : "";
      if (hText) {
        const idx = info.ignored.indexOf(hText);
        if (idx >= 0) info.ignored.splice(idx, 1);
      }
      aligned[best.col] = "phone";
    }
  }

  if (header) {
    info.mode = Object.keys(aligned).length ? "headers+content" : "headers";
  } else if (Object.keys(override || {}).length) {
    info.mode = Object.keys(aligned).length ? "content+override" : "override";
  } else {
    info.mode = Object.keys(aligned).length ? "content" : "none";
  }

  if (!Object.values(map).includes("phone") && !Object.values(map).includes("phone2")) {
    return { rows: [], info: { ...info, mode: "none", reason: "no_columns" } };
  }
  if (!header) dataFrom = 0;

  info.mapped = Object.values(map);
  for (let c = 1; c < width && info.cols.length < MAX_COLS; c++) {
    const h = header ? text(rows[header.at].values[c]).slice(0, 40) : "";
    if (h || map[c] || rows.some((r) => !blank(r.values[c]))) info.cols.push({ c, h, k: map[c] || null });
  }

  const out = [];
  for (const row of rows.slice(dataFrom)) {
    const cells = {};
    for (const [col, key] of Object.entries(map)) {
      const v = row.values[Number(col)];
      if (!blank(v)) cells[key] = typeof v === "string" ? v.trim() : v;
    }
    if (!Object.keys(cells).length) continue;
    out.push({ sheetRow: row.rowNumber, tab: tab.name, cells });
  }
  info.rows = out.length;
  return { rows: out, info };
}

/**
 * Tabs of grids → { rows: [{ rowNumber, sheetRow, tab, cells }], tabs, mapped }.
 * Throws NO_TABS | TOO_MANY_TABS | TOO_MANY_ROWS | NO_HEADER.
 */
function buildSheet(tabs, { mode = "leads", filename = "", overrides = null } = {}) {
  if (!Array.isArray(tabs) || !tabs.length) throw fail("NO_TABS", "The workbook has no tab with data");
  if (tabs.length > MAX_TABS) throw fail("TOO_MANY_TABS", `More than ${MAX_TABS} tabs`);
  void filename;
  const rows = [];
  const infos = [];
  let seq = 0;
  for (const tab of tabs) {
    const name = text(tab.name).slice(0, 80);
    const r = readTab(
      { name, rows: Array.isArray(tab.rows) ? tab.rows : [] },
      { mode, override: overrides ? overrides[name] || null : null }
    );
    infos.push(r.info);
    for (const x of r.rows) {
      if (++seq > MAX_TOTAL_ROWS) throw fail("TOO_MANY_ROWS", `More than ${MAX_TOTAL_ROWS} rows`);
      rows.push({ rowNumber: seq, ...x });
    }
  }
  if (!rows.length) throw fail("NO_HEADER", "No phone column found");
  const mapped = [...new Set(infos.flatMap((i) => i.mapped))];
  return { rows, tabs: infos, mapped };
}

module.exports = {
  validateTabsPayload,
  findHeader,
  alignByContent,
  readTab,
  buildSheet,
  MAX_TOTAL_ROWS,
  MAX_RAW_ROWS,
  MAX_TABS
};
