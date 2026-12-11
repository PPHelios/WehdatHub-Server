// web/views/charts.js — Small SVG charts for numbers that change over time (the owner board). No script, no library: the
// bars take their colour from the page tokens (CSS class .chart), so they read in light and dark. Numbers only.
"use strict";

const { html } = require("../html");

/**
 * A bar chart of one number per day.
 * @param {Array<{day: string}>} series  one row per day
 * @param {string} key                  the field to draw
 * @param {Object} o                    { title, lang } — the title is the accessible name and the caption
 */
function bars(series, key, { title = "", lang = "en" } = {}) {
  const values = (series || []).map((r) => Number(r[key]) || 0);
  if (!values.length) return html`<p class="muted">${lang === "en" ? "No data in this period." : "مفيش بيانات في الفترة دي."}</p>`;
  const max = Math.max(1, ...values);
  const W = 300, H = 80, gap = 2, bw = Math.max(2, W / values.length - gap);
  const total = values.reduce((a, b) => a + b, 0);
  const rects = values.map((v, i) => {
    const h = Math.max(v ? 2 : 0, Math.round((v / max) * (H - 4)));
    return html`<rect class="bar" x="${Math.round(i * (bw + gap))}" y="${H - h}" width="${Math.round(bw)}" height="${h}" rx="1"><title>${series[i].day}: ${v}</title></rect>`;
  });
  return html`<figure class="chart" data-chart="${key}"><figcaption><b>${title}</b> <span class="muted">${total.toLocaleString("en-US")}</span></figcaption>
<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${title}" preserveAspectRatio="none" dir="ltr">${rects}</svg>
<div class="chart-axis muted small" dir="ltr"><span>${series[0].day.slice(5)}</span><span>${series[series.length - 1].day.slice(5)}</span></div>
<details data-chart-values>
  <summary>${lang === "en" ? "Daily values" : "الأرقام اليومية"}</summary>
  <table aria-label="${title}">
    <thead><tr><th scope="col">${lang === "en" ? "Date" : "التاريخ"}</th><th scope="col">${lang === "en" ? "Value" : "القيمة"}</th></tr></thead>
    <tbody>${values.map((value, i) => html`<tr><th scope="row" dir="ltr">${series[i].day}</th><td dir="ltr">${value.toLocaleString("en-US")}</td></tr>`)}</tbody>
  </table>
</details></figure>`;
}

// P15 owner charts (ui.css .ui-chart: ui.js arms and animates them). Each returns "" below two points, so the
// caller keeps only its table. Every chart carries its values in a <details> table and a role=img label that lists them.
const fmt = (n) => Number(n || 0).toLocaleString("en-US", { maximumFractionDigits: 2 });
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const valuesTable = (rows, heads, lang) => html`<details data-chart-values><summary>${lang === "en" ? "Values" : "الأرقام"}</summary><table class="ui-table"><thead><tr><th scope="col">${heads[0]}</th><th scope="col">${heads[1]}</th></tr></thead><tbody>${rows.map(([a, b]) => html`<tr><th scope="row" dir="auto">${a}</th><td dir="ltr">${b}</td></tr>`)}</tbody></table></details>`;

/**
 * Column chart of one number per row (oldest first). xKey is the label ("2026-11-09" shows as "11-09").
 * heads = [label column, value column] for the table; name = data-chart.
 */
function columns(series, key, { xKey = "day", title = "", name = key, heads = ["", ""], lang = "en" } = {}) {
  const short = (v) => (/^\d{4}-\d\d-\d\d$/.test(v) ? v.slice(5) : v);
  const rows = (series || []).map((r) => ({ label: short(String(r[xKey])), value: Number(r[key]) || 0, text: r.text ?? fmt(r[key]) }));
  if (rows.length < 2) return "";
  const W = 300, base = 96, top = 20, n = rows.length, slot = W / n, bw = Math.min(28, slot * 0.6);
  const max = Math.max(1, ...rows.map((r) => r.value));
  const marks = rows.map((r, i) => {
    const h = r.value > 0 ? Math.max(3, Math.round((r.value / max) * (base - top))) : 0, cx = Math.round(slot * i + slot / 2), x = Math.round(cx - bw / 2);
    return html`<g><rect class="track" x="${x}" y="0" width="${Math.round(bw)}" height="${base}" rx="6"></rect><rect class="bar${i === n - 1 ? " last" : ""}" data-i="${i}" x="${x}" y="${base - h}" width="${Math.round(bw)}" height="${h}" rx="4"><title>${r.label}: ${r.text}</title></rect><text class="axis" x="${cx}" y="${base - h - 4}" text-anchor="middle">${compact.format(r.value)}</text>${i === 0 || i === n - 1 ? html`<text class="axis" x="${i ? W : 0}" y="116" text-anchor="${i ? "end" : "start"}">${r.label}</text>` : ""}</g>`;
  });
  const label = `${title}: ${rows.map((r) => `${r.label} ${r.text}`).join(", ")}`;
  return html`<figure class="ui-chart wide" data-chart="${name}"><svg viewBox="0 0 ${W} 120" role="img" aria-label="${label}" dir="ltr">${marks}</svg>${valuesTable(rows.map((r) => [r.label, r.text]), heads, lang)}</figure>`;
}

/**
 * One bar split into parts (plan mix). parts = [{ label, value, cls }] with cls s1..s4 or so; zero parts are dropped.
 * Legend row under it: colour, name, count, share.
 */
function segbar(parts, { title = "", name = "", heads = ["", ""], lang = "en" } = {}) {
  const rows = (parts || []).filter((p) => p.value > 0);
  if (rows.length < 2) return "";
  const total = rows.reduce((a, p) => a + p.value, 0), W = 600;
  let x = 0;
  const segs = rows.map((p, i) => {
    const w = (p.value / total) * W, at = x;
    x += w;
    return html`<rect class="hbar ${p.cls}" data-i="${i}" x="${(at + (i ? 1.5 : 0)).toFixed(1)}" y="0" width="${Math.max(1, w - 3).toFixed(1)}" height="36" rx="8"><title>${p.label}: ${fmt(p.value)}</title></rect>`;
  });
  const label = `${title}: ${rows.map((p) => `${p.label} ${fmt(p.value)}`).join(", ")}`;
  const legend = rows.map((p) => html`<li><i class="${p.cls}"></i><span>${p.label}</span><b>${fmt(p.value)}</b><span class="pct">${Math.round((p.value / total) * 100)}%</span></li>`);
  return html`<figure class="ui-chart mirror" data-chart="${name}"><svg viewBox="0 0 ${W} 36" preserveAspectRatio="none" role="img" aria-label="${label}" dir="ltr">${segs}</svg><ul class="ui-legend row">${legend}</ul>${valuesTable(rows.map((p) => [p.label, fmt(p.value)]), heads, lang)}</figure>`;
}

/**
 * Horizontal bars, one per row [{ label, value, text? }], biggest first, at most `max` rows. Bars scale to the top row;
 * the label and the number are HTML text, so Arabic names shape correctly.
 */
function hbars(rows, { title = "", name = "", heads = ["", ""], max = 8, lang = "en" } = {}) {
  const list = (rows || []).slice(0, max);
  if (list.length < 2) return "";
  const top = Math.max(1, ...list.map((r) => r.value));
  const text = (r) => r.text ?? fmt(r.value);
  const label = `${title}: ${list.map((r) => `${r.label} ${text(r)}`).join(", ")}`;
  return html`<figure class="ui-chart" data-chart="${name}"><ul class="ui-hbars" role="img" aria-label="${label}">${list.map((r, i) => html`<li><span>${r.label}</span><svg viewBox="0 0 100 14" preserveAspectRatio="none" aria-hidden="true"><rect class="hbar" data-i="${i}" x="0" y="0" width="${Math.max(r.value > 0 ? 2 : 0, Math.round((r.value / top) * 100))}" height="14" rx="4"></rect></svg><b dir="ltr">${text(r)}</b></li>`)}</ul>${valuesTable(list.map((r) => [r.label, text(r)]), heads, lang)}</figure>`;
}

/**
 * Two numbers over time on one chart: bars for `barKey`, a line for `lineKey`, each on its own scale (the tooltip and the
 * values table carry the real numbers). Hover shows both. rows = [{ label, <barKey>, <lineKey> }], oldest first; "" below two points.
 * names = { bar, line } are the legend names; fmtLine formats the line's number (money).
 */
function combo(rows, { barKey, lineKey, names, title = "", name = "", heads = [], lang = "en", fmtLine = fmt } = {}) {
  const list = (rows || []).map((r) => ({ label: String(r.label), b: Number(r[barKey]) || 0, l: Number(r[lineKey]) || 0 }));
  if (list.length < 2) return "";
  const W = 300, base = 100, top = 14, n = list.length, slot = W / n, bw = Math.min(22, slot * 0.6);
  const maxB = Math.max(1, ...list.map((r) => r.b)), maxL = Math.max(1, ...list.map((r) => r.l));
  const cx = (i) => Math.round(slot * i + slot / 2);
  const ly = (v) => Math.round(base - (v / maxL) * (base - top));
  const bars = list.map((r, i) => {
    const h = r.b > 0 ? Math.max(3, Math.round((r.b / maxB) * (base - top))) : 0;
    return html`<rect class="bar" data-i="${i}" x="${cx(i) - Math.round(bw / 2)}" y="${base - h}" width="${Math.round(bw)}" height="${h}" rx="3"></rect>`;
  });
  const path = list.map((r, i) => `${i ? "L" : "M"}${cx(i)} ${ly(r.l)}`).join(" ");
  const hits = list.map((r, i) => html`<rect class="hit" x="${Math.round(slot * i)}" y="0" width="${Math.ceil(slot)}" height="${base}" data-x="${cx(i)}" data-y="${ly(r.l)}" data-label="${r.label}" data-value="${names.line} ${fmtLine(r.l)} · ${names.bar} ${fmt(r.b)}"></rect>`);
  const label = `${title}: ${list.map((r) => `${r.label} ${names.line} ${fmtLine(r.l)}, ${names.bar} ${fmt(r.b)}`).join("; ")}`;
  const table = html`<details data-chart-values><summary>${lang === "en" ? "Values" : "الأرقام"}</summary><table class="ui-table"><thead><tr><th scope="col">${heads[0]}</th><th scope="col">${names.line}</th><th scope="col">${names.bar}</th></tr></thead><tbody>${list.map((r) => html`<tr><th scope="row" dir="auto">${r.label}</th><td dir="ltr">${fmtLine(r.l)}</td><td dir="ltr">${fmt(r.b)}</td></tr>`)}</tbody></table></details>`;
  return html`<figure class="ui-chart wide" data-chart="${name}"><svg viewBox="0 0 ${W} 124" role="img" aria-label="${label}" dir="ltr">${bars}<path class="line alt" pathLength="1" d="${path}"></path><line class="cross" x1="0" x2="0" y1="0" y2="${base}"></line><circle class="pt" r="4" cx="0" cy="0"></circle>${hits}<text class="axis" x="0" y="118" text-anchor="start">${list[0].label}</text><text class="axis" x="${W}" y="118" text-anchor="end">${list[n - 1].label}</text></svg><span class="ui-tip" aria-hidden="true"></span><ul class="ui-legend row"><li><i class="brand"></i><span>${names.bar}</span></li><li><i class="s2"></i><span>${names.line}</span></li></ul>${table}</figure>`;
}

module.exports = { bars, columns, segbar, hbars, combo };
