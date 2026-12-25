// lib/schedulePdf.js — A client's payment schedule as a PDF (Release A, C7): the agency's name and logo, the unit, the
// plan's numbers and the dated table, the broker to call. Pages are drawn with Satori (mixed Arabic and English set word by
// word, since Satori lays text left to right), turned into JPEGs with sharp and wrapped in a minimal PDF (one image a
// page), so no PDF library is needed. Never developer contacts or internal notes: the input is the client-safe data.
"use strict";

const satori = require("satori").default || require("satori");
const sharp = require("sharp");
const { loadFont } = require("./flyerAssets");
const Tokens = require("../domain/designTokens");
const { rowLabel } = require("../domain/paymentRows");
const { disclaimer, disclaimerShort } = require("../domain/paymentOfferText");

const W = 1240;
const H = 1754; // A4 at 150 dpi
const PAD = 80;
const INNER = W - 2 * PAD;
const { ink: INK, muted: MUTED, line: LINE, soft: SOFT, card: PAPER } = Tokens.COLORS.light;

let fontsPromise = null;
function fonts() {
  if (!fontsPromise) {
    fontsPromise = Promise.all([loadFont("Cairo.ttf"), loadFont("Cairo-Bold.ttf")]).then(([regular, bold]) => [
      { name: "Cairo", data: regular, weight: 400, style: "normal" },
      { name: "Cairo", data: bold, weight: 700, style: "normal" }
    ]);
  }
  return fontsPromise;
}

// Border-box: without it a padded box grows past its width and the page's right and bottom are cut off.
const el = (type, style, children) => ({ type, props: { style: { display: "flex", boxSizing: "border-box", ...style }, ...(children !== undefined ? { children } : {}) } });
const column = (children, style = {}) => el("div", { flexDirection: "column", width: "100%", ...style }, children.filter(Boolean));

/* ---- Mixed Arabic, English and numbers. Satori only lays text left to right, so each line is set word by word: a run of
   the other direction stays together in its own order, and punctuation sits on the side the line's direction gives it. */
const ARABIC = /[\u0621-\u064A\u066E-\u06D3]/;
const LTR = /[A-Za-z0-9]/;
const LEAD = /^[([«“":،,.؛!؟]/;
const TRAIL = /[)\]»”":،,.؛!؟]$/;
const MIRROR = { "(": ")", ")": "(", "[": "]", "]": "[", "«": "»", "»": "«" };
const PAIR = { "(": ")", "[": "]", "«": "»" };
const CURRENCY = /^(EGP|USD|EUR|GBP|SAR|AED)\b/;

/** Splits the punctuation at a chunk's edges off it, keeping a bracket whose partner is inside the chunk. */
function edges(s) {
  let core = s;
  const lead = [];
  const trail = [];
  const inside = (open) => {
    const close = core.indexOf(PAIR[open], 1);
    return close > 0 && close < core.length - 1;
  };
  while (core && LEAD.test(core) && !(PAIR[core[0]] && inside(core[0]))) {
    lead.push(core[0]);
    core = core.slice(1);
  }
  while (core && TRAIL.test(core)) {
    const open = Object.keys(PAIR).find((k) => PAIR[k] === core[core.length - 1]);
    if (open && core.indexOf(open) > 0) break;
    trail.unshift(core[core.length - 1]);
    core = core.slice(0, -1);
  }
  return { lead, core, trail };
}

/** The line's words → [{ lead, core | words, trail }]: `words` is a run of the other direction. */
function segments(str, rtl) {
  // "150م" would come out reversed: digits, Latin words and Arabic letters become separate words.
  const words = str
    .replace(/([A-Za-z0-9%])([\u0621-\u064A])/g, "$1 $2")
    .replace(/([\u0621-\u064A]ـ?)([A-Za-z0-9])/g, "$1 $2")
    .split(/\s+/)
    .filter(Boolean);
  const other = (w) => (rtl ? !ARABIC.test(w) && LTR.test(w) : ARABIC.test(w));
  // Inside a run: punctuation in a right-to-left line; in a left-to-right line numbers too ("خصم 5%" is one Arabic phrase),
  // but not a phone number after a name.
  const neutral = (w) => !ARABIC.test(w) && w !== "·" && (rtl ? !LTR.test(w) : !/[A-Za-z]/.test(w) && !w.startsWith("+"));
  const out = [];
  for (let i = 0; i < words.length; i++) {
    if (!other(words[i])) {
      out.push(edges(words[i]));
      continue;
    }
    let end = i;
    // A colon closes the run: "10%: 1,187,500" is a label and its amount, not one phrase.
    for (let j = i + 1; j < words.length && !words[end].endsWith(":") && (other(words[j]) || neutral(words[j])); j++) {
      // In a right-to-left line bare numbers keep the line's order ("10% / 8 سنين", "32 × 296,875 جنيه"); they stay
      // together only after a Latin word, before a currency code, or as the groups of a phone number.
      if (rtl && !other(words[j])) continue;
      const joins = !rtl || /[A-Za-z]/.test(words.slice(i, end + 1).join(" ")) || CURRENCY.test(words[j]) || words[i].startsWith("+");
      if (!joins) break;
      end = j;
    }
    const run = edges(words.slice(i, end + 1).join(" "));
    out.push({ lead: run.lead, words: run.core, trail: run.trail });
    i = end;
  }
  return out;
}

/** One block of text across its box; aligned to the page's side (`rtl` page: right). */
function text(s, { size = 24, weight = 400, color = INK, rtl = false, style = {} } = {}) {
  const str = String(s ?? "");
  // An Arabic page runs right to left; on an English one a text that starts in Arabic (a plan or project name) does too.
  const lineRtl = rtl || ARABIC.test(str.match(/[A-Za-z\u0621-\u064A]/)?.[0] || "");
  const base = { fontSize: size, fontWeight: weight, color, fontFamily: "Cairo", lineHeight: 1.4, wordBreak: "break-word" };
  const box = { width: "100%", ...style };
  if (!lineRtl && !ARABIC.test(str)) return el("div", { ...base, ...box, justifyContent: rtl ? "flex-end" : "flex-start", textAlign: rtl ? "right" : "left" }, str);
  const gap = Math.round(size * 0.28);
  const piece = (v) => el("div", { maxWidth: "100%" }, v);
  const atom = (seg) => {
    const mark = (c) => piece(lineRtl ? MIRROR[c] || c : c);
    const body = seg.words === undefined
      ? seg.core
      : lineRtl
        ? seg.words
        : null;
    const middle = body !== null
      ? body && piece(body)
      : el("div", { flexDirection: "row-reverse", flexWrap: "wrap", columnGap: gap, maxWidth: "100%" }, segments(seg.words, true).map((x) => el("div", { flexDirection: "row-reverse" }, [...x.lead.map((c) => piece(MIRROR[c] || c)), piece(x.words ?? x.core), ...x.trail.map((c) => piece(MIRROR[c] || c))])));
    return el("div", { flexDirection: lineRtl ? "row-reverse" : "row", maxWidth: "100%" }, [...seg.lead.map(mark), middle, ...seg.trail.map(mark)].filter(Boolean));
  };
  return el(
    "div",
    { ...base, ...box, flexDirection: lineRtl ? "row-reverse" : "row", flexWrap: "wrap", columnGap: gap, justifyContent: lineRtl === rtl ? "flex-start" : "flex-end" },
    segments(str, lineRtl).map(atom)
  );
}

const money = (n, lang, currency = "EGP") => (n === null || n === undefined ? "—" : `${Math.round(Number(n)).toLocaleString("en-US")} ${currency === "EGP" && lang !== "en" ? "جنيه" : currency}`);
/** A name far longer than any real one is cut, so it can't push the page's content off the paper. */
const clip = (v, max) => {
  const chars = [...String(v ?? "")];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : chars.join("");
};
/** "2027-03-31" → "31/03/2027"; other texts stay as they are. */
const dmy = (d) => String(d || "").replace(/^(\d{4})-(\d{2})-(\d{2}).*/, "$3/$2/$1");

/* ---- The document: atoms (pieces that stay on one page), each with the table head to repeat when it starts a page. */
function kit(lang) {
  const rtl = lang !== "en";
  const dir = rtl ? "row-reverse" : "row";
  const L = (ar, en) => (rtl ? ar : en);
  const t = (s, o = {}) => text(s, { rtl, ...o });
  const gapBelow = (child, pb = 16) => column([child], { paddingBottom: pb });
  const box = (lines) => gapBelow(column(lines.map(([s, o]) => t(s, o)), { background: SOFT, padding: 20, borderRadius: 12, gap: 4 }));
  const tableRow = (cells, widths, { weight = 400, border = `1px solid ${LINE}` } = {}) =>
    el("div", { flexDirection: dir, width: "100%", borderBottom: border }, cells.map((v, i) =>
      el("div", { width: widths[i], padding: "7px 8px", flexDirection: "column" }, [t(v, { weight, size: 22 })])));
  /** Title, head and rows, then the totals row (kept with the last row). */
  const table = ({ title, names, widths, rows, total }) => {
    const head = tableRow(names, widths, { weight: 700, border: `3px solid ${INK}` });
    const again = column([title && t(`${title} (${L("تابع", "continued")})`, { weight: 700, size: 24 }), head]);
    const lines = rows.map((r) => tableRow(r, widths));
    if (total) lines.push(column([lines.pop(), gapBelow(tableRow(total, widths, { weight: 700, border: `3px solid ${INK}` }), 24)]));
    return lines.map((line, i) => (i === 0 ? { els: [title && t(title, { weight: 700, size: 28 }), head, line] } : { els: [line], head: again }));
  };
  return { rtl, dir, L, t, gapBelow, box, table };
}

/** data = { lang, agency, unit: { code, headline }, schedule, contact, today } → { atoms, repeat }. */
function scheduleDocument(data) {
  const { lang, schedule: s } = data;
  const { L, t, gapBelow, box, table } = kit(lang);
  const p = s.plan;
  const sum = p.summary;
  const m = (n) => money(n, lang, p.currency);
  const withMaintenance = !!s.totals.maintenance_scheduled;
  const rowSum = (k) => s.rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
  const maintenance = withMaintenance ? rowSum("maintenance") : Number(sum.maintenance) || 0;
  const paid = rowSum("amount") + (withMaintenance ? maintenance : 0);
  const planCurrency = p.currency || "EGP";
  const fees = p.fees.filter((f) => (f.currency || "EGP") === planCurrency).reduce((a, f) => a + f.amount, 0);
  const undated = L("الميعاد غير محدد", "Due date not set");
  const lines = [
    `${L("المقدم", "Down payment")} ${p.down_payment_pct}%: ${m(sum.down_payment)}`,
    sum.installments ? `${L("عدد الأقساط", "Installments")}: ${sum.installments} (${p.frequency_label}) × ${m(sum.installment)}` : null,
    p.discount_pct ? `${L("خصم", "Discount")} ${p.discount_pct}% · ${L("السعر بعد الخصم", "Price after discount")}: ${m(s.totals.price)}` : null,
    ...(sum.milestones || []).map((x) => `${L("دفعة", "Milestone")} ${x.pct}% ${L(`بعد ${x.months} شهر`, `after ${x.months} months`)}: ${m(x.amount)}`),
    sum.at_delivery ? `${L("دفعة الاستلام", "Payment at delivery")}: ${m(sum.at_delivery)}` : null,
    sum.maintenance ? `${L("الصيانة", "Maintenance")} ${sum.maintenance_pct}%: ${m(sum.maintenance)}${withMaintenance ? "" : ` · ${undated}`}` : null,
    ...p.fees.map((f) => `${f.label}: ${money(f.amount, lang, f.currency)} · ${undated}`)
  ].filter(Boolean);
  const grand = `${L("إجمالي المدفوع", "Total to pay")}: ${m(rowSum("amount") + maintenance + fees)}`;
  const headline = [clip(data.unit.headline, 160), `${L("كود الوحدة", "Unit code")}: ${data.unit.code}`];
  const planLine = `${L("الخطة", "Plan")}: ${p.name}`;
  const widths = withMaintenance ? [70, 190, 360, 250, 210] : [80, 220, 480, 300];
  const intro = [
    gapBelow(column([
      t(L("جدول الدفع", "Payment schedule"), { size: 46, weight: 700 }),
      t(headline[0], { size: 30 }),
      t(`${headline[1]} · ${p.discount_pct ? L("السعر بعد الخصم", "Price after discount") : L("السعر", "Price")}: ${m(s.totals.price)}`, { size: 28, weight: 700 }),
      t(planLine, { size: 28 }),
      data.today && t(L(`السعر بتاريخ ${dmy(data.today)} والمواعيد محسوبة من النهارده.`, `Price as of ${dmy(data.today)}; dates count from today.`), { size: 22, color: MUTED })
    ], { gap: 4 })),
    box([...lines.map((l) => [l, { size: 24 }]), [grand, { size: 26, weight: 700 }]])
  ];
  const rows = table({
    names: ["#", L("الميعاد", "Due"), L("البند", "Item"), L("المبلغ", "Amount"), ...(withMaintenance ? [L("الصيانة", "Maintenance")] : [])],
    widths,
    rows: s.rows.map((r) => [String(r.n || ""), dmy(r.date) || undated, r.label || rowLabel(r, lang), r.amount ? m(r.amount) : "—", ...(withMaintenance ? [r.maintenance ? m(r.maintenance) : "—"] : [])]),
    total: ["", "", L("الإجمالي", "Total"), m(paid - (withMaintenance ? maintenance : 0)), ...(withMaintenance ? [m(maintenance)] : [])]
  });
  return { atoms: [{ els: intro }, ...rows], repeat: () => [clip(data.unit.headline, 90), `${data.unit.code} · ${planLine}`] };
}

/** data = { lang, agency, unit?, title, price, currency, price_date, valid_until, options: [{ title, result }], contact, today }. */
function offerDocument(data) {
  const { lang } = data;
  const { dir, L, t, gapBelow, box, table } = kit(lang);
  const code = data.unit?.code;
  const title = clip(data.title || data.unit?.headline, 160);
  const first = data.options[0]?.result || {};
  const price = data.price ?? first.price;
  const atoms = [{
    els: [gapBelow(column([
      t(L("عرض سداد", "Payment offer"), { size: 46, weight: 700 }),
      title && t(title, { size: 30 }),
      t([code && `${L("كود الوحدة", "Unit code")}: ${code}`, `${L("السعر", "Price")}: ${money(price, lang, data.currency || first.currency)}`].filter(Boolean).join(" · "), { size: 28, weight: 700 }),
      t([data.price_date && L(`السعر بتاريخ ${dmy(data.price_date)}`, `Price as of ${dmy(data.price_date)}`), data.valid_until && L(`العرض ساري لحد ${dmy(data.valid_until)}`, `Valid until ${dmy(data.valid_until)}`)].filter(Boolean).join(" · "), { size: 22, color: MUTED })
    ], { gap: 4 }))]
  }];
  const names = data.options.map((o, i) => clip(o.title, 80) || `${L("اختيار", "Option")} ${i + 1}`);
  data.options.forEach((o, i) => {
    const r = o.result;
    const m = (n, currency) => money(n, lang, currency || r.currency);
    const lines = [
      `${L("المقدم", "Down payment")}${r.down_pct ? ` ${r.down_pct}%` : ""}: ${m(r.down)}`,
      r.installments ? `${L("عدد الأقساط", "Installments")}: ${r.installments} × ${m(r.installment)}` : null,
      r.discount ? `${L("الخصم", "Discount")}: ${m(r.discount)} · ${L("السعر بعد الخصم", "Price after discount")}: ${m(r.net)}` : null,
      r.milestones_total ? `${L("دفعات مرحلية", "Milestone payments")}: ${m(r.milestones_total)}` : null,
      r.at_delivery ? `${L("دفعة الاستلام", "Payment at delivery")}: ${m(r.at_delivery)}` : null,
      r.maintenance ? `${L("الصيانة", "Maintenance")}: ${m(r.maintenance)}` : null,
      r.fees_total ? `${L("المصاريف", "Fees")}: ${m(r.fees_total)}` : null,
      r.first12 ? `${L("أول 12 شهر", "First 12 months")}: ${m(r.first12.total)}${r.first12.missing?.length ? ` (${L("غير شامل بنود لسه غير محددة", "not counting items not yet set")})` : ""}` : null
    ].filter(Boolean);
    const years = r.by_year || [];
    const yearRows = [];
    for (let y = 0; y < years.length; y += 4) {
      yearRows.push(el("div", { flexDirection: dir, width: "100%" }, years.slice(y, y + 4).map((v) =>
        el("div", { width: INNER / 4, padding: "6px 8px", flexDirection: "column", borderBottom: `1px solid ${LINE}` }, [
          t(`${L("السنة", "Year")} ${v.year}`, { size: 20, color: MUTED }),
          t(m(v.total), { size: 22, weight: 700 })
        ]))));
    }
    const summary = [t(names[i], { size: 34, weight: 700 }), box([...lines.map((l) => [l, { size: 24 }]), [`${L("إجمالي المدفوع", "Total to pay")}: ${m(r.grand_total)}`, { size: 26, weight: 700 }]])];
    if (yearRows.length) summary.push(t(L("التكلفة حسب السنة", "Cost by year"), { size: 26, weight: 700 }), gapBelow(column(yearRows)));
    atoms.push({ els: summary, option: i });
    const rows = table({
      title: `${L("مواعيد الدفع", "Payment dates")}: ${names[i]}`,
      names: [L("الميعاد", "Due"), L("البند", "Item"), L("المبلغ", "Amount")],
      widths: [240, 540, 300],
      rows: r.rows.map((row) => [
        row.date ? dmy(row.date) : row.kind === "delivery" || row.kind === "maintenance" || row.kind === "balance" ? L("عند الاستلام", "At delivery") : L("الميعاد غير محدد", "Date not set"),
        rowLabel(row, lang),
        m(row.amount, row.currency)
      ]),
      total: ["", L("الإجمالي", "Total"), m(r.grand_total)]
    });
    atoms.push(...rows.map((a) => ({ ...a, option: i })));
  });
  return { atoms, repeat: (i) => [clip(title, 90), [code, names[i]].filter(Boolean).join(" · ")] };
}

/** The frame of page `n` of `total`: agency and date on top; contact, disclaimer and page number at the foot. */
function frame(data, body, n, total, repeat) {
  const { lang } = data;
  const { dir, L, t, gapBelow } = kit(lang);
  const logo = data.agency?.logo;
  const header = gapBelow(column([
    el("div", { flexDirection: dir, alignItems: "center", justifyContent: "space-between", width: "100%", gap: 24 }, [
      logo ? { type: "img", props: { src: logo, width: 100, height: 100, style: { width: 100, height: 100, objectFit: "contain" } } } : null,
      el("div", { width: INNER - 204 - (logo ? 124 : 0), flexDirection: "column" }, [t(clip(data.agency?.name, 80), { size: 36, weight: 700 })]),
      el("div", { width: 180, flexDirection: "column" }, [text(dmy(data.today), { size: 22, color: MUTED, rtl: lang === "en" })])
    ].filter(Boolean)),
    ...(repeat || []).filter(Boolean).map((line) => t(line, { size: 24, weight: 700 }))
  ], { borderBottom: `2px solid ${LINE}`, paddingBottom: 12, gap: 8 }), 20);
  const c = data.contact;
  const footer = column([
    c && t(`${L("للتواصل", "Contact")}: ${clip(c.name, 60)} ${c.phone || ""}`, { size: 26, weight: 700 }),
    t(n === 1 ? disclaimer(lang) : disclaimerShort(lang), { size: n === 1 ? 22 : 20, color: MUTED }),
    text(`${n} / ${total}`, { size: 20, color: MUTED })
  ], { borderTop: `2px solid ${LINE}`, paddingTop: 12, gap: 4 });
  return { header, body, footer };
}

const page = ({ header, body, footer }) =>
  // Nothing shrinks: a block that does not fit would show in the bottom margin instead of drawing over another.
  el("div", { flexDirection: "column", width: W, height: H, padding: PAD, background: PAPER }, [header, column(body, { flexGrow: 1, flexShrink: 0 }), footer]);

const documentOf = (data) => (data.options ? offerDocument(data) : scheduleDocument(data));

/** A rough height of a block, for reading the pages without drawing them (renderPages measures the real one). */
const estimate = (node) => {
  if (!node || typeof node !== "object") return 0;
  if (node.type === "img") return node.props.style.height;
  const { style, children } = node.props;
  if (typeof children === "string" || style.flexWrap) return (style.fontSize || 24) * 1.4;
  const heights = [].concat(children || []).map(estimate);
  const inner = style.flexDirection === "column" ? heights.reduce((a, b) => a + b, 0) : Math.max(0, ...heights);
  return inner + 2 * (parseInt(style.padding, 10) || 0) + (style.paddingBottom || 0);
};

/** Fills pages with the atoms; `height(el)` gives a block's height, `room(n, repeat)` the space page n leaves. */
function paginate(doc, height, room) {
  const out = [];
  let current = null;
  let left = 0;
  for (const atom of doc.atoms) {
    const els = atom.els.filter(Boolean);
    const need = els.reduce((a, e) => a + height(e), 0);
    if (!current || need > left) {
      const repeat = out.length ? doc.repeat(atom.option ?? 0) : null;
      current = { body: atom.head && out.length ? [atom.head] : [], repeat };
      left = room(out.length + 1, repeat) - (current.body.length ? height(atom.head) : 0);
      out.push(current);
    }
    current.body.push(...els);
    left -= need;
  }
  return out;
}

const trees = (data, filled) => filled.map((p, i) => page(frame(data, p.body, i + 1, filled.length, p.repeat)));

/** The pages' element trees without drawing them (heights estimated), for reading their content. */
const pages = (data) => trees(data, paginate(documentOf(data), estimate, () => H - 2 * PAD - 420));

/** The pages' element trees, filled by the real height of each block. */
async function layoutPages(data) {
  const f = await fonts();
  const measured = new Map();
  const measure = async (node) => {
    const svg = await satori(column([node], { width: INNER }), { width: INNER, fonts: f });
    measured.set(node, Number(/<svg[^>]*?\sheight="([\d.]+)"/.exec(svg)[1]));
    return measured.get(node);
  };
  const doc = documentOf(data);
  for (const atom of doc.atoms) for (const e of [...atom.els, atom.head]) if (e && !measured.has(e)) await measure(e);
  // Every page's header and footer: the first page's (no repeated line, the full disclaimer) and each repeated line's.
  const frameSpace = new Map();
  for (const repeat of [null, ...new Set(doc.atoms.map((a) => a.option ?? 0))].map((o) => (o === null ? null : doc.repeat(o)))) {
    const fr = frame(data, [], repeat ? 2 : 1, 99, repeat);
    // Two pixels spare for rounding.
    frameSpace.set(JSON.stringify(repeat), H - 2 * PAD - (await measure(fr.header)) - (await measure(fr.footer)) - 2);
  }
  return trees(data, paginate(doc, (e) => measured.get(e), (n, repeat) => frameSpace.get(JSON.stringify(repeat))));
}

/** Minimal PDF: one JPEG page image per A4 page. */
function imagePdf(images) {
  const PW = 595.28;
  const PH = 841.89;
  const parts = [];
  const offsets = [];
  let size = 0;
  const push = (b) => {
    const buf = Buffer.isBuffer(b) ? b : Buffer.from(b, "latin1");
    parts.push(buf);
    size += buf.length;
  };
  const obj = (n, body) => {
    offsets[n] = size;
    push(`${n} 0 obj\n`);
    for (const b of [].concat(body)) push(b);
    push("\nendobj\n");
  };
  push("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
  const pageIds = images.map((_, i) => 3 + i * 3);
  obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
  obj(2, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${images.length} >>`);
  images.forEach((img, i) => {
    const pid = 3 + i * 3;
    const draw = `q ${PW} 0 0 ${PH} 0 0 cm /Im0 Do Q`;
    obj(pid, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW} ${PH}] /Resources << /XObject << /Im0 ${pid + 2} 0 R >> >> /Contents ${pid + 1} 0 R >>`);
    obj(pid + 1, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
    obj(pid + 2, [`<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.buffer.length} >>\nstream\n`, img.buffer, "\nendstream"]);
  });
  const count = 3 + images.length * 3;
  const xref = size;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let n = 1; n < count; n++) push(`${String(offsets[n]).padStart(10, "0")} 00000 n \n`);
  push(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(parts);
}

/** data (a unit schedule, or a payment offer when data.options is set) → each page as SVG. */
async function renderPages(data) {
  const f = await fonts();
  const out = [];
  for (const tree of await layoutPages(data)) out.push(await satori(tree, { width: W, height: H, fonts: f }));
  return out;
}

/** → PDF buffer. */
async function renderSchedulePdf(data) {
  const images = [];
  for (const svg of await renderPages(data)) {
    const buffer = await sharp(Buffer.from(svg)).flatten({ background: PAPER }).jpeg({ quality: 82 }).toBuffer();
    images.push({ buffer, width: W, height: H });
  }
  return imagePdf(images);
}

module.exports = { renderSchedulePdf, renderPages, imagePdf, pages, segments, PAGE: { W, H, PAD } };
