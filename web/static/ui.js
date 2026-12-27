// ui.js: motion, count-up, segmented thumbs and chart tooltips for the ui- components (ui.css).
// Does nothing on a page without that markup. No inline styles, no innerHTML with data (CSP).
(function () {
  var RM = matchMedia("(prefers-reduced-motion: reduce)").matches, last = new Map();
  var io = "IntersectionObserver" in window && !RM ? new IntersectionObserver(function (es) { es.forEach(function (e) { if (!e.isIntersecting) return; io.unobserve(e.target); requestAnimationFrame(function () { e.target.classList.add("is-in"); }); }); }, { threshold: 0.25 }) : null;
  function show(n, el) { return Math.round(n).toLocaleString("en-US") + (el.getAttribute("data-count-suffix") || ""); }
  function tween(el) {
    var to = +el.getAttribute("data-count-to"), key = el.getAttribute("data-count-key"), from = last.has(key) ? last.get(key) : 0;
    last.set(key, to);
    if (RM || from === to) { el.textContent = show(to, el); return; }
    var t0 = performance.now(), dur = from ? 600 : 900;
    (function f(t) { var p = Math.min(1, (t - t0) / dur); el.textContent = show(from + (to - from) * (1 - Math.pow(1 - p, 3)), el); if (p < 1) requestAnimationFrame(f); })(t0);
    if (from) { var host = el.closest(".ui-kpi, .ui-counter, .ui-mini-head") || el; host.classList.remove("ui-flash"); void host.offsetWidth; host.classList.add("ui-flash"); }
  }
  function seg(s) {
    var on = s.querySelector('[aria-current="page"]'), th = s.querySelector(".ui-seg-thumb");
    if (!on || !th) return;
    th.style.setProperty("--w", on.offsetWidth + "px");
    var o = on.getBoundingClientRect(), r = s.getBoundingClientRect(), rtl = getComputedStyle(s).direction === "rtl";
    th.style.setProperty("--x", (rtl ? o.right - r.right + 3 : o.left - r.left - 3) + "px"); // offset from inline-start, RTL-safe
    s.classList.add("is-ready");
  }
  function arm(root, fresh) {
    root.querySelectorAll(fresh ? ".ui-chart:not(.is-armed)" : ".ui-chart").forEach(function (c) {
      c.classList.remove("is-in");
      c.querySelectorAll("[data-i]").forEach(function (b) { b.style.setProperty("--i", b.getAttribute("data-i")); });
      if (!io || c.offsetParent === null) return; // hidden tab: armed when its tab opens
      c.classList.add("is-armed"); void c.getBoundingClientRect(); io.observe(c);
    });
    root.querySelectorAll("[data-count-to]").forEach(function (el) { if (el.offsetParent !== null || !el.closest("[hidden]")) tween(el); });
    root.querySelectorAll(".ui-seg[data-seg]").forEach(seg);
  }
  document.addEventListener("pointerover", function (e) {
    var hit = e.target.closest && e.target.closest(".ui-chart .hit"); if (!hit) return;
    var fig = hit.closest(".ui-chart"), svg = fig.querySelector("svg"), k = svg.getBoundingClientRect().width / svg.viewBox.baseVal.width, x = +hit.getAttribute("data-x"), y = +hit.getAttribute("data-y");
    var cross = fig.querySelector(".cross"), pt = fig.querySelector(".pt"), tip = fig.querySelector(".ui-tip");
    cross.setAttribute("x1", x); cross.setAttribute("x2", x); pt.setAttribute("cx", x); pt.setAttribute("cy", y);
    var label = document.createElement("span"), value = document.createElement("b");
    label.textContent = hit.getAttribute("data-label"); value.textContent = hit.getAttribute("data-value");
    tip.replaceChildren(label, value);
    tip.style.setProperty("left", x * k + "px"); tip.style.setProperty("top", y * k + "px");
    fig.classList.add("is-hover");
  });
  document.addEventListener("pointerout", function (e) { var f = e.target.closest && e.target.closest(".ui-chart"); if (f && !f.contains(e.relatedTarget)) f.classList.remove("is-hover"); });
  // Remember the numbers on screen before a swap, so the next count-up starts from them.
  document.addEventListener("htmx:beforeSwap", function (e) {
    var t = e.detail && e.detail.target; if (!t || !t.querySelectorAll) return;
    t.querySelectorAll("[data-count-key][data-count-to]").forEach(function (el) { last.set(el.getAttribute("data-count-key"), +el.getAttribute("data-count-to")); });
  });
  // Also covers hx-swap-oob, which can land outside the element that was swapped.
  document.addEventListener("htmx:afterSettle", function () { arm(document); });
  // The owner KPI poll (ui-kpis with hx-trigger) does not run while the tab is hidden.
  document.addEventListener("htmx:beforeRequest", function (e) {
    var el = e.detail && e.detail.elt;
    if (document.hidden && el && el.closest && el.closest(".ui-kpis[hx-trigger]")) e.preventDefault();
  });
  // Cross-page fade (ui.css P28): a quick second navigation aborts the first transition; swallow that rejection so it is not an uncaught page error.
  window.addEventListener("pagereveal", function (e) { var vt = e.viewTransition; if (vt) { vt.ready.catch(function () {}); vt.finished.catch(function () {}); vt.updateCallbackDone.catch(function () {}); } });
  // A row of page tabs that scrolls on a phone opens with the current tab in view.
  document.querySelectorAll('.ui-tabbar.hub-tabs [aria-current="page"]').forEach(function (a) {
    var bar = a.parentNode, i = a.getBoundingClientRect(), b = bar.getBoundingClientRect();
    if (i.left < b.left || i.right > b.right) bar.scrollLeft += i.left + i.width / 2 - b.left - b.width / 2; // same sum in RTL and LTR
  });
  // Radio tabs show a panel with no htmx swap: arm the charts that were hidden until now (a #hash link opens a tab too).
  document.addEventListener("change", function (e) { if (e.target.classList && e.target.classList.contains("tab-radio")) arm(document, true); });
  window.addEventListener("hashchange", function () { arm(document, true); });
  arm(document);
  window.addEventListener("load", function () { arm(document, true); }); // app.js may open a #hash tab after this script ran
  // File boxes: the browser writes "Choose File" in its own language, so each one gets our words and shows the chosen name.
  function files() {
    var en = document.documentElement.lang === "en";
    document.querySelectorAll('.has-tabbar input[type="file"]').forEach(function (input) {
      if (input.hidden || input.closest(".ui-file, .ui-dropzone, .ui-btn, .sr-only, [data-own-file]") || !input.offsetParent && getComputedStyle(input).display === "none") return;
      var box = document.createElement("span"), pick = document.createElement("span"), name = document.createElement("bdi");
      box.className = "ui-file"; pick.className = "ui-btn quiet sm"; name.className = "ui-file-name"; pick.setAttribute("aria-hidden", "true");
      pick.textContent = input.multiple ? (en ? "Choose files" : "اختار ملفات") : en ? "Choose a file" : "اختار ملف";
      input.before(box); box.append(pick, name, input);
      function show() {
        var n = input.files.length;
        name.textContent = !n ? (en ? "Nothing chosen yet" : "لسه مفيش ملف") : n === 1 ? input.files[0].name : en ? n + " files" : n + " ملفات";
        box.classList.toggle("is-picked", n > 0);
      }
      input.addEventListener("change", show);
      if (input.form) input.form.addEventListener("reset", function () { setTimeout(show); });
      show();
    });
  }
  files();
  document.addEventListener("htmx:afterSettle", files);
  document.addEventListener("click", function (e) { if (e.target.closest && e.target.closest("[data-print]")) window.print(); });
})();
