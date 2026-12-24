// web/static/app/extras.js — part of app.js (served joined, see web/appScript.js): the separate blocks: side menu and the web feature pack.

/* Side menu groups: the browser remembers which are open. The page works without this (details/summary). */
(function () {
  var KEY = "wh-nav-";
  function get(k) { try { return window.localStorage.getItem(KEY + k); } catch (e) { return null; } }
  function set(k, v) { try { window.localStorage.setItem(KEY + k, v); } catch (e) { /* blocked: stay as is */ } }
  function sync(d) { var s = d.querySelector("summary"); if (s) s.setAttribute("aria-expanded", d.open ? "true" : "false"); }
  function init() {
    document.querySelectorAll(".sidemenu details.side-group").forEach(function (d) {
      var saved = get(d.getAttribute("data-group"));
      // The group holding the page you are on stays open whatever was saved.
      if (saved === "0" && !d.querySelector('[aria-current="page"]')) d.open = false;
      else if (saved === "1") d.open = true;
      sync(d);
      d.addEventListener("toggle", function () { set(d.getAttribute("data-group"), d.open ? "1" : "0"); sync(d); });
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();


// Text boxes follow what is typed: Arabic sits at the right edge, English at the left, whatever the page's language.
(function () {
  "use strict";
  function mark(root) {
    var boxes = (root || document).querySelectorAll("textarea:not([dir]), input[type=text]:not([dir]), input[type=search]:not([dir])");
    for (var i = 0; i < boxes.length; i++) boxes[i].setAttribute("dir", "auto");
  }
  document.addEventListener("DOMContentLoaded", function () { mark(document); });
  document.addEventListener("htmx:afterSwap", function (e) { mark(e.target); });
})();

// A message about to be sent to a client: the broker can edit it and switch its language (the Arabic and English copies sit on the box).
(function () {
  "use strict";
  document.addEventListener("change", function (e) {
    var sel = e.target && e.target.matches && e.target.matches("[data-msg-lang]") ? e.target : null;
    if (!sel) return;
    var box = sel.closest("[data-msg-box], #share-media") || document;
    var ta = box.querySelector("textarea[data-share-copy]");
    var text = ta && ta.getAttribute("data-" + sel.value);
    if (ta && text) ta.value = text;
  });
  // WhatsApp gets what is in the box at the moment of the tap.
  document.addEventListener("click", function (e) {
    var a = e.target.closest ? e.target.closest("[data-send-whatsapp]") : null;
    if (!a) return;
    var ta = (a.closest("[data-msg-box]") || document).querySelector("textarea[data-share-copy]");
    var base = a.getAttribute("data-wa-base") || "https://wa.me/";
    if (ta) a.href = base.split("?")[0] + "?text=" + encodeURIComponent(ta.value);
  });
})();

// Import review: a tab or page link reloads the whole review (it can take a while on a big file). The click shows a bar at the
// top, dims the page and turns every button off until the next page arrives, so nothing is pressed twice.
(function () {
  "use strict";
  var links = "nav[data-kind-nav] a, nav[data-pager] a";
  function busy() {
    document.documentElement.classList.add("nav-busy");
    [].forEach.call(document.querySelectorAll("form button, form input[type=submit], nav[data-kind-nav] a, nav[data-pager] a"), function (b) {
      b.setAttribute("data-was-disabled", b.disabled ? "1" : "0");
      if (b.tagName === "A") b.setAttribute("aria-disabled", "true"); else b.disabled = true;
    });
  }
  function idle() {
    document.documentElement.classList.remove("nav-busy");
    [].forEach.call(document.querySelectorAll("[data-was-disabled]"), function (b) {
      if (b.tagName === "A") b.removeAttribute("aria-disabled"); else b.disabled = b.getAttribute("data-was-disabled") === "1";
      b.removeAttribute("data-was-disabled");
    });
  }
  document.addEventListener("click", function (e) {
    var a = e.target && e.target.closest ? e.target.closest(links) : null;
    if (!a || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || a.getAttribute("aria-disabled") === "true") return;
    if (document.documentElement.classList.contains("nav-busy")) { e.preventDefault(); return; }
    setTimeout(busy, 0); // after the click is handled, so the link still opens
  });
  window.addEventListener("pageshow", idle); // back button: the page comes from the cache with the bar still on
})();

/* ---- Web feature pack ---- */
(function () {
  // Shared empty state: "Try again" reloads the page.
  document.addEventListener("click", function (e) {
    var b = e.target && e.target.closest && e.target.closest("[data-retry]");
    if (b) location.reload();
  });
  // First-time tips (mirrors the app's CoachMark): shown once per broker and per browser session; dismissal is remembered per broker.
  // Same key as the app: wehdathub.coach:<id>:<brokerId>. Storage can be blocked: then no tip rather than a tip on every visit.
  function initCoach() {
    var tips = document.querySelectorAll("[data-coach]");
    if (!tips.length) return;
    try {
      if (sessionStorage.getItem("wehdathub.coach.shown")) return;
      for (var i = 0; i < tips.length; i++) {
        var t = tips[i];
        var key = "wehdathub.coach:" + t.getAttribute("data-coach") + ":" + t.getAttribute("data-coach-broker");
        if (localStorage.getItem(key)) continue;
        t.hidden = false;
        sessionStorage.setItem("wehdathub.coach.shown", "1");
        localStorage.setItem(key, "1");
        return;
      }
    } catch (err) { /* storage unreadable: skip */ }
  }
  document.addEventListener("click", function (e) {
    var b = e.target && e.target.closest && e.target.closest("[data-coach-dismiss]");
    if (b) b.closest("[data-coach]").hidden = true;
  });
  initCoach();
  document.addEventListener("htmx:afterSettle", initCoach);
  Array.prototype.forEach.call(document.querySelectorAll("form[data-instant] button[type=submit]"), function (b) { b.hidden = true; });
  // Optimistic switches: a switch inside <form data-instant> saves at once; the thumb has already moved, and rolls back with a message if the save fails.
  document.addEventListener("change", function (e) {
    var sw = e.target;
    var form = sw && sw.matches && sw.matches("input[role=switch]") && sw.closest("form[data-instant]");
    if (!form || sw.disabled) return;
    var body = new URLSearchParams(new FormData(form));
    sw.disabled = true;
    sw.setAttribute("data-saving", "");
    sw.setAttribute("aria-busy", "true");
    fetch(form.getAttribute("action"), { method: "POST", body: body, headers: { "X-Requested-With": "fetch" }, credentials: "same-origin", redirect: "error" })
      .then(function (r) {
        if (r.status !== 204) throw new Error("save");
        window.whToast(document.documentElement.lang === "en" ? "Saved." : "اتحفظت.");
      })
      .catch(function () { sw.checked = !sw.checked; window.whToast(form.getAttribute("data-instant-fail"), true); })
      .finally(function () {
        sw.disabled = false;
        sw.removeAttribute("data-saving");
        sw.removeAttribute("aria-busy");
      });
  });
})();

// After a save on Home (the server's "homeChanged" event): one line says what happened; the sections reload themselves.
// If the pressed row is gone, focus goes to its section's heading instead of the top of the page.
(function () {
  var pending = null;
  document.body.addEventListener("homeChanged", function (e) {
    var d = (e && e.detail) || {};
    var undo = d.undo && window.htmx ? { label: d.undo.label, run: function () {
      var t = document.querySelector("[data-today] input[name=_csrf], input[name=_csrf]");
      window.htmx.ajax("POST", d.undo.url, { swap: "none", source: document.body, values: { _csrf: t ? t.value : "", event: d.undo.event, home: "1" } });
    } } : null;
    if (d.notice && window.whToast) window.whToast(d.notice, !!d.bad, undo);
    var from = document.activeElement && document.activeElement.closest && document.activeElement.closest("[data-live-leads], [data-today], [data-home-priorities]");
    pending = from ? (from.hasAttribute("data-live-leads") ? "[data-live-leads]" : from.hasAttribute("data-today") ? "[data-today]" : "[data-home-priorities]") : null;
  });
  document.addEventListener("htmx:afterSettle", function () {
    if (!pending) return;
    var a = document.activeElement;
    if (a && a !== document.body && document.contains(a)) { pending = null; return; }
    var head = document.querySelector(pending + " h2");
    pending = null;
    if (head) head.focus({ preventScroll: true });
  });
})();

// Refresh the small Home queue without replacing search input or interrupting a keyboard action.
(function () {
  if (!document.querySelector("[data-home-priorities]")) return;
  function refresh() {
    var panel = document.querySelector("[data-home-priorities]");
    if (panel && !document.hidden && !panel.contains(document.activeElement)) {
      panel.dispatchEvent(new Event("refreshPriorities"));
    }
  }
  setInterval(refresh, 60000);
  document.addEventListener("visibilitychange", refresh);
  window.addEventListener("pageshow", function (event) { if (event.persisted) refresh(); });
})();
// Rows that open smoothly (details[data-ease]): height and content ease in together and close a little faster; one row of a data-ease
// group is open at a time. The same timing as the app (src/motion.ts). Without this script, or with reduced motion, they simply open.
(function () {
  "use strict";
  var OPEN = { duration: 220, easing: "cubic-bezier(0.33, 1, 0.68, 1)" }, CLOSE = { duration: 150, easing: OPEN.easing };
  var still = window.matchMedia("(prefers-reduced-motion: reduce)");
  function set(d, open) {
    var body = d.querySelector("summary + *");
    if (d.easing) d.easing.cancel();
    if (still.matches || !body || !body.animate) { d.open = open; d.removeAttribute("data-closing"); return; }
    d.toggleAttribute("data-closing", !open);
    if (open) d.open = true;
    var full = { height: body.offsetHeight + "px", opacity: 1, overflow: "hidden", paddingBlock: getComputedStyle(body).paddingBlock }, none = { height: "0px", opacity: 0, overflow: "hidden", paddingBlock: "0px" };
    var run = d.easing = body.animate(open ? [none, full] : [full, none], open ? OPEN : CLOSE);
    run.onfinish = function () { d.easing = null; if (!open) { d.open = false; d.removeAttribute("data-closing"); } };
  }
  document.addEventListener("click", function (e) {
    var s = e.target.closest && e.target.closest("details[data-ease] > summary");
    if (!s) return;
    e.preventDefault();
    var d = s.parentNode, open = !d.open || d.hasAttribute("data-closing");
    if (open) document.querySelectorAll('details[data-ease="' + d.getAttribute("data-ease") + '"][open]').forEach(function (other) { if (other !== d) set(other, false); });
    set(d, open);
  });
})();
// Shared menus close when you tap outside them.
(function () {
  "use strict";
  document.addEventListener("click", function (e) {
    // A tap on the dimmed page behind a phone sheet lands on the details element itself.
    document.querySelectorAll("details:is(.ui-menu, .tip, .workspace-filters)[open]").forEach(function (m) { if (e.target === m || !m.contains(e.target)) m.open = false; });
  });
})();
// Interactive Questions guide (/app/guide?tab=questions): live search, category chips and role filter.
(function () {
  "use strict";
  var root = document.querySelector("[data-qhelp-root]");
  if (!root) return;
  var input = root.querySelector("[data-qhelp-search]");
  var roleBtn = root.querySelector("[data-qhelp-role]");
  var cats = root.querySelectorAll("[data-qhelp-cat]");
  var groups = root.querySelectorAll("[data-qhelp-group]");
  var empty = root.querySelector("[data-qhelp-empty]");
  var totalEl = root.querySelector("[data-qhelp-total]");
  var myRole = root.getAttribute("data-qhelp-my-role") || "";
  var onlyMine = Boolean(myRole);
  var activeCat = "";

  function apply() {
    var q = ((input && input.value) || "").trim().toLowerCase();
    var grandTotal = 0;
    var shownTotal = 0;
    for (var i = 0; i < groups.length; i++) {
      var group = groups[i];
      var id = group.getAttribute("data-qhelp-group");
      var items = group.querySelectorAll("[data-qhelp-item]");
      var roleCount = 0;
      var matchCount = 0;
      for (var j = 0; j < items.length; j++) {
        var item = items[j];
        var roleOk = !onlyMine || !myRole || item.getAttribute("data-who").indexOf(myRole) >= 0;
        if (roleOk) roleCount++;
        var textOk = !q || item.getAttribute("data-search").indexOf(q) >= 0;
        var show = roleOk && textOk;
        item.hidden = !show;
        if (show) matchCount++;
      }
      grandTotal += roleCount;
      var badge = root.querySelector('[data-qhelp-cat-count="' + id + '"]');
      if (badge) badge.textContent = String(roleCount);
      var catOk = !activeCat || activeCat === id;
      var showGroup = catOk && matchCount > 0;
      group.hidden = !showGroup;
      if (showGroup) {
        shownTotal += matchCount;
        if (q || activeCat) group.open = true;
      }
    }
    if (totalEl) totalEl.textContent = String(grandTotal);
    if (empty) empty.hidden = shownTotal > 0;
  }

  if (input) input.addEventListener("input", apply);
  if (roleBtn) {
    roleBtn.addEventListener("click", function () {
      onlyMine = !onlyMine;
      roleBtn.setAttribute("aria-pressed", onlyMine ? "true" : "false");
      roleBtn.textContent = roleBtn.getAttribute(onlyMine ? "data-l-mine" : "data-l-all");
      apply();
    });
  }
  for (var c = 0; c < cats.length; c++) {
    cats[c].addEventListener("click", function () {
      activeCat = this.getAttribute("data-qhelp-cat") || "";
      for (var k = 0; k < cats.length; k++) {
        var on = cats[k] === this;
        cats[k].classList.toggle("on", on);
        cats[k].setAttribute("aria-pressed", on ? "true" : "false");
      }
      apply();
    });
  }
  apply();
})();

// Activate the enclosing CSS radio tab panel when jumping to an in-page anchor (e.g. #viewing, #follow-up, #merge).
(function () {
  "use strict";
  function revealAnchor(hash) {
    if (!hash || hash.length < 2) return false;
    var target = document.getElementById(decodeURIComponent(hash.slice(1)));
    if (!target) return false;
    // A row that opens shows its content before the page moves to it.
    for (var row = target.closest("details"); row; row = row.parentElement.closest("details")) row.open = true;
    var panel = target.closest(".tab-panel[data-tab]");
    // Only a target inside a closed tab needs help; any other anchor (the skip link to #main) keeps the browser's own
    // jump, which also moves keyboard focus.
    if (!panel) return false;
    var radio = document.getElementById(panel.getAttribute("data-tab"));
    if (radio && radio.type === "radio") radio.checked = true;
    requestAnimationFrame(function () { target.scrollIntoView({ behavior: "smooth", block: "start" }); });
    return true;
  }
  document.addEventListener("click", function (e) {
    var link = e.target.closest ? e.target.closest('a[href^="#"]') : null;
    if (!link) return;
    var href = link.getAttribute("href");
    if (revealAnchor(href)) {
      if (history && history.replaceState) history.replaceState(null, "", href);
      e.preventDefault();
    }
  });
  window.addEventListener("hashchange", function () { revealAnchor(location.hash); });
  document.addEventListener("DOMContentLoaded", function () { if (location.hash) revealAnchor(location.hash); });
})();

// Ask: a new mode starts empty, so nothing from the other mode stays on screen or is sent with the next question.
document.addEventListener("change", function (e) {
  var pick = e.target;
  if (pick && pick.matches && pick.matches(".assistant-mode-pick select") && document.querySelector("[data-assistant-report]")) location.assign("/app/ask?mode=" + encodeURIComponent(pick.value));
});
