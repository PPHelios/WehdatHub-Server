// board.js: pointer drag for the lead board (/app/leads/board). The card lifts, a ghost follows the pointer by transform,
// the other cards slide (FLIP) to open a gap, the card settles into its slot. The move itself is the card's own
// form.bmove (htmx POST, CSRF, version): this file only sets its stage select and submits it. No inline styles (CSP).
"use strict";
// Pure helpers (unit-tested): which column is nearest to x, and which slot y falls in.
function pickCol(rects, x) {
  var best = -1, bd = Infinity;
  rects.forEach(function (r, i) { var d = x < r.left ? r.left - x : x > r.right ? x - r.right : 0; if (d < bd) { bd = d; best = i; } });
  return best;
}
function pickIndex(mids, y) { for (var i = 0; i < mids.length; i++) if (y < mids[i]) return i; return mids.length; }
if (typeof module !== "undefined") module.exports = { pickCol: pickCol, pickIndex: pickIndex };

if (typeof document !== "undefined") (function () {
  var RM = matchMedia("(prefers-reduced-motion: reduce)").matches, EN = document.documentElement.lang === "en";
  var EASE = "cubic-bezier(.2,.8,.2,1)", wait = null, st = null, pend = null;
  var $$ = function (r, s) { return Array.prototype.slice.call(r.querySelectorAll(s)); };

  function snap(root) { var m = new Map(); $$(root, ".bcard").forEach(function (c) { m.set(c, c.getBoundingClientRect()); }); return m; }
  function flip(first) {
    if (RM) return;
    first.forEach(function (a, el) {
      var b = el.getBoundingClientRect(), dx = a.left - b.left, dy = a.top - b.top;
      if (el.isConnected && (dx || dy) && el.animate) el.animate([{ transform: "translate(" + dx + "px," + dy + "px)" }, { transform: "none" }], { duration: 180, easing: EASE });
    });
  }
  function note(text) {
    var host = document.getElementById("board"); if (!host) return;
    var p = document.createElement("p"); p.className = "card notice warn ui-bnote"; p.setAttribute("role", "status"); p.textContent = text;
    host.insertBefore(p, host.firstChild); setTimeout(function () { p.remove(); }, 3500);
  }
  function restore(s, card) {
    var first = snap(document); s.srcOl.insertBefore(card, s.srcNext && s.srcNext.parentNode === s.srcOl ? s.srcNext : null); flip(first);
  }
  // Save the card where it sits. Returns "same" (nothing to save), "closed" (stage not movable from here) or "sent".
  function commit(card, src) {
    var col = card.closest(".bcol"), stage = col && col.getAttribute("data-stage");
    var form = card.querySelector("form.bmove"), select = form && form.querySelector("select[name=stage]");
    if (!select || select.value === stage) return "same";
    if (!select.querySelector('option[value="' + stage + '"]')) return "closed";
    pend = { card: card, select: select, prev: select.value, src: src };
    select.value = stage;
    card.style.setProperty("view-transition-name", "moved-card");
    form.requestSubmit ? form.requestSubmit() : form.submit();
    return "sent";
  }

  function place() {
    var board = st.board, cols = $$(board, ".bcol"), i = pickCol(cols.map(function (c) { return c.getBoundingClientRect(); }), st.x);
    if (i < 0) return;
    cols.forEach(function (c, j) { c.classList.toggle("ui-bcol-over", j === i); });
    var ol = cols[i].querySelector("ol"), sibs = Array.prototype.filter.call(ol.children, function (c) { return c !== st.card; });
    var base = ol.getBoundingClientRect().top - ol.offsetTop; // layout position, ignores the sliding transforms
    var before = sibs[pickIndex(sibs.map(function (c) { return base + c.offsetTop + c.offsetHeight / 2; }), st.y)] || null;
    if (st.card.parentNode === ol && st.card.nextElementSibling === before) return;
    var first = snap(board); first.delete(st.card);
    ol.insertBefore(st.card, before); flip(first);
  }
  function tick() {
    if (!st) return;
    var br = st.board.getBoundingClientRect(), E = 64, v = st.x < br.left + E ? -(br.left + E - st.x) / E : st.x > br.right - E ? (st.x - br.right + E) / E : 0;
    if (v) st.board.scrollLeft += Math.sign(v) * Math.min(1, Math.abs(v)) * 16; // scrollLeft grows to the right in LTR and RTL alike
    var h = innerHeight, dy = st.y < 70 ? -(70 - st.y) / 70 : st.y > h - 70 ? (st.y - h + 70) / 70 : 0;
    if (dy) scrollBy(0, Math.sign(dy) * Math.min(1, Math.abs(dy)) * 18);
    place(); st.raf = requestAnimationFrame(tick);
  }
  function follow() { st.ghost.style.setProperty("transform", "translate3d(" + (st.x - st.ox) + "px," + (st.y - st.oy) + "px,0) rotate(2deg) scale(1.03)"); }

  function begin() {
    var w = wait, card = w.card, r = card.getBoundingClientRect(); clearTimeout(w.timer); wait = null;
    var g = card.cloneNode(true);
    $$(g, "form,details").forEach(function (n) { n.remove(); });
    g.removeAttribute("data-lead"); g.removeAttribute("tabindex"); g.className = "bcard ui-bghost"; g.setAttribute("aria-hidden", "true");
    g.style.setProperty("width", r.width + "px"); g.style.setProperty("height", r.height + "px");
    st = { card: card, ghost: g, board: card.closest("[data-board]"), x: w.x, y: w.y, ox: w.x - r.left, oy: w.y - r.top, pid: w.pid, srcOl: card.parentNode, srcNext: card.nextElementSibling };
    document.body.appendChild(g); follow();
    card.classList.add("ui-bph"); document.documentElement.classList.add("ui-bdragging");
    try { document.documentElement.setPointerCapture(w.pid); } catch (e) { /* the document listeners still get the events */ }
    st.raf = requestAnimationFrame(tick);
  }
  function end(cancel) {
    var s = st; st = null; cancelAnimationFrame(s.raf);
    document.documentElement.classList.remove("ui-bdragging");
    $$(document, ".ui-bcol-over").forEach(function (c) { c.classList.remove("ui-bcol-over"); });
    var card = s.card, res = cancel ? "same" : commit(card, s);
    if (res === "closed") note(EN ? "Mark Lost from the lead page." : "«ضاع» من صفحة الليد.");
    if (res === "same" || res === "closed") restore(s, card);
    var r = card.getBoundingClientRect(), g = s.ghost, from = g.style.getPropertyValue("transform");
    var done = function () { g.remove(); card.classList.remove("ui-bph"); };
    if (RM || !g.animate) return done();
    g.classList.add("ui-bsettle");
    g.animate([{ transform: from }, { transform: "translate3d(" + r.left + "px," + r.top + "px,0)" }], { duration: 200, easing: EASE }).onfinish = done;
    g.style.setProperty("transform", "translate3d(" + r.left + "px," + r.top + "px,0)");
    var stop = function (e) { e.preventDefault(); e.stopPropagation(); }; // the release must not follow the card's link
    document.addEventListener("click", stop, true); setTimeout(function () { document.removeEventListener("click", stop, true); }, 60);
  }

  document.addEventListener("pointerdown", function (e) {
    if (st || wait || e.button) return;
    var card = e.target.closest && e.target.closest("[data-board] .bcard");
    if (!card || !card.querySelector("form.bmove") || e.target.closest("details,form,select,button,input,textarea")) return;
    wait = { card: card, x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, pid: e.pointerId, touch: e.pointerType === "touch" };
    if (wait.touch) wait.timer = setTimeout(function () { if (wait) begin(); }, 220); // a quick swipe still scrolls the columns
  });
  document.addEventListener("pointermove", function (e) {
    var p = st || wait; if (!p || e.pointerId !== p.pid) return;
    p.x = e.clientX; p.y = e.clientY;
    if (st) return follow();
    var d = Math.hypot(p.x - p.x0, p.y - p.y0);
    if (p.touch) { if (d > 8) { clearTimeout(p.timer); wait = null; } } else if (d > 5) begin();
  });
  function up(e) {
    if (wait && e.pointerId === wait.pid) { clearTimeout(wait.timer); wait = null; }
    if (st && e.pointerId === st.pid) end(e.type === "pointercancel");
  }
  document.addEventListener("pointerup", up);
  document.addEventListener("pointercancel", up);
  // Stop the browser's own link/image drag and the touch context menu from stealing the gesture; hold the page still while dragging.
  document.addEventListener("dragstart", function (e) { if (e.target.closest && e.target.closest("[data-board] .bcard")) e.preventDefault(); });
  document.addEventListener("contextmenu", function (e) { if ((st || wait) && e.target.closest && e.target.closest("[data-board]")) e.preventDefault(); });
  document.addEventListener("touchmove", function (e) { if (st) e.preventDefault(); }, { passive: false });

  // Keyboard: focus a card (Tab), then Arrow to the neighbouring column. Columns mirror in RTL, so the arrows do too.
  document.addEventListener("keydown", function (e) {
    var card = e.target.classList && e.target.classList.contains("bcard") && e.target.closest("[data-board]") ? e.target : null;
    if (!card || (e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.altKey || e.ctrlKey || e.metaKey) return;
    var board = card.closest("[data-board]"), cols = $$(board, ".bcol"), i = cols.indexOf(card.closest(".bcol"));
    var next = cols[i + ((e.key === "ArrowRight") === (getComputedStyle(board).direction !== "rtl") ? 1 : -1)];
    if (!next) return;
    e.preventDefault();
    var first = snap(board), s = { srcOl: card.parentNode, srcNext: card.nextElementSibling };
    next.querySelector("ol").insertBefore(card, next.querySelector("ol").firstChild); flip(first);
    var res = commit(card, s);
    if (res === "closed") { note(EN ? "Mark Lost from the lead page." : "«ضاع» من صفحة الليد."); restore(s, card); }
    card.focus({ preventScroll: true });
  });

  // A refused move leaves the board as it was (app.js already says so): glide the card back to where it came from.
  function failed(e) {
    if (!pend || !(e.target.closest && e.target.closest("[data-board] .bmove"))) return;
    var p = pend; pend = null; p.select.value = p.prev; p.card.style.removeProperty("view-transition-name");
    if (p.src && p.src.srcOl.isConnected) restore(p.src, p.card); // back to the original index (restore flips)
  }
  document.addEventListener("htmx:responseError", failed);
  document.addEventListener("htmx:sendError", failed);
  document.addEventListener("htmx:afterSettle", function () { pend = null; });
})();
