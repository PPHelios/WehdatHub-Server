// web/static/app/telegram.js — part of app.js (served joined, see web/appScript.js): Telegram Mini App and theme.
  // Mini App sign-in (/app/tg): Telegram puts its signed initData in the URL fragment as tgWebAppData.
  (function () {
    var box = document.getElementById("tg-signin");
    if (!box) return;
    var fail = function () { var p = box.querySelector("[data-tg-status]"); if (p) p.hidden = false; };
    var data = new URLSearchParams(location.hash.slice(1)).get("tgWebAppData");
    if (!data) return fail();
    var framed = "0";
    try { framed = window.top !== window.self ? "1" : "0"; } catch (e) { framed = "1"; }
    fetch("/app/tg/session", {
      method: "POST",
      credentials: "same-origin",
      body: new URLSearchParams({ initData: data, framed: framed, next: box.getAttribute("data-next") || "/app/" })
    })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { if (j && j.next) location.replace(j.next); else fail(); })
      .catch(fail);
  })();

  // Theme: the Mini App follows Telegram's light or dark theme (its colours come in the URL fragment when Telegram
  // opens the page, kept for the session); elsewhere the phone's setting applies through CSS.
  (function () {
    var params = null;
    try {
      var m = /tgWebAppThemeParams=([^&]+)/.exec(location.hash);
      if (m) sessionStorage.setItem("tgTheme", decodeURIComponent(m[1]));
      params = JSON.parse(sessionStorage.getItem("tgTheme") || "null");
    } catch (err) { params = null; }
    var bg = params && params.bg_color;
    if (!bg || !/^#[0-9a-f]{6}$/i.test(bg)) return;
    var n = parseInt(bg.slice(1), 16);
    var lum = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
    document.documentElement.setAttribute("data-theme", lum < 0.5 ? "dark" : "light");
    document.documentElement.setAttribute("data-tg-theme", lum < 0.5 ? "dark" : "light");
  })();
  // Appearance: System (the phone's, or Telegram's) unless the user picked Light or Dark on the More page; kept on this device.
  (function () {
    var root = document.documentElement;
    function stored() { try { return localStorage.getItem("theme") || "system"; } catch (e) { return "system"; } }
    function apply(v) {
      if (v === "light" || v === "dark") root.setAttribute("data-theme", v);
      else if (root.getAttribute("data-tg-theme")) root.setAttribute("data-theme", root.getAttribute("data-tg-theme"));
      else if (window.whTheme) window.whTheme.apply("system");
      else root.removeAttribute("data-theme");
      document.querySelectorAll("[data-theme-set]").forEach(function (b) { b.setAttribute("aria-pressed", String(b.getAttribute("data-theme-set") === v)); });
    }
    apply(stored());
    document.addEventListener("click", function (e) {
      var b = e.target.closest && e.target.closest("[data-theme-set]");
      if (!b) return;
      var v = b.getAttribute("data-theme-set");
      try { localStorage.setItem("theme", v); } catch (err) { /* private window: the choice lasts this page only */ }
      apply(v);
    });
  })();
  // Telegram Mini App bridge (no SDK: the CSP allows only our own scripts). Telegram's Back button goes back a page,
  // its Main button presses the page's main action ([data-tg-main], the first one not hidden), and the safe area
  // Telegram reports pads the page. Outside Telegram nothing here runs.
  (function () {
    var inTg = false;
    try {
      if (/tgWebAppData=|tgWebAppPlatform=/.test(location.hash)) sessionStorage.setItem("tgApp", "1");
      inTg = sessionStorage.getItem("tgApp") === "1";
    } catch (err) { inTg = /tgWebAppPlatform=/.test(location.hash); }
    if (!inTg) return;
    var root = document.documentElement;
    root.classList.add("tg-app");
    function post(type, data) {
      var body = JSON.stringify(data || {});
      try {
        if (window.TelegramWebviewProxy && window.TelegramWebviewProxy.postEvent) window.TelegramWebviewProxy.postEvent(type, body);
        else if (window.external && "notify" in window.external) window.external.notify(JSON.stringify({ eventType: type, eventData: data || {} }));
        else if (window.parent !== window) window.parent.postMessage(JSON.stringify({ eventType: type, eventData: data || {} }), "https://web.telegram.org");
      } catch (err) { /* not inside Telegram after all */ }
    }
    var handlers = {};
    function receive(type, data) { if (handlers[type]) handlers[type](data || {}); }
    window.Telegram = window.Telegram || {};
    window.Telegram.WebView = window.Telegram.WebView || {};
    window.Telegram.WebView.receiveEvent = receive;
    window.addEventListener("message", function (e) {
      if (e.origin !== "https://web.telegram.org") return;
      try { var m = typeof e.data === "string" ? JSON.parse(e.data) : e.data; if (m && m.eventType) receive(m.eventType, m.eventData); } catch (err) { /* not ours */ }
    });
    var home = location.pathname === "/app/" || location.pathname === "/app";
    post("web_app_setup_back_button", { is_visible: !home });
    // Telegram's native Back: go to the page's own ← Back link (same as tapping it). iPhone's history.back() can do
    // nothing inside Telegram, so it is only the fallback for a page with no such link.
    handlers.back_button_pressed = function () {
      var link = document.querySelector("a[data-back]");
      if (link && link.href && new URL(link.href).origin === location.origin && link.href !== location.href) { location.href = link.href; return; }
      if (history.length > 1) history.back(); else location.href = "/app/";
    };
    function shown(el) { return el && !el.disabled && !el.closest("[hidden]") && !el.closest("details:not([open])"); }
    function mainTarget() {
      var all = document.querySelectorAll("[data-tg-main]");
      for (var i = 0; i < all.length; i++) if (shown(all[i])) return all[i];
      // No marked button: a page with exactly one primary save button in a POST form gets it as the Main button.
      var subs = document.querySelectorAll("main form[method=post] button[type=submit]:not(.secondary):not(.link):not(.quiet):not(.danger):not([data-confirm]):not([data-no-tg-main])");
      var ok = [];
      for (var j = 0; j < subs.length; j++) if (shown(subs[j])) ok.push(subs[j]);
      return ok.length === 1 ? ok[0] : null;
    }
    function refreshMain() {
      var el = mainTarget();
      var css = getComputedStyle(root);
      if (!el) { post("web_app_setup_main_button", { is_visible: false }); root.classList.remove("tg-main-on"); return; }
      post("web_app_setup_main_button", { is_visible: true, is_active: true, text: (el.textContent || "").trim().slice(0, 64), color: css.getPropertyValue("--brand").trim() || "#2b7bd6", text_color: "#ffffff" });
      root.classList.add("tg-main-on");
    }
    handlers.main_button_pressed = function () { var el = mainTarget(); if (el) el.click(); };
    // Download an image inside Telegram: the link would open the picture in a browser, so ask Telegram to save the file itself.
    document.addEventListener("click", function (e) {
      var a = e.target && e.target.closest ? e.target.closest("a[data-download-image]") : null;
      if (!a) return;
      e.preventDefault();
      post("web_app_request_file_download", { url: new URL(a.getAttribute("href"), location.href).href, file_name: a.getAttribute("data-download-name") || "image.jpg" });
    }, true);
    function pad(name, d) { ["top", "bottom", "left", "right"].forEach(function (k) { if (typeof d[k] === "number") root.style.setProperty("--tg-" + name + "-" + k, d[k] + "px"); }); }
    handlers.safe_area_changed = function (d) { pad("safe", d); };
    handlers.content_safe_area_changed = function (d) { pad("content", d); };
    post("web_app_request_safe_area");
    post("web_app_request_content_safe_area");
    post("web_app_ready");
    post("web_app_expand");
    // Telegram's own bars take the page's background (our design tokens), so the Mini App looks like the website, not a frame around it.
    function chrome() {
      var m = /(\d+)[, ]+(\d+)[, ]+(\d+)/.exec(getComputedStyle(document.body).backgroundColor || "");
      if (!m) return;
      var hex = "#" + [1, 2, 3].map(function (i) { return ("0" + Number(m[i]).toString(16)).slice(-2); }).join("");
      post("web_app_set_header_color", { color: hex });
      post("web_app_set_background_color", { color: hex });
      post("web_app_set_bottom_bar_color", { color: hex });
    }
    chrome();
    try { new MutationObserver(chrome).observe(root, { attributes: true, attributeFilter: ["data-theme"] }); } catch (err) { /* no observer: the colours stay as first set */ }
    refreshMain();
    document.addEventListener("steps:change", refreshMain);
    document.addEventListener("htmx:load", refreshMain);
  })();
  var EN = document.documentElement.lang === "en";
