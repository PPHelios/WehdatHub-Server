// web/static/xlsxread.js — Reads every tab of an .xlsx in the browser, one tab at a time, so the server never loads the
// workbook (a 4 MB workbook with 30 tabs is hundreds of MB inside a spreadsheet library). Built on zipread.js: it
// reads workbook.xml, the shared strings and each sheet's XML in turn, and returns plain grids of values.
// Also loads in Node (tests).
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.XlsxRead = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const MAX_COLS = 80;
  const MAX_ROWS_PER_TAB = 30000; // the whole-file cap below; a bigger tab is cut short here
  const PART_ROWS = 5000; // rows per import sent to the server: lib/sheetGrid.js MAX_TOTAL_ROWS
  const FILE_ROWS = 30000; // rows in the whole file: the grid route refuses more
  const FILE_TABS = 60; // tabs in the whole file: lib/sheetGrid.js MAX_TABS
  const MAX_MERGE_ROWS = 2000;
  const MAX_SHEET_BYTES = 80 * 1024 * 1024; // uncompressed XML of one tab
  const fail = (code, message) => Object.assign(new Error(message), { code });

  const decode = (s) =>
    s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (m, e) => {
      if (e[0] === "#") {
        const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : "";
      }
      return { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[e];
    });

  const attr = (tag, name) => {
    const m = new RegExp("\\b" + name + '="([^"]*)"').exec(tag);
    return m ? decode(m[1]) : null;
  };

  /** All the <t> text of a string item, without phonetic runs. */
  function textOf(xml) {
    const body = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "");
    let out = "";
    const re = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let m;
    while ((m = re.exec(body))) out += decode(m[1]);
    return out;
  }

  function sharedStrings(xml) {
    const out = [];
    const re = /<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g;
    let m;
    while ((m = re.exec(xml))) out.push(m[1] ? textOf(m[1]) : "");
    return out;
  }

  const colIndex = (letters) => {
    let n = 0;
    for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
    return n - 1;
  };

  /** Maps cell style index (s="…") → "$" or "€" when its Excel number format marks dollars or euros. */
  const BUILTIN_USD = new Set(["5", "6", "7", "8"]);
  function currencyStyles(xml) {
    const out = new Map();
    if (!xml) return out;
    const custom = new Map();
    for (const m of xml.matchAll(/<numFmt\b[^>]*>/g)) {
      const id = attr(m[0], "numFmtId");
      const code = attr(m[0], "formatCode") || "";
      if (id !== null) custom.set(id, code);
    }
    const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml);
    if (!xfs) return out;
    let i = 0;
    for (const m of xfs[1].matchAll(/<xf\b[^>]*>/g)) {
      const id = attr(m[0], "numFmtId");
      const code = (id !== null && custom.get(id)) || "";
      // Strip bracket tokens like [$-409] so locale tags don't trigger a false dollar match.
      const clean = code.replace(/\[[^\]]*\]/g, "");
      if ((id !== null && BUILTIN_USD.has(id)) || clean.includes("$") || /\bUSD\b/i.test(clean)) out.set(i, "$");
      else if (clean.includes("€") || /\bEUR\b/i.test(clean)) out.set(i, "€");
      i++;
    }
    return out;
  }

  /** One sheet's XML → the rows that have values: [{ n: sheet row number, v: [value | null, …] }] (column A first). */
  function parseSheet(xml, shared, onRow, currencies) {
    const rows = [];
    let colsCut = false;
    const rowRe = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
    let rm;
    let seq = 0;
    while ((rm = rowRe.exec(xml))) {
      seq++;
      if (onRow && seq % 100 === 0) onRow(seq, rowRe.lastIndex / xml.length);
      if (!rm[2]) continue;
      const rAttr = /\br="(\d+)"/.exec(rm[1]);
      const n = rAttr ? Number(rAttr[1]) : seq;
      const v = [];
      let any = false;
      const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
      let cm;
      while ((cm = cellRe.exec(rm[2]))) {
        if (!cm[2]) continue;
        const ref = /\br="([A-Z]+)\d+"/.exec(cm[1]);
        if (!ref) continue;
        const col = colIndex(ref[1]);
        if (col >= MAX_COLS) {
          if (/<v>[\s\S]*?\S[\s\S]*?<\/v>|<t\b[^>]*>[\s\S]*?\S[\s\S]*?<\/t>/.test(cm[2])) colsCut = true;
          continue;
        }
        const type = (/\bt="(\w+)"/.exec(cm[1]) || [])[1] || "n";
        let val = null;
        if (type === "inlineStr") val = textOf(cm[2]);
        else {
          const vm = /<v>([\s\S]*?)<\/v>/.exec(cm[2]);
          if (!vm) continue;
          const raw = decode(vm[1]);
          if (type === "s") val = shared[Number(raw)] ?? null;
          else if (type === "str") val = raw;
          else if (type === "b") val = raw === "1" ? "TRUE" : "FALSE";
          else if (type === "e") val = null;
          else {
            const num = Number(raw);
            const sAttr = attr(cm[1], "s");
            const cur = currencies && sAttr !== null && Number.isFinite(num) ? currencies.get(Number(sAttr)) : null;
            val = Number.isFinite(num) ? (cur ? `${num}${cur}` : num) : raw;
          }
        }
        if (val === null || val === undefined || (typeof val === "string" && val.trim() === "")) continue;
        v[col] = val;
        any = true;
      }
      if (any) {
        if (rows.length >= MAX_ROWS_PER_TAB) throw fail("TOO_LARGE", "The file is too large");
        rows.push({ n, v: Array.from(v, (x) => (x === undefined ? null : x)) });
      }
    }
    fillMergedDown(xml, rows);
    onRow?.(seq, 1);
    if (colsCut) Object.defineProperty(rows, "colsCut", { value: true });
    return rows;
  }

  /**
   * A vertical merge (<mergeCell ref="A2:A9"/>) holds its value only in the top cell: copy it into the cells below, on rows
   * that have other data (a merged block never invents a row). Horizontal merges and merges starting on or above the header row
   * (the row among the first 10 with the most text cells) are left alone: a label merged down from the header is not data.
   */
  function fillMergedDown(xml, rows) {
    if (!rows.length || xml.indexOf("<mergeCell") < 0) return;
    const byN = new Map(rows.map((r) => [r.n, r]));
    let header = 0;
    let most = 0;
    for (const r of rows.slice(0, 10)) {
      const n = r.v.filter((x) => typeof x === "string").length;
      if (n > most) {
        most = n;
        header = r.n;
      }
    }
    const re = /<mergeCell\b[^>]*?\bref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/g;
    let m;
    while ((m = re.exec(xml))) {
      const col = colIndex(m[1]);
      const top = Number(m[2]);
      if (col !== colIndex(m[3]) || col >= MAX_COLS || top < 2 || top <= header) continue;
      const val = byN.get(top)?.v[col];
      if (val === null || val === undefined) continue;
      for (let n = top + 1; n <= Math.min(Number(m[4]), top + MAX_MERGE_ROWS); n++) {
        const row = byN.get(n);
        if (!row) continue;
        while (row.v.length < col) row.v.push(null);
        if (row.v[col] === null || row.v[col] === undefined) row.v[col] = val;
      }
    }
  }

  const norm = (target, base) => {
    const t = target.replace(/^\//, "");
    return t.startsWith("xl/") ? t : base + t;
  };

  /**
   * Every visible tab of a workbook.
   * @param {{ entries, text }} zip - ZipRead.open(blob)
   * @param {{ onProgress?: (info: { tabsDone: number, tabsTotal: number, rowsDone: number, rowsTotal: number, name: string }) => void }} opts
   * @returns {Promise<{ tabs: { name: string, rows: { n: number, v: any[] }[] }[], skipped: { name: string, reason: string }[] }>}
   * @throws {Error} code NOT_XLSX
   */
  async function readWorkbook(zip, { onProgress } = {}) {
    const find = (name) => zip.entries.find((e) => e.name === name);
    const wb = find("xl/workbook.xml");
    if (!wb) throw fail("NOT_XLSX", "Not an .xlsx workbook");
    const wbXml = await zip.text(wb);
    const relsEntry = find("xl/_rels/workbook.xml.rels");
    const rels = new Map();
    if (relsEntry) for (const m of (await zip.text(relsEntry)).matchAll(/<Relationship\b[^>]*>/g)) rels.set(attr(m[0], "Id"), attr(m[0], "Target"));
    const ssEntry = find("xl/sharedStrings.xml");
    const shared = ssEntry ? sharedStrings(await zip.text(ssEntry)) : [];
    const stEntry = find("xl/styles.xml");
    const currencies = stEntry ? currencyStyles(await zip.text(stEntry)) : new Map();

    const sheets = [...wbXml.matchAll(/<sheet\b[^>]*>/g)].map((m) => ({ name: attr(m[0], "name") || "", rid: attr(m[0], "r:id"), state: attr(m[0], "state") || "visible" }));
    const skipped = [];
    // Find the tabs to read; progress is by the bytes of each tab's XML (known from the zip directory, nothing read yet).
    const plan = [];
    let bytesTotal = 0;
    for (const s of sheets) {
      if (s.state !== "visible") {
        skipped.push({ name: s.name, reason: "hidden" });
        continue;
      }
      const target = rels.get(s.rid);
      const entry = target ? find(norm(target, "xl/")) : null;
      if (!entry) {
        skipped.push({ name: s.name, reason: "missing" });
        continue;
      }
      if (entry.size > MAX_SHEET_BYTES) {
        skipped.push({ name: s.name, reason: "too_big" });
        continue;
      }
      plan.push({ name: s.name, entry });
      bytesTotal += entry.size;
    }
    // One tab at a time: read its XML, parse it, drop the string. rowsDone counts the rows read; rowsTotal is the estimate the
    // bytes read so far imply (exact at the end), so rowsDone / rowsTotal is the share of bytes read.
    const tabs = [];
    let rowsBefore = 0;
    let bytesBefore = 0;
    const report = (i, name, rowsNow, bytesNow) => {
      const rowsDone = rowsBefore + rowsNow;
      const bytesDone = bytesBefore + bytesNow;
      const rowsTotal = bytesDone > 0 ? Math.max(rowsDone, Math.ceil((rowsDone * bytesTotal) / bytesDone)) : 0;
      onProgress?.({ tabsDone: i, tabsTotal: plan.length, rowsDone, rowsTotal, bytesDone, bytesTotal, name });
    };
    for (let i = 0; i < plan.length; i++) {
      const t = plan[i];
      report(i, t.name, 0, 0);
      let xml = await zip.text(t.entry);
      let rowsInTab = 0;
      const rows = parseSheet(xml, shared, function (seq, share) {
        rowsInTab = seq;
        report(i, t.name, seq, t.entry.size * share);
      }, currencies);
      xml = null;
      rowsBefore += rowsInTab;
      bytesBefore += t.entry.size;
      if (rows.length) tabs.push(rows.colsCut ? { name: t.name, rows, colsCut: true } : { name: t.name, rows });
      else skipped.push({ name: t.name, reason: "empty" });
    }
    onProgress?.({ tabsDone: plan.length, tabsTotal: plan.length, rowsDone: rowsBefore, rowsTotal: rowsBefore, bytesDone: bytesTotal, bytesTotal, name: "" });
    return { tabs, skipped };
  }

  // Whole normalized header cells (EN + AR, incl. bilingual "Code / الكود") so property descriptions never masquerade as a header row.
  const HEADER_WORD = /^(?:code|unit\s*code|compound|project|price|asking|rent|sale|selling\s*price|monthly\s*rent|area|size|bua|sqm|m2|type|unit\s*type|property\s*type|bed|beds|bedrooms?|bath|baths|bathrooms?|floor|finish(?:ing)?|delivery|status|notes?|desc(?:ription)?|descibation|details?|deatils|owner|owner\s*name|owner\s*phone|phone|mobile|mobile\s*number|whatsapp|number|name|district|area\s*name|location|address|down|down\s*payment|payment|installments?|installment\s*years|frequency|years?|rooms?|listing|listing\s*type|purpose|furnish(?:ed|ing)?|features?|commission|remaining|paid|كود|الكود|كمبوند|الكمبوند|مشروع|المشروع|سعر|السعر|سعر\s*البيع|ايجار|إيجار|الإيجار|بيع|للبيع|للايجار|بيع\s*او\s*ايجار|مساح[ةه]|المساح[ةه]|نوع|النوع|نوع\s*الوحدة|غرف|الغرف|غرف\s*نوم|حمام|حمامات|الحمامات|دور|الدور|تشطيب|التشطيب|تسليم|التسليم|حال[ةه]|الحال[ةه]|ملاحظات|الملاحظات|وصف|الوصف|تفاصيل|التفاصيل|مالك|المالك|اسم\s*المالك|تليفون|التليفون|تليفون\s*المالك|موبايل|الموبايل|هاتف|الهاتف|واتس|واتساب|اسم|الاسم|منطق[ةه]|المنطق[ةه]|موقع|الموقع|عنوان|العنوان|مقدم|المقدم|قسط|القسط|نظام\s*القسط|سنوات\s*القسط|فرش|الفرش|مميزات|المميزات|متبقي|المتبقي|مدفوع|المدفوع)$/i;

  const isHeaderCell = (x) => {
    if (typeof x !== "string") return false;
    const clean = x.trim().replace(/[:*#]+$/g, "").replace(/\s*\([^)]*\)\s*/g, " ").replace(/\s+/g, " ").trim();
    if (!clean || clean.length > 60) return false;
    if (HEADER_WORD.test(clean)) return true;
    const parts = clean.split(/\s*\/\s*/).map((p) => p.trim()).filter(Boolean);
    return parts.length >= 2 && parts.length <= 3 && parts.every((p) => p.length <= 40 && HEADER_WORD.test(p));
  };

  /** The header row (row among the first 10 with the most exact header cells, >= 2) and rows above it; empty if none looks like a header. */
  function headerRows(rows) {
    let best = 0;
    let at = -1;
    for (let i = 0; i < Math.min(10, rows.length); i++) {
      let hits = 0;
      for (const x of rows[i].v) if (isHeaderCell(x)) hits++;
      if (hits > best) {
        best = hits;
        at = i;
      }
    }
    return best >= 2 ? rows.slice(0, at + 1) : [];
  }

  /**
   * Cuts the tabs into parts of at most PART_ROWS rows: whole tabs where they fit, a tab that does not fit starts a new part, and a
   * tab bigger than a part is cut by rows (its header rows repeated at the top of each later part, so every part reads on its own).
   * @param {{ name: string, rows: { n: number, v: any[] }[] }[]} tabs
   * @returns {{ name: string, rows: { n: number, v: any[] }[] }[][]} the parts in order; one part when the file fits
   * @throws {Error} code TOO_LARGE above FILE_ROWS rows or FILE_TABS tabs
   */
  function splitParts(tabs) {
    const total = tabs.reduce((n, t) => n + t.rows.length, 0);
    if (total > FILE_ROWS || tabs.length > FILE_TABS) throw fail("TOO_LARGE", "The file is too large");
    const parts = [];
    let cur = [];
    let room = PART_ROWS;
    const flush = () => {
      parts.push(cur);
      cur = [];
      room = PART_ROWS;
    };
    for (const tab of tabs) {
      const len = tab.rows.length;
      if (len <= room) {
        cur.push(tab);
        room -= len;
        continue;
      }
      if (cur.length && len <= PART_ROWS) {
        flush();
        cur.push(tab);
        room -= len;
        continue;
      }
      const head = headerRows(tab.rows);
      let pos = 0;
      while (pos < len) {
        if (room < head.length + 1) {
          flush();
          continue;
        }
        const lead = pos === 0 ? [] : head;
        const take = Math.min(room - lead.length, len - pos);
        cur.push({ name: tab.name, rows: lead.concat(tab.rows.slice(pos, pos + take)) });
        room -= lead.length + take;
        pos += take;
        if (pos < len) flush();
      }
    }
    if (cur.length) parts.push(cur);
    return parts;
  }

  return { readWorkbook, parseSheet, sharedStrings, splitParts, PART_ROWS };
});
