// lib/schedulePdf.js — A client's payment schedule as a PDF (Release A, C7): the agency's name and logo, the unit, the
// plan's numbers and the dated table, the broker to call. Pages are drawn with Satori (mixed Arabic and English set word by
// word, since Satori lays text left to right), turned into JPEGs with sharp and wrapped in a minimal PDF (one image a
// page), so no PDF library is needed. Never developer contacts or internal notes: the input is the client-safe data.
"use strict";

const path = require("path");
const { Worker } = require("worker_threads");
const satori = require("satori").default || require("satori");
const sharp = require("sharp");
const { loadFont } = require("./flyerAssets");
const U = require("./util");
const Tokens = require("../domain/designTokens");
const { rowLabel } = require("../domain/paymentRows");
const { disclaimer, disclaimerShort } = require("../domain/paymentOfferText");

const W = 1240;
const H = 1754; // A4 at 150 dpi
const PAD = 80;
const INNER = W - 2 * PAD;
const { ink: INK, muted: MUTED, line: LINE, card: PAPER, "card-sub": ZEBRA, neutral: NEUTRAL, brand: BRAND, "brand-soft": BRAND_SOFT, "brand-line": BRAND_LINE, "brand-ink": BRAND_INK } = Tokens.COLORS.light;
const CHART = Tokens.PALETTE.light;
/** The cover photo as drawn (smaller when several options are compared on page 1): what callers resize it to. */
const COVER = { width: INNER, height: 340 };
const BODY_TOP = 24;
const MAX_PAGES = 20;
const PDF_TIMEOUT_MS = 30_000;
const PDF_MAX_QUEUE = 4;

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

/* ---- The pieces. Colours are the brand's own (domain/designTokens.js); each payment kind keeps one colour in the bar,
   its legend and the table's dots. */
const box = (style, children) => el("div", style, children);
const img = (src, width, height, style = {}) => ({ type: "img", props: { src, width, height, style: { width, height, objectFit: "cover", flexShrink: 0, ...style } } });
/** Pictographs have no glyph in Cairo. */
const plain = (s) => String(s ?? "").replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, "").replace(/\s+/g, " ").trim();

const SEGMENTS = [
  { kinds: ["down", "cash", "owner"], color: BRAND, ar: "المقدم", en: "Down payment" },
  { kinds: ["installment"], color: CHART["chart-1"], ar: "الأقساط", en: "Installments" },
  { kinds: ["milestone"], color: CHART["chart-2"], ar: "دفعات مرحلية", en: "Milestone payments" },
  { kinds: ["delivery", "balance"], color: CHART["chart-4"], ar: "دفعة الاستلام", en: "Payment at delivery" },
  { kinds: ["maintenance"], color: CHART["chart-3"], ar: "الصيانة", en: "Maintenance" },
  { kinds: ["fee", "transfer", "club"], color: NEUTRAL, ar: "المصاريف", en: "Fees" }
];
/** The dot beside a table row; installments, the most of them, stay clean. */
const dotOf = (kind) => (kind === "installment" ? "transparent" : SEGMENTS.find((s) => s.kinds.includes(kind))?.color || "transparent");

/** Whole percents that add to 100 (largest remainder). */
function percents(values) {
  const total = values.reduce((a, b) => a + b, 0);
  if (!total) return values.map(() => 0);
  const exact = values.map((v) => (v * 100) / total);
  const out = exact.map(Math.floor);
  const order = exact.map((v, i) => [v - out[i], i]).sort((a, b) => b[0] - a[0]);
  for (let i = 0; i < 100 - out.reduce((a, b) => a + b, 0); i++) out[order[i][1]]++;
  return out;
}

function kit(lang) {
  const rtl = lang !== "en";
  const dir = rtl ? "row-reverse" : "row";
  const L = (ar, en) => (rtl ? ar : en);
  const t = (s, o = {}) => text(s, { rtl, ...o });
  const cellOf = (width, child, style = {}) => box({ width, flexShrink: 0, flexDirection: "column", ...style }, [child]);
  const gapBelow = (child, pb = 16) => column([child], { paddingBottom: pb });
  const heading = (s) => gapBelow(t(s, { size: 26, weight: 700, color: BRAND }), 6);
  const dot = (color, size = 14) => box({ width: size, height: size, borderRadius: size / 2, background: color, flexShrink: 0 });

  const tableRow = (cells, widths, { weight = 400, color = INK, background = PAPER, border = `1px solid ${LINE}`, size = 21 } = {}) =>
    box({ flexDirection: dir, width: "100%", background, borderBottom: border, alignItems: "center" }, cells.map((v, i) => {
      const cell = v && typeof v === "object" ? v : { text: v };
      const words = t(cell.text, { weight: cell.weight || weight, color, size });
      if (!cell.dot) return cellOf(widths[i], words, { padding: "6px 10px" });
      return box({ width: widths[i], flexShrink: 0, flexDirection: dir, alignItems: "center", gap: 10, padding: "6px 10px" },
        [dot(cell.dot), cellOf(widths[i] - 44, words)]);
    }));
  /** Title, head and zebra rows, then the totals row (kept with the last row). */
  const table = ({ title, names, widths, rows, total }) => {
    const head = tableRow(names, widths, { weight: 700, color: BRAND_INK, background: BRAND_SOFT, border: `2px solid ${BRAND}` });
    const again = column([title && heading(`${title} (${L("تابع", "continued")})`), head]);
    const lines = rows.map((r, i) => tableRow(r, widths, { background: i % 2 ? ZEBRA : PAPER }));
    if (total) lines.push(column([lines.pop(), gapBelow(tableRow(total, widths, { weight: 700, color: BRAND_INK, background: BRAND_SOFT, border: `2px solid ${BRAND}` }), 24)]));
    return lines.map((line, i) => (i === 0 ? { els: [title && heading(title), head, line] } : { els: [line], head: again }));
  };

  /** What opens page 1: the kind of document, the title, the photo, the unit's facts and the price. */
  const intro = ({ data, kicker, title, lines = [], price, priceLabel, note }) => {
    const facts = (data.facts || []).map(plain).filter(Boolean).slice(0, 4);
    return gapBelow(column([
      t(kicker, { size: 26, weight: 700, color: CHART["chart-1"] }),
      title && t(title, { size: 38, weight: 700 }),
      data.photo && box({ width: "100%", paddingTop: 8, paddingBottom: 8 }, [img(data.photo, INNER, COVER.height, { borderRadius: 24 })]),
      facts.length && box({ flexDirection: dir, flexWrap: "wrap", gap: 10, width: "100%", paddingBottom: 4 }, facts.map((f) =>
        box({ background: BRAND_SOFT, borderRadius: 999, padding: "4px 18px", maxWidth: "100%" }, [t(clip(f, 40), { size: 20, color: BRAND_INK, style: { width: "auto" } })]))),
      ...lines.map((l) => t(l, { size: 24 })),
      box({ flexDirection: dir, alignItems: "center", justifyContent: "space-between", width: "100%", gap: 20 }, [
        cellOf(560, t(`${priceLabel}: ${price}`, { size: 34, weight: 700, color: BRAND })),
        cellOf(500, text(note || "", { size: 20, color: MUTED, rtl: !rtl }))
      ])
    ].filter(Boolean), { gap: 6 }), 18);
  };

  return { rtl, dir, L, t, cellOf, gapBelow, heading, dot, tableRow, table, intro };
}

/** data = { lang, agency, unit: { code, headline }, schedule, contact, photo?, facts?, today } → { atoms, repeat }. */
function scheduleDocument(data) {
  const { lang, schedule: s } = data;
  const { L, t, gapBelow, table, intro } = kit(lang);
  const p = s.plan;
  const sum = p.summary;
  const m = (n) => money(n, lang, p.currency);
  const withMaintenance = !!s.totals.maintenance_scheduled;
  const rowSum = (k) => s.rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
  const maintenance = withMaintenance ? rowSum("maintenance") : Number(sum.maintenance) || 0;
  const paid = rowSum("amount");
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
  const grand = `${L("إجمالي المدفوع", "Total to pay")}: ${m(paid + maintenance + fees)}`;
  const headline = clip(data.unit.headline, 120);
  const planLine = `${L("الخطة", "Plan")}: ${p.name}`;
  const widths = withMaintenance ? [70, 190, 370, 240, 210] : [80, 220, 480, 300];
  /** The row's kind, for its dot: the schedule's rows carry words, not kinds. */
  const kindOfRow = (r, i) => (r.n ? "installment" : i === 0 ? "down" : !r.amount ? "maintenance" : /استلام|delivery/i.test(r.label || "") ? "delivery" : "milestone");
  const top = [
    intro({
      data,
      kicker: L("جدول الدفع", "Payment schedule"),
      title: headline,
      lines: [`${L("كود الوحدة", "Unit code")}: ${data.unit.code}`, planLine],
      price: m(s.totals.price),
      priceLabel: p.discount_pct ? L("السعر بعد الخصم", "Price after discount") : L("السعر", "Price"),
      note: data.today && L(`السعر بتاريخ ${dmy(data.today)}، والمواعيد محسوبة من النهارده`, `Price as of ${dmy(data.today)}; dates count from today`)
    }),
    gapBelow(column([...lines.map((l) => t(l, { size: 23 })), t(grand, { size: 28, weight: 700, color: BRAND })], { background: BRAND_SOFT, padding: 20, borderRadius: 16, gap: 4 }))
  ];
  const rows = table({
    names: ["#", L("الميعاد", "Due"), L("البند", "Item"), L("المبلغ", "Amount"), ...(withMaintenance ? [L("الصيانة", "Maintenance")] : [])],
    widths,
    rows: s.rows.map((r, i) => [String(r.n || ""), dmy(r.date) || undated, { text: r.label || rowLabel(r, lang), dot: dotOf(kindOfRow(r, i)) }, r.amount ? m(r.amount) : "—", ...(withMaintenance ? [r.maintenance ? m(r.maintenance) : "—"] : [])]),
    total: ["", "", L("الإجمالي", "Total"), m(paid), ...(withMaintenance ? [m(maintenance)] : [])]
  });
  return { atoms: [{ els: top }, ...rows], repeat: () => `${data.unit.code} · ${planLine}` };
}

/** The four figures of one option, side by side. */
function tiles(k, r, lang) {
  const { dir, L, t } = k;
  const unit = r.currency === "EGP" && lang !== "en" ? "جنيه" : r.currency;
  const n = (v) => (v === null || v === undefined ? "—" : Math.round(Number(v)).toLocaleString("en-US"));
  const tile = (label, value, sub, main = false) =>
    box({ width: (INNER - 48) / 4, flexDirection: "column", background: main ? BRAND : BRAND_SOFT, borderRadius: 18, padding: "12px 14px", gap: 2 }, [
      t(label, { size: 18, color: main ? BRAND_LINE : MUTED }),
      t(value, { size: 32, weight: 700, color: main ? PAPER : BRAND_INK }),
      t(sub, { size: 18, color: main ? BRAND_LINE : MUTED })
    ]);
  return box({ flexDirection: dir, width: "100%", justifyContent: "space-between", alignItems: "stretch" }, [
    tile(`${L("المقدم", "Down payment")}${r.down_pct ? ` ${r.down_pct}%` : ""}`, n(r.down), unit),
    tile(r.installments ? `${L("عدد الأقساط", "Installments")}: ${r.installments}` : L("الأقساط", "Installments"), r.installments ? n(r.installment) : "—", r.installments ? L(`${unit} للقسط`, `${unit} each`) : L("من غير أقساط", "none")),
    tile(L("أول 12 شهر", "First 12 months"), n(r.first12?.total), unit),
    tile(L("إجمالي المدفوع", "Total to pay"), n(r.grand_total), unit, true)
  ]);
}

/** Where the money goes: one stacked bar, and each part's name, amount and percent as text under it. */
function moneyBar(k, r, lang) {
  const { dir, L, t, cellOf, dot } = k;
  const parts = SEGMENTS.map((s) => ({ ...s, value: r.rows.filter((row) => s.kinds.includes(row.kind)).reduce((a, row) => a + (Number(row.amount) || 0), 0) })).filter((s) => s.value > 0);
  if (!parts.length) return null;
  const pct = percents(parts.map((s) => s.value));
  const whole = parts.reduce((a, s) => a + s.value, 0);
  const room = INNER - 3 * (parts.length - 1);
  // A small part still shows; the widest gives up what it takes.
  const widths = parts.map((s) => Math.max(8, Math.floor((s.value / whole) * room)));
  widths[widths.indexOf(Math.max(...widths))] -= widths.reduce((a, b) => a + b, 0) - room;
  const item = (s, i) =>
    box({ width: (INNER - 40) / 2, flexDirection: dir, alignItems: "center", gap: 10, padding: "3px 0" }, [
      dot(s.color, 16),
      cellOf(220, t(L(s.ar, s.en), { size: 20 })),
      cellOf(190, t(money(s.value, lang, r.currency), { size: 20, weight: 700 })),
      cellOf(60, t(`${pct[i]}%`, { size: 20, color: MUTED }))
    ]);
  return column([
    box({ flexDirection: dir, width: "100%", height: 34, gap: 3, borderRadius: 17, overflow: "hidden" }, parts.map((s, i) => box({ width: widths[i], height: 34, background: s.color, flexShrink: 0 }))),
    box({ flexDirection: dir, flexWrap: "wrap", width: "100%", columnGap: 40, paddingTop: 10 }, parts.map(item))
  ]);
}

/** Horizontal bars: the name before each bar and the amount after it, both outside the bar. */
function bars(k, items, { labelWidth = 130, color = CHART["chart-1"] } = {}) {
  const { dir, t, cellOf } = k;
  const most = Math.max(1, ...items.map((v) => v.value));
  const track = INNER - labelWidth - 240 - 24;
  return column(items.map((v) =>
    box({ flexDirection: dir, alignItems: "center", gap: 12, width: "100%", minHeight: 30 }, [
      cellOf(labelWidth, t(v.label, { size: 18, color: MUTED })),
      box({ width: track, height: 16, flexShrink: 0, flexDirection: dir, background: ZEBRA, borderRadius: 8 }, v.value > 0 ? [box({ width: Math.max(8, Math.round((v.value / most) * track)), height: 16, background: color, borderRadius: 8 })] : []),
      cellOf(240, t(v.text, { size: 19, weight: 700 }))
    ])));
}

/** Cost by year: one bar a year. */
function yearBars(k, r, lang) {
  const years = r.by_year || [];
  if (!years.length) return null;
  return bars(k, years.map((v) => ({ label: `${k.L("السنة", "Year")} ${v.year}`, value: v.total, text: money(v.total, lang, r.currency) })));
}

/** data = { lang, agency, unit?, title, price, currency, price_date, options: [{ title, result }], contact, photo?, facts?, today }. */
function offerDocument(data) {
  const { lang } = data;
  const k = kit(lang);
  const { dir, L, t, gapBelow, heading, tableRow, table, intro } = k;
  const code = data.unit?.code;
  const title = clip(data.title || data.unit?.headline, 120);
  const first = data.options[0]?.result || {};
  const names = data.options.map((o, i) => clip(o.title, 80) || `${L("اختيار", "Option")} ${i + 1}`);
  const several = data.options.length > 1;
  const top = [intro({
    data,
    kicker: L("عرض سداد", "Payment offer"),
    title,
    lines: [
      code ? `${L("كود الوحدة", "Unit code")}: ${code}` : null,
      first.current?.paid ? `${L("المدفوع", "Already paid")}: ${money(first.current.paid, lang, first.currency)}` : null,
      first.current?.remaining ? `${L("الباقي للمطوّر", "Left to the developer")}: ${money(first.current.remaining, lang, first.currency)}` : null,
      first.current?.end ? `${L("آخر قسط", "Last installment")}: ${dmy(first.current.end)}` : null,
      ...(data.commission || [])
    ].filter(Boolean),
    price: money(data.price ?? first.price, lang, data.currency || first.currency),
    priceLabel: L("السعر", "Price"),
    note: data.price_date && L(`السعر بتاريخ ${dmy(data.price_date)}`, `Price as of ${dmy(data.price_date)}`)
  })];
  if (several) {
    const n = (v) => (v === null || v === undefined ? "—" : Math.round(Number(v)).toLocaleString("en-US"));
    const widths = [260, 160, 160, 130, 180, 190];
    const currency = first.currency || "EGP";
    const inWords = currency === "EGP" && lang !== "en" ? "بالجنيه" : `بـ ${currency}`;
    top.push(gapBelow(column([
      heading(L(`مقارنة سريعة (المبالغ ${inWords})`, `At a glance (amounts in ${currency})`)),
      tableRow([L("الاختيار", "Option"), L("المقدم", "Down"), L("القسط", "Installment"), L("العدد", "Count"), L("أول 12 شهر", "First 12 mo."), L("الإجمالي", "Total")], widths, { weight: 700, color: BRAND_INK, background: BRAND_SOFT, border: `2px solid ${BRAND}`, size: 19 }),
      ...data.options.map((o, i) => tableRow([{ text: names[i], weight: 700 }, n(o.result.down), o.result.installments ? n(o.result.installment) : "—", String(o.result.installments || "—"), n(o.result.first12?.total), { text: n(o.result.grand_total), weight: 700 }], widths, { background: i % 2 ? ZEBRA : PAPER, size: 20 }))
    ])));
    top.push(gapBelow(column([
      heading(L("إجمالي المدفوع لكل اختيار", "Total to pay by option")),
      bars(k, data.options.map((o, i) => ({ label: names[i], value: o.result.grand_total, text: money(o.result.grand_total, lang, o.result.currency) })), { labelWidth: 260, color: BRAND })
    ])));
  }
  const atoms = [{ els: top }];
  data.options.forEach((o, i) => {
    const r = o.result;
    const m = (n, currency) => money(n, lang, currency || r.currency);
    const summary = [gapBelow(column([
      box({ flexDirection: dir, width: "100%", borderTop: `3px solid ${BRAND}`, paddingTop: 10 }, [t(names[i], { size: 32, weight: 700, color: BRAND })]),
      r.discount ? box({ flexDirection: dir, width: "100%" }, [box({ background: BRAND_SOFT, border: `2px solid ${BRAND_LINE}`, borderRadius: 999, padding: "2px 18px", maxWidth: "100%" }, [
        t(`${L("خصم", "Discount")} ${m(r.discount)} · ${L("السعر بعد الخصم", "Price after discount")}: ${m(r.net)}`, { size: 20, weight: 700, color: BRAND_INK, style: { width: "auto" } })
      ])]) : null,
      tiles(k, r, lang),
      r.first12?.missing?.length ? t(L("أول 12 شهر من غير البنود اللي ميعادها أو قيمتها لسه غير محددة.", "The first 12 months leave out items whose date or amount is not set yet."), { size: 17, color: MUTED }) : null
    ].filter(Boolean), { gap: 8 }), 14)];
    const bar = moneyBar(k, r, lang);
    if (bar) summary.push(gapBelow(column([heading(L("توزيع المبلغ", "Where the money goes")), bar, t(`${L("إجمالي المدفوع", "Total to pay")}: ${m(r.grand_total)}`, { size: 24, weight: 700, color: BRAND })], { gap: 4 }), 14));
    atoms.push({ els: summary, option: i });
    const years = yearBars(k, r, lang);
    if (years) atoms.push({ els: [gapBelow(column([heading(L("التكلفة حسب السنة", "Cost by year")), years]))], option: i });
    const rows = table({
      title: `${L("مواعيد الدفع", "Payment dates")}: ${names[i]}`,
      names: [L("الميعاد", "Due"), L("البند", "Item"), L("المبلغ", "Amount")],
      widths: [240, 540, 300],
      rows: r.rows.map((row) => [
        row.date ? dmy(row.date) : row.kind === "delivery" || row.kind === "maintenance" || row.kind === "balance" ? L("عند الاستلام", "At delivery") : L("الميعاد غير محدد", "Date not set"),
        { text: rowLabel(row, lang), dot: dotOf(row.kind) },
        m(row.amount, row.currency)
      ]),
      total: ["", L("الإجمالي", "Total"), m(r.grand_total)]
    });
    atoms.push(...rows.map((a) => ({ ...a, option: i })));
  });
  return { atoms, repeat: (i) => [code, several ? names[i] : clip(title, 60)].filter(Boolean).join(" · ") };
}

/** The round photo of the person to call, or the first letter of their name; nothing for a role that shows none. */
function avatar(contact) {
  if (contact.photo) return img(contact.photo, 92, 92, { borderRadius: 46 });
  if (contact.hideAvatar) return null;
  return box({ width: 92, height: 92, borderRadius: 46, flexShrink: 0, background: BRAND, alignItems: "center", justifyContent: "center" }, [
    box({ fontFamily: "Cairo", fontSize: 42, fontWeight: 700, color: PAPER }, [...String(contact.name || "").trim()][0] || "·")
  ]);
}

/** The frame of page `n` of `total`: the brand band on top; the contact, disclaimer and page number at the foot. */
function frame(data, body, n, total, repeat) {
  const { lang } = data;
  const { dir, L, t, cellOf } = kit(lang);
  const first = n === 1;
  const logo = data.agency?.logo;
  const tile = first ? 112 : 60;
  const name = cellOf(INNER - 220 - (logo ? tile + 24 : 0), column([
    t(clip(data.agency?.name, first ? 70 : 50), { size: first ? 40 : 24, weight: 700, color: PAPER }),
    !first && repeat ? t(repeat, { size: 20, color: BRAND_LINE }) : null
  ]));
  const header = box({ flexDirection: dir, width: W, flexShrink: 0, alignItems: "center", justifyContent: "space-between", background: BRAND, padding: first ? `34px ${PAD}px` : `16px ${PAD}px` }, [
    box({ flexDirection: dir, alignItems: "center", gap: 24 }, [
      logo ? box({ width: tile, height: tile, flexShrink: 0, borderRadius: first ? 20 : 12, background: data.agency.logoLight ? INK : PAPER, alignItems: "center", justifyContent: "center" }, [img(logo, tile - 16, tile - 16, { objectFit: "contain" })]) : null,
      name
    ].filter(Boolean)),
    cellOf(180, text(dmy(data.today), { size: 20, color: BRAND_LINE, rtl: lang === "en" }))
  ]);
  const c = data.contact;
  const number = text(`${n} / ${total}`, { size: 18, color: MUTED });
  let foot;
  if (first) {
    foot = [
      c && box({ flexDirection: dir, alignItems: "center", gap: 20, width: "100%", background: ZEBRA, border: `1px solid ${LINE}`, borderRadius: 20, padding: "14px 20px" }, [
        avatar(c),
        cellOf(INNER - 160, column([
          t(`${L("للتواصل", "Contact")}: ${clip(c.name, 60)}`, { size: 27, weight: 700 }),
          c.phone ? t(c.phone, { size: 26, weight: 700, color: BRAND }) : null,
          data.agency?.name && data.agency.name !== c.name ? t(clip(data.agency.name, 70), { size: 19, color: MUTED }) : null
        ].filter(Boolean)))
      ].filter(Boolean)),
      t(disclaimer(lang), { size: 20, color: MUTED }),
      number
    ];
  } else {
    foot = [
      c && t(`${L("للتواصل", "Contact")}: ${clip(c.name, 40)} ${c.phone || ""}`, { size: 22, weight: 700 }),
      t(disclaimerShort(lang), { size: 19, color: MUTED }),
      number
    ];
  }
  const footer = box({ flexDirection: "column", width: W, flexShrink: 0, padding: `0 ${PAD}px ${PAD}px` }, [column(foot, { borderTop: `2px solid ${BRAND_LINE}`, paddingTop: 12, gap: 8 })]);
  return { header, body, footer };
}

const page = ({ header, body, footer }) =>
  // Nothing shrinks: a block that does not fit would show in the bottom margin instead of drawing over another.
  box({ flexDirection: "column", width: W, height: H, background: PAPER }, [header, column(body, { flexGrow: 1, flexShrink: 0, padding: `${BODY_TOP}px ${PAD}px 0` }), footer]);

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
  const measure = async (node, width = INNER) => {
    const svg = await satori(box({ flexDirection: "column", width }, [node]), { width, fonts: f });
    measured.set(node, Number(/<svg[^>]*?\sheight="([\d.]+)"/.exec(svg)[1]));
    return measured.get(node);
  };
  const doc = documentOf(data);
  for (const atom of doc.atoms) for (const e of [...atom.els, atom.head]) if (e && !measured.has(e)) await measure(e);
  // Every page's header and footer: the first page's (the full disclaimer) and each repeated line's.
  const frameSpace = new Map();
  for (const repeat of [null, ...new Set(doc.atoms.map((a) => a.option ?? 0))].map((o) => (o === null ? null : doc.repeat(o)))) {
    const fr = frame(data, [], repeat ? 2 : 1, 99, repeat);
    // Two pixels spare for rounding.
    frameSpace.set(repeat, H - BODY_TOP - (await measure(fr.header, W)) - (await measure(fr.footer, W)) - 2);
  }
  const filled = paginate(doc, (e) => measured.get(e), (n, repeat) => frameSpace.get(repeat));
  if (filled.length > MAX_PAGES) {
    const err = new Error(`PDF exceeds max pages (${filled.length} > ${MAX_PAGES})`);
    err.code = "PDF_TOO_LARGE";
    throw err;
  }
  return trees(data, filled);
}

/** Minimal PDF: one page image per A4 page (a JPEG, or a palette image from indexedImage). */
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
    const format = img.palette
      ? `/ColorSpace [/Indexed /DeviceRGB ${img.palette.length / 3 - 1} <${img.palette.toString("hex")}>] /BitsPerComponent ${img.bits} /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors 1 /BitsPerComponent ${img.bits} /Columns ${img.width} >>`
      : "/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode";
    obj(pid + 2, [`<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} ${format} /Length ${img.buffer.length} >>\nstream\n`, img.buffer, "\nendstream"]);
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

/** A palette PNG's own compressed data, which a PDF reads as it is. */
function indexedImage(png, width, height) {
  const data = [];
  let palette = null;
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    const type = png.toString("latin1", at + 4, at + 8);
    if (type === "PLTE") palette = png.subarray(at + 8, at + 8 + length);
    if (type === "IDAT") data.push(png.subarray(at + 8, at + 8 + length));
    at += length + 12;
  }
  return { buffer: Buffer.concat(data), palette, bits: png[24], width, height };
}

/** In-process render → PDF buffer. Page 1 (photos) is a JPEG; the pages of text and tables are 256 colours, sharper and far smaller. */
async function renderSchedulePdfInProcess(data) {
  const images = [];
  for (const svg of await renderPages(data)) {
    const picture = sharp(Buffer.from(svg)).flatten({ background: PAPER });
    if (!images.length) images.push({ buffer: await picture.jpeg({ quality: 90, mozjpeg: true, chromaSubsampling: "4:4:4" }).toBuffer(), width: W, height: H });
    else images.push(indexedImage(await picture.png({ palette: true, compressionLevel: 9 }).toBuffer(), W, H));
  }
  return imagePdf(images);
}

/* ---- worker pool (one worker, bounded queue) ---- */
let worker = null;
let jobSeq = 0;
const jobs = new Map();
const pdfLimiter = U.createLimiter(1, { maxQueue: PDF_MAX_QUEUE });

function failAll(err) {
  for (const { reject, timer } of jobs.values()) {
    clearTimeout(timer);
    reject(err);
  }
  jobs.clear();
}

function getWorker() {
  if (worker) return worker;
  const w = new Worker(path.join(__dirname, "schedulePdfWorker.js"), { resourceLimits: { maxOldGenerationSizeMb: 512 } });
  worker = w;
  w.on("message", ({ id, ok, data, error, code }) => {
    const job = jobs.get(id);
    if (!job) return;
    jobs.delete(id);
    clearTimeout(job.timer);
    if (ok) job.resolve(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
    else {
      const err = new Error(error || "schedule pdf worker failed");
      if (code) err.code = code;
      job.reject(err);
    }
  });
  w.on("error", (err) => {
    if (worker !== w) return;
    failAll(err);
    worker = null;
  });
  w.on("exit", () => {
    if (worker !== w) return;
    failAll(new Error("schedule pdf worker exited"));
    worker = null;
  });
  w.unref();
  return w;
}

/** Stops the PDF worker thread (graceful shutdown, tests). */
async function stopSchedulePdfWorker() {
  if (worker) await worker.terminate().catch(() => {});
  worker = null;
}

/** → PDF buffer. Runs in a dedicated worker thread behind a concurrency=1 / maxQueue=4 limiter unless disabled (PDF_WORKER=false, or default off under tests). */
function renderSchedulePdf(data) {
  const useWorker = process.env.PDF_WORKER ? process.env.PDF_WORKER !== "false" : process.env.NODE_ENV !== "test";
  return pdfLimiter(() => {
    if (!useWorker) return renderSchedulePdfInProcess(data);
    return new Promise((resolve, reject) => {
      const id = ++jobSeq;
      const timer = setTimeout(() => {
        jobs.delete(id);
        const err = new Error("schedule pdf render timeout");
        err.code = "TIMEOUT";
        reject(err);
        if (worker) {
          const w = worker;
          worker = null;
          w.terminate().catch(() => {});
        }
      }, PDF_TIMEOUT_MS);
      jobs.set(id, { resolve, reject, timer });
      getWorker().postMessage({ id, data });
    });
  });
}

module.exports = { renderSchedulePdf, renderSchedulePdfInProcess, stopSchedulePdfWorker, renderPages, imagePdf, pages, segments, fonts, el, text, clip, MAX_PAGES, COVER, PAGE: { W, H, PAD } };
