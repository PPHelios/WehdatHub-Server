// lib/qr.js — QR code as one inline SVG path, built in memory (no disk, no external service, colours from CSS).
"use strict";

const qrcode = require("qrcode-generator");

// shortcut: QR encodes the raw store URL; add a /app/get redirect if links must change after printing.
function toSvg(text, label = "QR") {
  const q = qrcode(0, "M");
  q.addData(String(text));
  q.make();
  const n = q.getModuleCount();
  let d = "";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
  const alt = String(label).replace(/[&<>"]/g, "");
  return `<svg viewBox="0 0 ${n} ${n}" role="img" aria-label="${alt}" class="ui-qr" shape-rendering="crispEdges"><path class="ui-qr-dark" d="${d}"/></svg>`;
}

module.exports = { toSvg };
