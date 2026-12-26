// web/static/app/core.js — part of app.js (served joined, see web/appScript.js): requests, request IDs, session, copy, confirm, speed and error reporting.
  // Features the agency owner switched off (body[data-ai-off]): their buttons are grayed out with a hint below.
  function grayOutAi(root) {
    var off = (document.body.getAttribute("data-ai-off") || "").split(",");
    if (!off[0]) return;
    var hint = document.body.getAttribute("data-ai-off-hint") || "";
    (root || document).querySelectorAll("[data-ai]").forEach(function (el) {
      if (off.indexOf(el.getAttribute("data-ai")) < 0 || el.hasAttribute("data-ai-off")) return;
      el.setAttribute("data-ai-off", "");
      // The search bar's round button also sends typed text: it stays usable, only its voice side is off (see listen()).
      if (el.hasAttribute("data-mic")) return;
      el.setAttribute("aria-disabled", "true");
      if (el.tagName === "BUTTON") el.disabled = true;
      if (el.tagName === "A") el.removeAttribute("href");
      el.classList.add("ai-off");
      var note = document.createElement("small");
      note.className = "muted ai-off-hint";
      note.textContent = hint;
      el.insertAdjacentElement("afterend", note);
    });
  }
  document.addEventListener("DOMContentLoaded", function () { grayOutAi(document); });
  document.addEventListener("htmx:afterSwap", function (e) { grayOutAi(e.target || document); });
  var meta = document.querySelector('meta[name="csrf-token"]');
  // One-time request IDs: each action carries an ID, so the server runs a repeat of it (double tap, retry) only once.
  function newRid() {
    var a = new Uint8Array(12);
    (window.crypto || window.msCrypto).getRandomValues(a);
    var s = "";
    for (var i = 0; i < a.length; i++) s += ("0" + a[i].toString(16)).slice(-2);
    return s;
  }
  document.addEventListener("htmx:configRequest", function (e) {
    if (meta) e.detail.headers["X-CSRF-Token"] = meta.content;
    var m = (e.detail.verb || "").toLowerCase();
    if (m && m !== "get" && e.detail.elt) {
      if (!e.detail.elt.__rid) e.detail.elt.__rid = newRid();
      e.detail.headers["X-Request-Id"] = e.detail.elt.__rid;
    }
  });
  // A finished request frees its ID, so the next real action on the same button is a new one.
  document.addEventListener("htmx:afterRequest", function (e) { if (e.detail && e.detail.elt) e.detail.elt.__rid = null; });
  document.addEventListener("submit", function (e) {
    var form = e.target;
    if (!form || !form.getAttribute || (form.getAttribute("method") || "").toLowerCase() !== "post" || form.hasAttribute("hx-post")) return;
    var f = form.querySelector("input[name=_rid]");
    if (!f) { f = document.createElement("input"); f.type = "hidden"; f.name = "_rid"; form.appendChild(f); }
    if (!f.value) f.value = newRid();
  }, true);
  window.addEventListener("pageshow", function () {
    var all = document.querySelectorAll("input[name=_rid]");
    for (var i = 0; i < all.length; i++) all[i].value = "";
  });
  // A page left open: when it comes back into view, take the session's current token (a sign-in elsewhere in this
  // browser replaces it) or go to sign-in and back here once the session has ended.
  var lastCheck = Date.now();
  function refreshToken() {
    if (!meta || document.visibilityState === "hidden" || Date.now() - lastCheck < 60000) return;
    lastCheck = Date.now();
    fetch("/app/csrf", { credentials: "same-origin", headers: { Accept: "application/json" }, redirect: "manual" })
      .then(function (r) {
        if (r.status === 200) return r.json();
        if (r.type === "opaqueredirect" || r.status === 401 || r.status === 303) location.href = "/app/login?next=" + encodeURIComponent(location.pathname + location.search);
        return null;
      })
      .then(function (d) {
        if (!d || !d.csrf || d.csrf === meta.content) return;
        meta.content = d.csrf;
        var inputs = document.querySelectorAll('input[name="_csrf"]');
        for (var i = 0; i < inputs.length; i++) inputs[i].value = d.csrf;
        var boxes = document.querySelectorAll("[data-csrf]");
        for (var j = 0; j < boxes.length; j++) boxes[j].setAttribute("data-csrf", d.csrf);
      })
      .catch(function () {});
  }
  document.addEventListener("visibilitychange", refreshToken);
  window.addEventListener("focus", refreshToken);
  // [data-copy="#id"] copies that field's value (intake and invite links). data-copy="" or "self" copies the
  // [data-copy-src] inside the nearest [data-copy-scope] (the shared WhatsApp fallback). data-copy-fail = toast text on failure.
  document.addEventListener("click", function (e) {
    var btn = e.target.closest ? e.target.closest("[data-copy]") : null;
    if (!btn) return;
    var sel = btn.getAttribute("data-copy");
    var scope = !sel || sel === "self" ? btn.closest("[data-copy-scope]") : null;
    var field = scope ? scope.querySelector("[data-copy-src]") : document.querySelector(sel);
    if (!field) return;
    var text = field.value || field.textContent || "";
    var done = function () { var t = btn.textContent; btn.textContent = "✅"; setTimeout(function () { btn.textContent = t; }, 1500); };
    var fail = function () { var m = btn.getAttribute("data-copy-fail"); if (m && window.whToast) window.whToast(m); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () { field.select && field.select(); fail(); });
    else if (field.select) { field.select(); try { document.execCommand("copy"); done(); } catch (err) { fail(); } }
  });
  // Document reading: the exact credit cost (pages picked, pages already read are free) before the button is pressed.
  (function () {
    var form = document.querySelector("form[data-ai-read]");
    if (!form || !window.fetch || !window.FormData) return;
    var note = form.querySelector("[data-ai-estimate]");
    var cost = form.querySelector("[data-estimate-cost]");
    var timer = null;
    var run = function () {
      var files = form.querySelector('input[type="file"]');
      if (!files || !files.files.length) return;
      var url = (form.getAttribute("action") || location.href).replace(/\/read$/, "/estimate");
      fetch(url, { method: "POST", body: new FormData(form), credentials: "same-origin", headers: { Accept: "application/json" } })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          if (note && d.text) note.textContent = d.text;
          if (cost) cost.textContent = d.ok ? "(" + d.credits + ")" : "";
          // A large read asks for a yes with the page count and cost.
          var flag = form.querySelector("[data-confirmed]");
          if (d.ok && d.confirm) { form.setAttribute("data-confirm", d.text); if (flag) flag.value = "1"; }
          else { form.removeAttribute("data-confirm"); if (flag) flag.value = "0"; }
        })
        .catch(function () {});
    };
    form.addEventListener("input", function () { clearTimeout(timer); timer = setTimeout(run, 400); });
    form.addEventListener("change", function () { clearTimeout(timer); timer = setTimeout(run, 400); });
  })();
  // <form data-confirm="…">: ask before a step that can't be undone from the page (deactivating a broker).
  document.addEventListener("submit", function (e) {
    var by = e.submitter && e.submitter.getAttribute && e.submitter.getAttribute("data-confirm");
    if (e.defaultPrevented && e.target && e.target.hasAttribute("hx-confirm")) return;
    var msg = by || (e.target && e.target.getAttribute && e.target.getAttribute("data-confirm"));
    var amt = e.target && e.target.getAttribute && e.target.getAttribute("data-confirm-amount");
    var rec = amt && e.target.querySelector && e.target.querySelector('input[name="received"]');
    if (msg && amt && rec && String(rec.value || "").trim() !== "" && Number.isFinite(Number(rec.value))) msg = msg.replace(amt, Number(rec.value).toLocaleString("en-US"));
    if (msg && !window.confirm(msg)) e.preventDefault();
  });
  // Taps (call, WhatsApp, share) and how long the main pages take to show, counted on our server (web/routes/beacon.js).
  function beacon(events) {
    if (!meta || document.body.hasAttribute("data-sample")) return;
    try {
      fetch("/app/beacon", {
        method: "POST",
        credentials: "same-origin",
        keepalive: true,
        headers: { "Content-Type": "application/json", "X-CSRF-Token": meta.content },
        body: JSON.stringify({ events: events })
      }).catch(function () {});
    } catch (e) {}
  }
  var TAPS = [
    ['a[href^="tel:"]', "call_tap"],
    ['a[href*="wa.me/"], [data-wa-base]', "whatsapp_tap"],
    ["[data-share-media]", "unit_share"],
    ["[data-share-image]", "flyer_share"]
  ];
  document.addEventListener("click", function (e) {
    if (!e.target.closest) return;
    for (var i = 0; i < TAPS.length; i++) if (e.target.closest(TAPS[i][0])) return beacon([{ event: TAPS[i][1] }]);
  }, true);
  document.addEventListener("submit", function (e) {
    if (e.target.matches && e.target.matches("[data-share-form]")) beacon([{ event: "unit_share" }]);
  }, true);
  // Every page slower than 3 seconds, and 1 in 10 of the others.
  var SCREENS = [[/^\/app\/?$/, "home"], [/^\/app\/units\/?$/, "units"], [/^\/app\/units\/[^/]*\d[^/]*$/, "unit"], [/^\/app\/leads\/?$/, "leads"], [/^\/app\/leads\/[^/]*\d[^/]*$/, "lead"], [/^\/app\/search\/?$/, "search"]];
  var screen = SCREENS.filter(function (s) { return s[0].test(location.pathname); })[0];
  if (screen && window.performance && performance.getEntriesByType) {
    var paint = 0;
    try {
      new PerformanceObserver(function (l) { var all = l.getEntries(); paint = all[all.length - 1].startTime; }).observe({ type: "largest-contentful-paint", buffered: true });
    } catch (e) {}
    window.addEventListener("load", function () {
      setTimeout(function () {
        var nav = performance.getEntriesByType("navigation")[0];
        if (!nav) return;
        var ms = Math.round(Math.max(paint, nav.loadEventEnd));
        if (ms > 3000 || Math.random() < 0.1) beacon([{ event: "screen_load", ms: ms, meta: { screen: screen[1] } }]);
      }, 1000);
    });
  }
  // Script errors from our own files go to the server (lib/errorReports.js), at most 5 per page.
  var sentErrors = 0;
  function reportError(message, file, line, stack) {
    if (!meta || sentErrors >= 5) return;
    if (file && file.indexOf(location.origin + "/app/") !== 0) return; // extensions, other sites
    sentErrors++;
    try {
      fetch("/app/client-error", {
        method: "POST",
        credentials: "same-origin",
        keepalive: true,
        headers: { "Content-Type": "application/json", "X-CSRF-Token": meta.content },
        body: JSON.stringify({ message: String(message || "").slice(0, 500), file: file || "", line: line || 0, stack: stack ? String(stack).slice(0, 2000) : "", page: location.pathname })
      }).catch(function () {});
    } catch (e) {}
  }
  window.addEventListener("error", function (e) {
    if (e.filename) reportError(e.message, e.filename, e.lineno, e.error && e.error.stack);
  });
  window.addEventListener("unhandledrejection", function (e) {
    var r = e.reason || {};
    var stack = r.stack || "";
    if (stack.indexOf(location.origin + "/app/") === -1) return;
    reportError(r.message || String(r), location.origin + "/app/static/app.js", 0, stack);
  });
  function online() {
    document.body.classList.toggle("is-offline", !navigator.onLine);
  }
  window.addEventListener("online", online);
  window.addEventListener("offline", online);
  document.addEventListener("DOMContentLoaded", online);
  // Saving with no network: keep the page and what was typed, instead of the browser's own error page.
  document.addEventListener("submit", function (e) {
    if (navigator.onLine !== false || String(e.target.method).toLowerCase() !== "post" || !window.whToast) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    window.whToast(document.documentElement.lang === "en" ? "No internet. Nothing was saved; try again when you are back." : "مفيش إنترنت. مفيش حاجة اتحفظت؛ جرّب تاني لما يرجع.", true);
  }, true);
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("/app/sw.js", { scope: "/app/" }).catch(function () {});
      syncPush();
    });
  }


  // Notes (1000 characters), searches and questions (data-warn-limit): warn and hold the send instead of the browser silently
  // cutting what was typed or pasted.
  function noteLimit(el) {
    if (!el.matches || !el.matches('textarea[maxlength="1000"], input[maxlength="1000"], [data-warn-limit][maxlength]')) return;
    el.setAttribute("data-limit", el.getAttribute("maxlength"));
    el.removeAttribute("maxlength");
  }
  function checkNote(el) {
    var limit = el.getAttribute && Number(el.getAttribute("data-limit"));
    if (!limit) return;
    var over = el.value.length - limit;
    var msg = over > 0 ? (document.documentElement.lang === "en" ? "Too long: remove " + over + " characters (" + limit + " at most)." : "النص طويل: شيل " + over + " حرف (الحد " + limit + ").") : "";
    el.setCustomValidity(msg);
    var note = el.nextElementSibling;
    if (!note || !note.hasAttribute("data-limit-warning")) {
      if (!msg) return;
      note = document.createElement("small");
      note.className = "muted";
      note.setAttribute("data-limit-warning", "");
      note.setAttribute("role", "alert");
      el.insertAdjacentElement("afterend", note);
    }
    note.textContent = msg;
  }
  function noteLimits(root) {
    (root.querySelectorAll ? root : document).querySelectorAll('[maxlength="1000"], [data-warn-limit][maxlength]').forEach(function (el) { noteLimit(el); checkNote(el); });
  }
  document.addEventListener("DOMContentLoaded", function () { noteLimits(document); });
  document.addEventListener("htmx:afterSwap", function (e) { noteLimits(e.target || document); });
  // Capture phase, before a paste: a field added later loses its cut too.
  document.addEventListener("focusin", function (e) { noteLimit(e.target); }, true);
  document.addEventListener("input", function (e) { checkNote(e.target); }, true);
