// Charts grow when scrolled into view (bars, meters, lines of class "line"). CSS does the motion (app.css, "Motion").
// Does nothing when the person asked for reduced motion or the browser has no IntersectionObserver: charts just show.
(function () {
  if (!("IntersectionObserver" in window) || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  var SEL = ".bars, .chart, .meter, .trend-chart, .metric-spark, .ui-prog:not(.live-lead-time), .ui-kpi-prog";
  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) {
      if (!e.isIntersecting) return;
      io.unobserve(e.target);
      e.target.classList.add("chart-in");
      // Progress bars start empty and fill to their value.
      e.target.querySelectorAll("progress[data-to]").forEach(function (p) { p.value = Number(p.getAttribute("data-to")); });
    });
  }, { threshold: 0.2 });
  function arm(root) {
    root.querySelectorAll(SEL).forEach(function (el) {
      if (el.classList.contains("chart-armed")) return;
      el.querySelectorAll(".bar").forEach(function (b, i) { b.style.setProperty("--i", i); });
      el.querySelectorAll("polyline.line, path.line, .metric-spark polyline").forEach(function (l) { l.setAttribute("pathLength", "1"); });
      el.querySelectorAll("progress").forEach(function (p) { p.setAttribute("data-to", p.value); p.value = 0; });
      el.classList.add("chart-armed");
      io.observe(el);
    });
  }
  arm(document);
  document.addEventListener("htmx:afterSwap", function (e) { arm(e.target); });
})();
