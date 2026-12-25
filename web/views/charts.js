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
<div class="chart-axis muted ui-small" dir="ltr"><span>${series[0].day.slice(5)}</span><span>${series[series.length - 1].day.slice(5)}</span></div>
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
// A value written in Arabic ("2,656,248 ج.م") reads right to left like the rest of the page; numbers stay left to right.
const dirOf = (v) => (/[\u0600-\u06FF]/.test(String(v)) ? "rtl" : "ltr");
const fmt = (n) => Number(n || 0).toLocaleString("en-US", { maximumFractionDigits: 2 });
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const valuesTable = (rows, heads, lang) => html`<details data-chart-values><summary>${lang === "en" ? "Values" : "الأرقام"}</summary><table class="ui-table"><thead><tr><th scope="col">${heads[0]}</th><th scope="col">${heads[1]}</th></tr></thead><tbody>${rows.map(([a, b]) => html`<tr><th scope="row" dir="auto">${a}</th><td dir="${dirOf(b)}">${b}</td></tr>`)}</tbody></table></details>`;

/**
 * Column chart of one number per row (oldest first). xKey is the label ("2026-11-09" shows as "11-09").
 * heads = [label column, value column] for the table; name = data-chart.
 */
/** Shared fill for bars: each bar starts light and gets darker toward its end (colours set in ui.css, .ui-grad). */
const barGrad = (id, vertical) => html`<svg class="ui-grad" width="0" height="0" aria-hidden="true" focusable="false"><defs><linearGradient id="${id}"${vertical ? html` x1="0" y1="1" x2="0" y2="0"` : ""}><stop class="g0" offset="0"/><stop class="g1" offset="1"/></linearGradient></defs></svg>`;

function columns(series, key, { xKey = "day", title = "", name = key, heads = ["", ""], lang = "en" } = {}) {
  const short = (v) => (/^\d{4}-\d\d-\d\d$/.test(v) ? v.slice(5) : v);
  const rows = (series || []).map((r) => ({ label: short(String(r[xKey])), href: r.href, value: Number(r[key]) || 0, text: r.text ?? fmt(r[key]) }));
  if (rows.length < 2) return "";
  const W = 300, base = 96, top = 20, n = rows.length, slot = W / n, bw = Math.min(28, slot * 0.6);
  const max = Math.max(1, ...rows.map((r) => r.value));
  const marks = rows.map((r, i) => {
    const h = r.value > 0 ? Math.max(3, Math.round((r.value / max) * (base - top))) : 0, cx = Math.round(slot * i + slot / 2), x = Math.round(cx - bw / 2);
    const showLabel = n <= 6 || i === 0 || i === n - 1;
    const mark = html`<g><rect class="track" x="${x}" y="0" width="${Math.round(bw)}" height="${base}" rx="6"></rect><rect class="bar${i === n - 1 ? " last" : ""}" data-i="${i}" fill="url(#ui-col-${name})" x="${x}" y="${base - h}" width="${Math.round(bw)}" height="${h}" rx="4"><title>${r.label}: ${r.text}</title></rect>${showLabel ? html`<text class="axis column-value" x="${cx}" y="${base - h - 4}" text-anchor="middle">${compact.format(r.value)}</text><text class="axis column-label" x="${cx}" y="113" text-anchor="middle">${r.label}</text>` : ""}</g>`;
    return r.href ? html`<a class="chart-link" href="${r.href}" aria-label="${r.label}: ${r.text}">${mark}<rect class="chart-target" x="${slot * i}" width="${slot}" height="${base}"><title>${r.label}: ${r.text}</title></rect></a>` : mark;
  });
  const label = `${title}: ${rows.map((r) => `${r.label} ${r.text}`).join(", ")}`;
  return html`<figure class="ui-chart wide" data-chart="${name}">${barGrad(`ui-col-${name}`, true)}<svg viewBox="0 0 ${W} 120" role="${rows.some(r => r.href) ? "group" : "img"}" aria-label="${label}" dir="ltr">${rows.some(r => r.href) ? html`<path class="chart-guides" d="M0 20H300 M0 58H300 M0 96H300"/>` : ""}${marks}</svg>${valuesTable(rows.map((r) => [r.href ? html`<a href="${r.href}">${r.label}</a>` : r.label, r.text]), heads, lang)}</figure>`;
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
    return html`<rect class="hbar ${p.cls}" data-i="${i}" x="${(at + (i ? 1.5 : 0)).toFixed(1)}" y="0" width="${Math.max(1, w - 3).toFixed(1)}" height="12" rx="3"><title>${p.label}: ${fmt(p.value)}</title></rect>`;
  });
  const label = `${title}: ${rows.map((p) => `${p.label} ${fmt(p.value)}`).join(", ")}`;
  const legend = rows.map((p) => html`<li><i class="${p.cls}"></i><span>${p.label}</span><b>${fmt(p.value)}</b><span class="pct">${Math.round((p.value / total) * 100)}%</span></li>`);
  return html`<figure class="ui-chart mirror segbar" data-chart="${name}"><svg viewBox="0 0 ${W} 12" preserveAspectRatio="none" role="img" aria-label="${label}" dir="ltr">${segs}</svg><ul class="ui-legend row">${legend}</ul>${valuesTable(rows.map((p) => [p.label, fmt(p.value)]), heads, lang)}</figure>`;
}

/**
 * Horizontal bars, one per row [{ label, value, text? }], biggest first, at most `max` rows: the same light-to-dark bars on a
 * track as the dashboard's pipeline (ui-stage-bars). Bars scale to the top row; the label and the number are HTML text.
 */
function hbars(rows, { title = "", name = "", heads = ["", ""], max = 8, lang = "en" } = {}) {
  const list = (rows || []).slice(0, max);
  if (list.length < 2) return "";
  const top = Math.max(1, ...list.map((r) => r.value));
  const text = (r) => r.text ?? fmt(r.value);
  const label = `${title}: ${list.map((r) => `${r.label} ${text(r)}`).join(", ")}`;
  return html`<figure class="ui-chart" data-chart="${name}"><ul class="ui-progs ui-stage-bars ui-source-bars" role="img" aria-label="${label}">${list.map((r) => html`<li class="ui-prog"><span>${r.label}</span><progress max="${top}" value="${Math.max(0, Number(r.value) || 0)}" aria-hidden="true"></progress><b dir="${dirOf(text(r))}">${text(r)}</b></li>`)}</ul>${valuesTable(list.map((r) => [r.label, text(r)]), heads, lang)}</figure>`;
}

/**
 * Two numbers over time on one chart: bars for `barKey`, a line for `lineKey`, each on its own scale (the tooltip and the
 * values table carry the real numbers). Hover shows both. rows = [{ label, <barKey>, <lineKey> }], oldest first; "" below two points.
 * names = { bar, line } are the legend names; fmtLine formats the line's number (money).
 */
function combo(rows, { barKey, lineKey, names, title = "", name = "", heads = [], lang = "en", fmtLine = fmt } = {}) {
  const list = (rows || []).map((r) => ({ label: String(r.label), b: Number(r[barKey]) || 0, l: Number(r[lineKey]) || 0 }));
  if (list.length < 2) return "";
  // Drawn like the dashboard's trend chart: dashed guides with the bar scale on the side, light-to-dark bars on a track, a few dates.
  const W = 1000, left = 52, right = 16, base = 200, top = 16, n = list.length, slot = (W - left - right) / n, bw = Math.min(26, slot * 0.6);
  const step = Math.max(1, Math.ceil(Math.max(...list.map((r) => r.b)) / 4)), maxB = step * 4, maxL = Math.max(1, ...list.map((r) => r.l));
  const cx = (i) => Math.round(left + slot * i + slot / 2);
  const by = (v) => Math.round(base - (v / maxB) * (base - top));
  const ly = (v) => Math.round(base - (v / maxL) * (base - top));
  const every = Math.ceil(n / 8);
  const guides = [0, 1, 2, 3, 4].map((i) => html`<path class="chart-guides" d="M${left} ${by(i * step)}H${W - right}"/><text x="${left - 12}" y="${by(i * step) + 5}" text-anchor="end">${compact.format(i * step)}</text>`);
  const bars = list.map((r, i) => html`<rect class="track" x="${cx(i) - Math.round(bw / 2)}" y="${top}" width="${Math.round(bw)}" height="${base - top}" rx="6"></rect><rect class="bar" data-i="${i}" fill="url(#ui-combo-${name})" x="${cx(i) - Math.round(bw / 2)}" y="${by(r.b)}" width="${Math.round(bw)}" height="${base - by(r.b)}" rx="4"></rect>${(i % every === 0 && n - 1 - i >= every) || i === n - 1 ? html`<text class="trend-date" x="${cx(i)}" y="${base + 28}" text-anchor="middle">${r.label}</text>` : ""}`);
  const path = list.map((r, i) => `${i ? "L" : "M"}${cx(i)} ${ly(r.l)}`).join(" ");
  const hits = list.map((r, i) => html`<rect class="hit" x="${Math.round(left + slot * i)}" y="0" width="${Math.ceil(slot)}" height="${base}" data-x="${cx(i)}" data-y="${ly(r.l)}" data-label="${r.label}" data-value="${names.line} ${fmtLine(r.l)} · ${names.bar} ${fmt(r.b)}"></rect>`);
  const label = `${title}: ${list.map((r) => `${r.label} ${names.line} ${fmtLine(r.l)}, ${names.bar} ${fmt(r.b)}`).join("; ")}`;
  const table = html`<details data-chart-values><summary>${lang === "en" ? "Values" : "الأرقام"}</summary><table class="ui-table"><thead><tr><th scope="col">${heads[0]}</th><th scope="col">${names.line}</th><th scope="col">${names.bar}</th></tr></thead><tbody>${list.map((r) => html`<tr><th scope="row" dir="auto">${r.label}</th><td dir="ltr">${fmtLine(r.l)}</td><td dir="ltr">${fmt(r.b)}</td></tr>`)}</tbody></table></details>`;
  return html`<figure class="ui-chart trend-chart combo-chart" data-chart="${name}">${barGrad(`ui-combo-${name}`, true)}<ul class="ui-legend row"><li><i class="brand"></i><span>${names.bar}</span></li><li><i class="s2"></i><span>${names.line}</span></li></ul><svg viewBox="0 0 ${W} 240" role="img" aria-label="${label}" dir="ltr">${guides}${bars}<path class="line alt" pathLength="1" d="${path}"></path><line class="cross" x1="0" x2="0" y1="${top}" y2="${base}"></line><circle class="pt" r="5" cx="0" cy="0"></circle>${hits}</svg><span class="ui-tip" aria-hidden="true"></span>${table}</figure>`;
}

function sparkline(values, label) {
  if (values?.length < 2 || !values?.some(Boolean)) return "";
  const max = Math.max(1, ...values);
  const points = values.map((v, i) => `${1 + i * 84 / Math.max(1, values.length - 1)},${29 - Math.round(v / max * 24)}`).join(" ");
  return html`<svg class="metric-spark" viewBox="0 0 86 34" role="img" aria-label="${label}: ${values.join(", ")}"><title>${label}: ${values.join(", ")}</title><polyline points="${points}" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
}

// Each point represents one complete seven-day date range, oldest first.
function trendChart(rows, lang) {
  const en = lang === "en";
  const step = Math.max(1, Math.ceil(Math.max(...rows.flatMap(r => [r.value, r.previous])) / 4));
  const x = i => 46 + i * 74;
  const y = v => 190 - v * 42 / step;
  const path = key => rows.map((r,i) => `${i ? "L" : "M"}${x(i)} ${y(r[key])}`).join(" ");
  const current = en ? "Last 8 weeks" : "آخر ٨ أسابيع";
  const previous = en ? "Previous 8 weeks" : "الـ٨ أسابيع السابقة";
  return html`<div class="trend-key"><span>${current}</span><span>${previous}</span></div>
  <figure class="ui-chart trend-chart" data-chart="dash-weekly">
  <svg viewBox="0 0 610 230" dir="ltr" role="group" aria-label="${current}">
    <defs><linearGradient id="lead-fill" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".20"/><stop offset="1" stop-color="currentColor" stop-opacity=".015"/></linearGradient></defs>
    ${[0,1,2,3,4].map(i => html`<path class="chart-guides" d="M46 ${y(i*step)}H564"/><text x="34" y="${y(i*step)+5}" text-anchor="end">${compact.format(i*step)}</text>`)}
    <path fill="url(#lead-fill)" d="${path("value")} L564 190H46Z"/>
    <path class="comparison" d="${path("previous")}"/>
    <path class="line" pathLength="1" d="${path("value")}"/>
    ${rows.map((r,i) => html`<circle class="prior-dot" cx="${x(i)}" cy="${y(r.previous)}" r="4"/><circle class="trend-dot" cx="${x(i)}" cy="${y(r.value)}" r="5"/>
    <text class="trend-date" text-anchor="middle" x="${x(i)}" y="217">${r.end}</text>`)}
    <line class="cross" y1="14" y2="190"/><circle class="pt" r="6"/>
    ${rows.map((r,i) => html`<a class="chart-link" href="${r.href}" aria-label="${r.label}: ${r.value}"><rect class="hit" data-x="${x(i)}" data-y="${y(r.value)}" data-label="${r.label}" data-value="${r.value} · ${previous}: ${r.previous}" x="${x(i)-35}" width="70" y="6" height="218"/></a>`)}
  </svg><span class="ui-tip" aria-hidden="true"></span>
  ${valuesTable(rows.map(r => [html`<a href="${r.href}">${r.label}</a>`, `${r.value} / ${r.previous}`]), [en ? "Week" : "الأسبوع", en ? "Current / previous" : "الحالي / السابق"], lang)}</figure>`;
}

module.exports = { sparkline, trendChart, bars, columns, segbar, hbars, combo };
