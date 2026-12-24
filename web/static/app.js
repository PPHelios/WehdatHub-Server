// WehdatHub web app client: CSRF header for htmx, offline banner, service worker (scope /app/).
(function () {
  "use strict";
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
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("/app/sw.js", { scope: "/app/" }).catch(function () {});
      syncPush();
    });
  }

  // Web push (settings page): subscribe this browser and send the endpoint as form fields.
  function b64ToBytes(b64) {
    var s = atob(b64.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64.length + 3) % 4));
    var out = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }
  function bytesToB64(buf) {
    var s = "";
    var b = new Uint8Array(buf);
    for (var i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function tr(en, ar) { return document.documentElement.lang === "en" ? en : ar; }
  // A passkey needs the phone to check the person; with no screen lock the browser refuses, so say what to do.
  function noLock() { return tr("This device could not check it is you. Set a screen lock (PIN, fingerprint or face) and try again, or sign in with the code instead.", "الجهاز ما قدرش يتأكد إنه إنت. فعّل قفل الشاشة (PIN أو بصمة أو وش) وجرب تاني، أو ادخل بالكود بدل كده."); }
  function post(path, fields) {
    var body = new URLSearchParams(fields);
    return fetch(path, { method: "POST", credentials: "same-origin", headers: { "X-CSRF-Token": meta ? meta.content : "" }, body: body });
  }
  function sendSub(sub) {
    return post("/app/push/subscribe", { endpoint: sub.endpoint, p256dh: bytesToB64(sub.getKey("p256dh")), auth: bytesToB64(sub.getKey("auth")) });
  }
  // Alerts belong to a sign-in: after a new one, a browser that already allowed them registers again, once.
  function syncPush() {
    if (!meta || !("PushManager" in window) || !window.Notification || Notification.permission !== "granted") return;
    var mark = meta.content.slice(0, 8);
    try { if (localStorage.getItem("aq-push-for") === mark) return; } catch (e) { return; }
    navigator.serviceWorker.ready.then(function (reg) { return reg.pushManager.getSubscription(); }).then(function (sub) {
      return sub ? sendSub(sub) : null;
    }).then(function (r) { if (!r || r.ok) localStorage.setItem("aq-push-for", mark); }).catch(function () {});
  }
  document.addEventListener("click", function (e) {
    var btn = e.target.closest ? e.target.closest("[data-push]") : null;
    if (!btn) return;
    var box = document.getElementById("push");
    var status = box && box.querySelector("[data-push-status]");
    var say = function (t) { if (status) status.textContent = t; };
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) return say(tr("This browser can't receive notifications (on iPhone: add the site to the home screen first).", "المتصفح ده مش بيستقبل إشعارات (على الآيفون: ضيف الموقع للشاشة الرئيسية الأول)."));
    navigator.serviceWorker.ready.then(function (reg) {
      if (btn.getAttribute("data-push") === "disable") {
        return reg.pushManager.getSubscription().then(function (sub) {
          if (!sub) return say(tr("Off.", "اتقفل."));
          return post("/app/push/unsubscribe", { endpoint: sub.endpoint }).then(function () { return sub.unsubscribe(); }).then(function () { say(tr("Off.", "اتقفل.")); });
        });
      }
      return Notification.requestPermission().then(function (perm) {
        if (perm !== "granted") return say(tr("Notifications are blocked in this browser's settings.", "الإشعارات مقفولة من إعدادات المتصفح."));
        return reg.pushManager
          .subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(box.getAttribute("data-vapid")) })
          .then(function (sub) {
            return sendSub(sub);
          })
          .then(function (r) { say(r && r.ok ? tr("✅ On.", "✅ اتفتح.") : tr("Could not turn on.", "معرفناش نفتحه.")); });
      });
    }).catch(function () { say(tr("Could not turn on.", "معرفناش نفتحه.")); });
  });
  // Passkeys (R6): add one in Settings (#passkeys), sign in with one on the sign-in page (#passkey-login).
  // Registration sends getPublicKey() (SPKI) and getAuthenticatorData(), so the server parses no CBOR.
  var hasPasskeys = !!(window.PublicKeyCredential && navigator.credentials);
  // WhatsApp sign-in: shows progress until the code is sent. It never signs in; the typed code does.
  (function () {
    var box = document.querySelector("[data-wa-login-poll]");
    if (!box) return;
    var token = box.getAttribute("data-poll-token");
    var csrf = box.getAttribute("data-csrf");
    var ttlMin = parseInt(box.getAttribute("data-expires-minutes"), 10) || 15;
    var deadline = Date.now() + ttlMin * 60000;
    var statusEl = box.querySelector("[data-wa-status]");
    var retryEl = box.querySelector("[data-wa-retry]");
    var stopped = false;
    var failures = 0;
    var maxFailures = 5;
    var say = function (key) {
      if (statusEl) statusEl.textContent = box.getAttribute("data-" + key + "-msg") || key;
    };
    var stop = function (key) {
      stopped = true;
      say(key);
      if (retryEl) retryEl.hidden = false;
    };
    var poll = function () {
      if (stopped) return;
      var remaining = deadline - Date.now();
      if (remaining <= 0) return stop("expired");
      if (document.hidden) return setTimeout(poll, 5000);
      var ac = typeof AbortController === "function" ? new AbortController() : null;
      var reqTimer = ac ? setTimeout(function () { ac.abort(); }, Math.min(10000, remaining)) : null;
      fetch("/app/login/whatsapp/status", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ _csrf: csrf, pollToken: token }),
        signal: ac ? ac.signal : undefined
      }).then(function (r) {
        if (reqTimer) clearTimeout(reqTimer);
        if (r.status === 403) { stop("csrf"); return null; }
        if (r.status === 429) { setTimeout(poll, (parseInt(r.headers.get("Retry-After"), 10) || 30) * 1000); return null; }
        if (!r.ok) throw new Error("http_" + r.status);
        failures = 0;
        return r.json();
      }).then(function (data) {
        if (!data || stopped) return;
        if (data.status === "code_sent") {
          stopped = true;
          say("code_sent");
          var input = box.querySelector("input[name=code]");
          if (input) input.focus();
          return;
        }
        if (data.status === "pending") return setTimeout(poll, 5000);
        if (data.status === "mismatch") { say("mismatch"); return setTimeout(poll, 5000); }
        stop(data.status);
      }).catch(function () {
        if (reqTimer) clearTimeout(reqTimer);
        if (stopped) return;
        if (Date.now() >= deadline) return stop("expired");
        failures += 1;
        if (failures >= maxFailures) return stop("error");
        setTimeout(poll, 5000);
      });
    };
    setTimeout(poll, 3000);
  })();
  function pkSay(box, t) { var p = box && box.querySelector("[data-passkey-status]"); if (p) p.textContent = t; }
  document.addEventListener("DOMContentLoaded", function () {
    var box = document.getElementById("passkey-login");
    if (box && hasPasskeys) box.hidden = false;
  });
  document.addEventListener("click", function (e) {
    var btn = e.target.closest ? e.target.closest("[data-passkey-register]") : null;
    if (!btn) return;
    var box = document.getElementById("passkeys");
    if (!hasPasskeys) return pkSay(box, tr("This browser can't use passkeys.", "المتصفح ده مش بيدعم مفاتيح المرور."));
    btn.disabled = true;
    post("/app/passkey/register/options", {})
      .then(function (r) { return r.ok ? r.json() : Promise.reject(new Error("options")); })
      .then(function (o) {
        o.challenge = b64ToBytes(o.challenge);
        o.user.id = b64ToBytes(o.user.id);
        o.excludeCredentials = (o.excludeCredentials || []).map(function (c) { return { type: c.type, id: b64ToBytes(c.id) }; });
        return navigator.credentials.create({ publicKey: o });
      })
      .then(function (cred) {
        var res = cred.response;
        if (!res.getPublicKey || !res.getAuthenticatorData) throw new Error("unsupported");
        return post("/app/passkey/register", {
          credentialId: bytesToB64(cred.rawId),
          clientDataJSON: bytesToB64(res.clientDataJSON),
          authenticatorData: bytesToB64(res.getAuthenticatorData()),
          publicKey: bytesToB64(res.getPublicKey()),
          alg: String(res.getPublicKeyAlgorithm())
        });
      })
      .then(function (r) { if (r.ok) return location.reload(); return r.json().catch(function () { return {}; }).then(function (j) { pkSay(box, j.error === "user_verification" ? noLock() : tr("Could not add the passkey.", "معرفناش نضيف مفتاح المرور.")); }); })
      .catch(function (err) { pkSay(box, err && err.message === "unsupported" ? tr("This browser can't add passkeys here; try Chrome or Safari.", "المتصفح ده مش بيضيف مفاتيح مرور هنا، جرب Chrome أو Safari.") : noLock()); })
      .then(function () { btn.disabled = false; });
  });
  document.addEventListener("click", function (e) {
    var btn = e.target.closest ? e.target.closest("[data-passkey-login]") : null;
    if (!btn) return;
    var box = document.getElementById("passkey-login");
    var csrf = box.getAttribute("data-csrf");
    var send = function (path, fields) {
      fields._csrf = csrf;
      return fetch(path, { method: "POST", credentials: "same-origin", body: new URLSearchParams(fields) });
    };
    btn.disabled = true;
    btn.classList.add("busy");
    send("/app/passkey/login/options", {})
      .then(function (r) { return r.ok ? r.json() : Promise.reject(new Error("options")); })
      .then(function (o) { o.challenge = b64ToBytes(o.challenge); return navigator.credentials.get({ publicKey: o }); })
      .then(function (cred) {
        var res = cred.response;
        return send("/app/passkey/login", {
          credentialId: bytesToB64(cred.rawId),
          clientDataJSON: bytesToB64(res.clientDataJSON),
          authenticatorData: bytesToB64(res.authenticatorData),
          signature: bytesToB64(res.signature),
          userHandle: res.userHandle ? bytesToB64(res.userHandle) : "",
          next: box.getAttribute("data-next") || "/app/"
        });
      })
      .then(function (r) { return r.ok ? r.json() : Promise.reject(new Error("refused")); })
      .then(function (j) { location.replace(j.next || "/app/"); })
      .catch(function () { pkSay(box, tr("Passkey sign-in didn't work. Make sure the phone has a screen lock and passkeys are on in Settings, or sign in with the code instead.", "الدخول بمفتاح المرور ما نفعش. اتأكد إن الموبايل عليه قفل شاشة وإن مفاتيح المرور شغالة من الإعدادات، أو ادخل بالكود بدل كده.")); btn.disabled = false; btn.classList.remove("busy"); });
  });
  // Unit photos to a client (/app/units/<code>/share-media): files through the share sheet, one tap to WhatsApp.
  document.addEventListener("click", function (e) {
    var btn = e.target.closest ? e.target.closest("[data-share-media]") : null;
    if (!btn) return;
    var box = document.getElementById("share-media");
    var status = box && box.querySelector("[data-share-status]");
    var say = function (t) { if (status) status.textContent = t; };
    var imgs = box ? box.querySelectorAll("[data-share-photo]") : [];
    btn.disabled = true;
    Promise.all(Array.prototype.map.call(imgs, function (img, i) {
      return fetch(img.getAttribute("src"), { credentials: "same-origin" })
        .then(function (r) { return r.ok ? r.blob() : null; })
        .then(function (b) { return b ? new File([b], "photo-" + (i + 1) + ".jpg", { type: b.type || "image/jpeg" }) : null; });
    })).then(function (files) {
      files = files.filter(Boolean);
      var ta = box.querySelector("textarea[data-share-copy]");
      var data = { files: files, text: (ta ? ta.value : box.getAttribute("data-share-text")) || "" };
      // Some apps (WhatsApp on Android) drop the text sent with photos, so the description is copied first: paste it after the photos.
      try { if (navigator.clipboard && data.text) navigator.clipboard.writeText(data.text).then(function () { say(document.documentElement.lang === "en" ? "Description copied: paste it under the photos if it is missing." : "الوصف اتنسخ: الصقه تحت الصور لو مش ظاهر."); }, function () {}); } catch (e) { /* the text is also on the page */ }
      if (!files.length) return say("No photos could be loaded.");
      if (!navigator.canShare || !navigator.canShare({ files: files })) return say("This browser can't share photos. Long-press a photo to save it.");
      return navigator.share(data).catch(function (err) {
        if (err && err.name === "AbortError") return;
        // Some apps refuse text with files: try the photos alone.
        return navigator.share({ files: files });
      });
    }).catch(function () { say("Sharing didn't work here. Long-press a photo to save it."); })
      .then(function () { btn.disabled = false; });
  });
  // Prepare ad (/app/units/<code>/ad): the options apply on change; copy, share and download use the picked photos (fetched one
  // at a time, light on the server). Each action sends one usage event (names and counts only, POST /app/usage-events).
  (function () {
    var en = document.documentElement.lang === "en";
    function usage(event, fields) {
      if (!meta) return;
      var body = new URLSearchParams(Object.assign({ event: event }, fields || {}));
      try { fetch("/app/usage-events", { method: "POST", credentials: "same-origin", keepalive: true, headers: { "X-CSRF-Token": meta.content }, body: body }).catch(function () {}); } catch (e) {}
    }
    document.addEventListener("change", function (e) {
      var form = e.target.closest && e.target.closest("[data-ad-options]");
      if (form) form.submit();
      // Ads page, Logo tab: the sample photo follows the choices before saving.
      var logoForm = e.target.closest && e.target.closest("[data-ad-logo-form]");
      var img = logoForm && logoForm.querySelector("[data-logo-preview]");
      if (img) {
        var q = new URLSearchParams();
        ["position", "size", "opacity"].forEach(function (k) {
          var el = logoForm.querySelector("[name=" + k + "]:checked") || logoForm.querySelector("input[type=range][name=" + k + "]");
          if (el) q.set(k, el.value);
        });
        img.src = logoForm.getAttribute("data-preview") + "?" + q.toString();
      }
    });
    function box() { return document.getElementById("ad-box"); }
    function adFields(b, extra) {
      var ta = b.querySelector("[data-ad-text]");
      return Object.assign({ platform: b.getAttribute("data-ad-platform"), lang: b.getAttribute("data-ad-lang"), logo: b.getAttribute("data-ad-logo") === "1", price: b.getAttribute("data-ad-price"), edited: ta ? ta.value !== ta.defaultValue : false }, extra || {});
    }
    function say(b, t) { var s = b.querySelector("[data-ad-status]"); if (s) s.textContent = t; }
    function picked(b) {
      return Array.prototype.filter.call(b.querySelectorAll("[data-ad-photo]"), function (c) { return c.checked; })
        .map(function (c) { return c.parentNode.querySelector("img").getAttribute("data-src"); });
    }
    function fetchFiles(b, urls) {
      var files = [];
      var name = b.getAttribute("data-ad-name") || "unit";
      return urls.reduce(function (p, url, i) {
        return p.then(function () {
          return fetch(url, { credentials: "same-origin" }).then(function (r) { return r.ok ? r.blob() : null; }).then(function (blob) {
            if (blob) files.push(new File([blob], name + "-" + (i + 1) + ".jpg", { type: blob.type || "image/jpeg" }));
          });
        });
      }, Promise.resolve()).then(function () { return files; });
    }
    function copyText(b) {
      var ta = b.querySelector("[data-ad-text]");
      var text = ta ? ta.value : "";
      if (!navigator.clipboard || !text) return Promise.resolve(false);
      return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return false; });
    }
    document.addEventListener("click", function (e) {
      var b = box();
      if (!b || !e.target.closest) return;
      // Portals: the title and each language's description are copied one by one (they go in separate fields).
      var one = e.target.closest("[data-ad-copy-el]");
      if (one) {
        var el = document.getElementById(one.getAttribute("data-ad-copy-el"));
        var value = el ? el.value : "";
        var done = navigator.clipboard && value ? navigator.clipboard.writeText(value).then(function () { return true; }, function () { return false; }) : Promise.resolve(false);
        done.then(function (ok) {
          say(b, ok ? (en ? "Copied. Paste it in the matching field." : "اتنسخ. الصقه في الخانة بتاعته.") : (en ? "Copy did not work: select the text and copy it." : "النسخ ماشتغلش: علّم النص وانسخه."));
          usage("ad_copy", adFields(b, { ok: ok, part: /title/.test(one.getAttribute("data-ad-copy-el")) ? "title" : "text" }));
        });
        return;
      }
      if (e.target.closest("[data-ad-copy]")) {
        copyText(b).then(function (ok) {
          say(b, ok ? (en ? "Text copied. Paste it in your post." : "النص اتنسخ. الصقه في البوست.") : (en ? "Copy did not work: select the text and copy it." : "النسخ ماشتغلش: علّم النص وانسخه."));
          usage("ad_copy", adFields(b, { ok: ok }));
        });
        return;
      }
      var shareBtn = e.target.closest("[data-ad-share]");
      var downBtn = e.target.closest("[data-ad-download]");
      if (!shareBtn && !downBtn) return;
      var urls = picked(b);
      if (!urls.length) return say(b, en ? "Pick at least one photo." : "اختار صورة واحدة على الأقل.");
      var btn = shareBtn || downBtn;
      btn.disabled = true;
      say(b, en ? "Preparing the photos…" : "بنجهز الصور…");
      fetchFiles(b, urls).then(function (files) {
        if (!files.length) { say(b, en ? "The photos could not be loaded." : "الصور ماتحملتش."); return false; }
        if (downBtn) {
          files.forEach(function (f) {
            var a = document.createElement("a");
            a.href = URL.createObjectURL(f);
            a.download = f.name;
            document.body.appendChild(a);
            a.click();
            setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
          });
          say(b, en ? "Photos downloaded." : "الصور اتنزلت.");
          usage("ad_download", adFields(b, { photos: files.length }));
          return true;
        }
        // Some apps drop the text sent with photos: it is copied first, so it can be pasted under them.
        return copyText(b).then(function () {
          if (!navigator.canShare || !navigator.canShare({ files: files })) {
            say(b, en ? "This browser can't share photos: use Download, then post. The text is copied." : "المتصفح ده مابيشاركش صور: نزّلها وانشر. النص اتنسخ.");
            usage("ad_share", adFields(b, { photos: files.length, ok: false, result: "unsupported" }));
            return false;
          }
          var ta = b.querySelector("[data-ad-text]");
          return navigator.share({ files: files, text: ta ? ta.value : "" }).catch(function (err) {
            if (err && err.name === "AbortError") return "cancelled";
            return navigator.share({ files: files });
          }).then(function (r) {
            say(b, r === "cancelled" ? "" : en ? "Shared. The text is also copied." : "اتشارك. والنص منسوخ كمان.");
            usage("ad_share", adFields(b, { photos: files.length, result: r === "cancelled" ? "cancelled" : "shared" }));
          });
        });
      }).catch(function () { say(b, en ? "Sharing didn't work here. Try Download." : "المشاركة ماشتغلتش هنا. جرب التنزيل."); })
        .then(function () { btn.disabled = false; });
    });
    // Send photos to a client: the agency logo on the photos, the broker's choice, remembered on this device.
    document.addEventListener("change", function (e) {
      if (!e.target.matches || !e.target.matches("[data-photo-logo]")) return;
      var on = e.target.checked;
      try { localStorage.setItem("aq_photo_logo", on ? "1" : "0"); } catch (err) {}
      Array.prototype.forEach.call(document.querySelectorAll("#share-media [data-share-photo]"), function (img) {
        img.setAttribute("src", img.getAttribute(on ? "data-branded" : "data-plain"));
      });
      usage("share_media_logo", { logo: on });
    });
    document.addEventListener("DOMContentLoaded", function () {
      var t = document.querySelector("[data-photo-logo]");
      var on = false;
      try { on = localStorage.getItem("aq_photo_logo") === "1"; } catch (err) {}
      if (!t || !on) return;
      t.checked = true;
      Array.prototype.forEach.call(document.querySelectorAll("#share-media [data-share-photo]"), function (img) { img.setAttribute("src", img.getAttribute("data-branded")); });
    });
  })();
  // A search answered from ?q= becomes its ?f= link in the history, so Back from a unit returns to the same results
  // without asking the AI again.
  document.addEventListener("DOMContentLoaded", function () {
    var el = document.querySelector("[data-search-url]");
    if (el && window.history && history.replaceState) history.replaceState(null, "", el.getAttribute("data-search-url"));
  });
  // Slow pages (data-lazy="address"): the page opens at once with a spinner, then the content is fetched and put in its place.
  (function () {
    var T = document.documentElement.lang === "ar"
      ? { fail: "ما اتحملش. جرب تاني.", retry: "حاول تاني" }
      : { fail: "It did not load.", retry: "Try again" };
    function fill(el) {
      var url = el.getAttribute("data-lazy");
      if (!url || !window.fetch) return;
      fetch(url, { credentials: "same-origin", headers: { Accept: "text/html" } })
        .then(function (r) { if (!r.ok) throw new Error(String(r.status)); return r.text(); })
        .then(function (t) {
          el.removeAttribute("data-lazy");
          el.removeAttribute("role");
          el.className = "lazy-done";
          el.innerHTML = t;
          document.dispatchEvent(new CustomEvent("lazy:loaded", { detail: el }));
        })
        .catch(function () {
          el.textContent = "";
          var p = document.createElement("p");
          p.className = "warn";
          p.textContent = T.fail + " ";
          var b = document.createElement("button");
          b.type = "button";
          b.textContent = T.retry;
          b.addEventListener("click", function () { window.location.reload(); });
          p.appendChild(b);
          el.appendChild(p);
        });
    }
    var pending = document.querySelectorAll("[data-lazy]");
    for (var i = 0; i < pending.length; i++) fill(pending[i]);
  })();
  // Search: pressing Enter or Search shows a spinner at once (the AI reading can take a moment), until the page answers.
  document.addEventListener("submit", function (e) {
    var f = e.target && e.target.closest && e.target.closest("[data-search-form]");
    if (!f) return;
    f.classList.add("is-busy");
    // The search button is locked while the answer is on its way (the page replaces itself when it arrives).
    var sb = e.submitter;
    // Locked a moment later, so the button's own name and value still go with the form.
    if (sb) setTimeout(function () { sb.disabled = true; sb.classList.add("busy"); }, 0);
  });
  // Existing photos on the edit form: the delete button marks one removed (greyed, with Undo); the hidden tick carries it to the server.
  document.addEventListener("click", function (e) {
    var btn = e.target && e.target.closest ? e.target.closest("[data-remove-photo]") : null;
    if (!btn) return;
    var li = btn.closest("li");
    var box = li && li.querySelector("input[name=remove_photo]");
    if (!box) return;
    box.checked = !box.checked;
    li.classList.toggle("removed", box.checked);
    btn.textContent = box.checked ? (EN ? "↩ Undo" : "↩ تراجع") : (EN ? "🗑 Delete" : "🗑 احذف");
  });
  // A unit card's small photo: if the small copy is not there yet (older photos), show the full photo instead, once.
  document.addEventListener("error", function (e) {
    var img = e.target;
    if (!img || img.tagName !== "IMG" || !img.classList.contains("uc-thumb")) return;
    var full = img.getAttribute("data-full");
    if (full && img.src !== full) img.src = full;
  }, true);
  // Photos from the server: a spinner until each one loads, two quiet retries, then "tap to retry". Never blocks the page.
  function watchImages(root) {
    var imgs = (root || document).querySelectorAll("ol.photo-order img[data-wait]:not([data-watched])");
    Array.prototype.forEach.call(imgs, function (img) {
      img.setAttribute("data-watched", "");
      var base = img.getAttribute("src"), tries = 0;
      if (img.complete && img.naturalWidth) return;
      img.classList.add("img-wait");
      img.addEventListener("load", function () { img.classList.remove("img-wait", "img-bad"); });
      img.addEventListener("error", function () {
        if (tries < 2) { tries++; setTimeout(function () { img.src = base + (base.indexOf("?") < 0 ? "?" : "&") + "r=" + tries; }, 700 * tries); return; }
        img.classList.remove("img-wait"); img.classList.add("img-bad"); img.title = EN ? "Tap to retry" : "دوس لإعادة المحاولة";
      });
      img.addEventListener("click", function () { if (img.classList.contains("img-bad")) { tries = 0; img.classList.remove("img-bad"); img.classList.add("img-wait"); img.src = base + (base.indexOf("?") < 0 ? "?" : "&") + "r=" + Date.now(); } });
    });
  }
  watchImages(document);
  document.addEventListener("htmx:afterSwap", function (e) { watchImages(e.target); });

  // Profile photo and logo may be 2 MB at most: a larger picture is made smaller before it is sent.
  document.addEventListener("change", function (e) {
    var input = e.target;
    var form = input && input.type === "file" && input.form;
    var file = input && input.files && input.files[0];
    if (!form || !file || file.size <= 1.9 * 1048576 || !/\/settings\/(logo|avatar)$/.test(form.getAttribute("action") || "")) return;
    if (!window.createImageBitmap || !window.DataTransfer) return;
    var save = form.querySelectorAll("button[type=submit], input[type=submit]");
    var lock = function (on) { for (var i = 0; i < save.length; i++) save[i].disabled = on; };
    lock(true);
    createImageBitmap(file).then(function (bmp) {
      var k = Math.min(1, 1024 / Math.max(bmp.width, bmp.height));
      var c = document.createElement("canvas");
      c.width = Math.round(bmp.width * k);
      c.height = Math.round(bmp.height * k);
      c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
      var type = file.type === "image/jpeg" ? "image/jpeg" : "image/webp";
      c.toBlob(function (blob) {
        if (blob) {
          var dt = new DataTransfer();
          dt.items.add(new File([blob], file.name.replace(/\.[^.]*$/, type === "image/jpeg" ? ".jpg" : ".webp"), { type: blob.type }));
          input.files = dt.files;
        }
        lock(false);
      }, type, 0.85);
    }).catch(function () { lock(false); });
  });
  // Uploads with a progress bar (forms with data-progress): the file goes up with XMLHttpRequest so the bar shows how much has
  // gone; then the server reads it. The answer replaces the page (a redirect is followed).
  var UP = document.documentElement.lang === "ar"
    ? { up: "بنحمل الملف…", read: "السيرفر بيقرا الملف…", fail: "التحميل ما نجحش. جرب تاني.", net: "في مشكلة في الاتصال. جرب تاني." }
    : { up: "Uploading…", read: "The server is reading the file…", fail: "The upload failed. Try again.", net: "A connection problem. Try again." };
  document.addEventListener("submit", function (ev) {
    var form = ev.target;
    if (!form || !form.matches || !form.matches("form[data-progress]") || ev.defaultPrevented) return;
    if (!window.XMLHttpRequest || !window.FormData) return;
    ev.preventDefault();
    var box = document.createElement("div");
    box.className = "upbar";
    box.setAttribute("role", "status");
    var bar = document.createElement("progress");
    bar.max = 1;
    bar.value = 0;
    var label = document.createElement("p");
    label.className = "muted ui-small";
    label.textContent = UP.up;
    box.appendChild(bar);
    box.appendChild(label);
    form.insertBefore(box, form.firstChild);
    var controls = form.querySelectorAll("button, input[type=submit]");
    for (var i = 0; i < controls.length; i++) controls[i].disabled = true;
    setFormBusy(form, true);
    var stop = function (msg) {
      setFormBusy(form, false);
      label.textContent = msg;
      for (var k = 0; k < controls.length; k++) controls[k].disabled = false;
      if (form.id === "unit-form" && window.whGateSave) window.whGateSave(form); // Save opens only when the review and its warnings tick allow it, not just because the lock ended
    };
    var xhr = new XMLHttpRequest();
    xhr.open("POST", (form.getAttribute("action") || location.href), true);
    xhr.setRequestHeader("Accept", "text/html");
    xhr.upload.onprogress = function (e) {
      if (!e.lengthComputable) return;
      bar.value = e.loaded / e.total;
      label.textContent = UP.up + " " + Math.round((e.loaded / e.total) * 100) + "%";
    };
    xhr.upload.onload = function () { bar.removeAttribute("value"); label.textContent = UP.read; };
    xhr.onerror = function () { stop(UP.net); };
    xhr.ontimeout = function () { stop(UP.fail); };
    xhr.onload = function () {
      // Only a redirect (a good answer at another URL) is followed: a refusal (422, 429) came from the form's own address, which has no page to GET.
      if (xhr.status < 400 && xhr.responseURL && xhr.responseURL !== location.href) { location.assign(xhr.responseURL); return; }
      // A refusal shows its message as an error in the form (already in the user's language) and keeps what was typed.
      if (xhr.status >= 400 && form.id !== "unit-form" && window.DOMParser) {
        var nb = new DOMParser().parseFromString(xhr.responseText, "text/html").querySelector(":is(.notice, .ui-notice).bad[role=alert]");
        if (nb) {
          if (box.parentNode) box.parentNode.removeChild(box);
          var oldErr = form.querySelector(":scope > :is(.notice, .ui-notice).bad");
          if (oldErr) oldErr.remove();
          form.insertBefore(document.importNode(nb, true), form.firstChild.nextSibling);
          for (var q = 0; q < controls.length; q++) controls[q].disabled = false;
          setFormBusy(form, false);
          return;
        }
      }
      // A refusal on the unit form keeps the form as it is (the chosen photos can't be refilled by a script): only the
      // message, the review and the Save button are taken from the answer.
      if (form.id === "unit-form" && xhr.status >= 400 && xhr.status < 500 && window.DOMParser) {
        var doc = new DOMParser().parseFromString(xhr.responseText, "text/html");
        var nf = doc.getElementById("unit-form");
        if (nf) {
          if (box.parentNode) box.parentNode.removeChild(box);
          var oldBanner = form.querySelector(":scope > :is(.notice, .ui-notice).bad");
          if (oldBanner) oldBanner.remove();
          var newBanner = nf.querySelector(":scope > :is(.notice, .ui-notice).bad");
          if (newBanner) form.insertBefore(document.importNode(newBanner, true), form.firstChild.nextSibling);
          var nr = nf.querySelector("[data-auto-review]"), orv = form.querySelector("[data-auto-review]");
          if (nr && orv) orv.innerHTML = nr.innerHTML;
          var ns = nf.querySelector("[data-save-row]"), os = form.querySelector("[data-save-row]");
          if (ns && os) os.innerHTML = ns.innerHTML;
          for (var j = 0; j < controls.length; j++) controls[j].disabled = false;
          if (window.whGateSave) window.whGateSave(form);
          setFormBusy(form, false);
          form.dispatchEvent(new CustomEvent("stepgoto", { detail: 99 }));
          gateSave(form);
          window.scrollTo(0, 0);
          return;
        }
      }
      document.open();
      document.write(xhr.responseText);
      document.close();
    };
    xhr.send(new FormData(form));
  });
  // The stage board arrows: scroll one column left or right.
  document.addEventListener("click", function (e) {
    var step = e.target.closest && e.target.closest("[data-board-step]");
    if (!step) return;
    var wrap = step.closest(".board-wrap");
    var cols = wrap && wrap.querySelector("[data-board]");
    if (!cols) return;
    var col = cols.querySelector(".bcol");
    var delta = Number(step.getAttribute("data-board-step")) * ((col ? col.offsetWidth : 260) + 12);
    // RTL: the first column is on the right and scrollLeft runs negative, so "previous" (-1) must scroll right (+).
    if (getComputedStyle(cols).direction === "rtl") delta = -delta;
    var before = cols.scrollLeft, max = cols.scrollWidth - cols.clientWidth;
    cols.scrollBy({ left: delta, behavior: "smooth" });
    // Loop: when the edge stops the step, jump to the other end (any sign of scrollLeft, RTL or LTR).
    setTimeout(function () {
      if (Math.abs(cols.scrollLeft - before) >= 2) return;
      cols.scrollTo({ left: Math.abs(before) < 4 ? (delta > 0 ? -max : max) : 0, behavior: "smooth" });
    }, 400);
  });
  // ← Back (and the open menu button): the previous page when it is ours, else the link's own address.
  document.addEventListener("click", function (e) {
    var a = e.target.closest && e.target.closest("a[data-back], a[data-menu-close]");
    if (!a) return;
    var ours = false;
    try { ours = document.referrer && new URL(document.referrer).origin === location.origin; } catch (err) { ours = false; }
    if (ours && history.length > 1) {
      // Telegram's webview often ignores history.back(): if the page did not change, follow the link's own address.
      e.preventDefault();
      var here = location.href, to = a.href;
      history.back();
      setTimeout(function () { if (location.href === here) location.href = to; }, 400);
    }
  });
  // <ol data-sortable>: reorder items by dragging or with their [data-move="up|down"] buttons; each item's hidden
  // input carries its id, so the form posts the new order (lead routing, project photo order).
  var dragged = null;
  document.addEventListener("dragstart", function (e) {
    var li = e.target.closest && e.target.closest("[data-sortable] > li");
    if (!li) return;
    dragged = li;
    e.dataTransfer.effectAllowed = "move";
  });
  document.addEventListener("dragover", function (e) {
    var li = e.target.closest && e.target.closest("[data-sortable] > li");
    if (!dragged || !li || li === dragged || li.parentNode !== dragged.parentNode) return;
    e.preventDefault();
    var r = li.getBoundingClientRect();
    li.parentNode.insertBefore(dragged, e.clientY > r.top + r.height / 2 ? li.nextSibling : li);
  });
  document.addEventListener("dragend", function () {
    if (dragged && dragged.parentNode) dragged.parentNode.dispatchEvent(new CustomEvent("sorted", { bubbles: true }));
    dragged = null;
  });
  // Shared drag-and-drop file picker ([data-dropzone]): used by unit and lead imports.
  function updateDropzone(zone) {
    var input = zone.querySelector("input[type=file]");
    var picked = zone.querySelector("[data-dropzone-picked]");
    var nameEl = zone.querySelector("[data-dropzone-name]");
    var sizeEl = zone.querySelector("[data-dropzone-size]");
    var file = input && input.files && input.files[0];
    if (!picked) return;
    if (!file) { picked.hidden = true; zone.classList.remove("has-file"); return; }
    nameEl.textContent = file.name;
    sizeEl.textContent = file.size >= 1048576 ? (file.size / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(file.size / 1024)) + " KB";
    picked.hidden = false;
    zone.classList.add("has-file");
  }
  document.addEventListener("dragenter", function (e) {
    var z = e.target.closest && e.target.closest("[data-dropzone]");
    if (!z) return;
    e.preventDefault();
    z.classList.add("is-over");
  });
  document.addEventListener("dragover", function (e) {
    var z = e.target.closest && e.target.closest("[data-dropzone]");
    if (!z) return;
    e.preventDefault();
    z.classList.add("is-over");
  });
  document.addEventListener("dragleave", function (e) {
    var z = e.target.closest && e.target.closest("[data-dropzone]");
    if (z && (!e.relatedTarget || !z.contains(e.relatedTarget))) z.classList.remove("is-over");
  });
  document.addEventListener("drop", function (e) {
    var z = e.target.closest && e.target.closest("[data-dropzone]");
    if (!z) return;
    e.preventDefault();
    z.classList.remove("is-over");
    var input = z.querySelector("input[type=file]");
    if (!input || !e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
    input.files = e.dataTransfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  document.addEventListener("change", function (e) {
    var z = e.target.closest && e.target.closest("[data-dropzone]");
    if (z && e.target.type === "file") updateDropzone(z);
  });
  document.addEventListener("click", function (e) {
    var btn = e.target.closest && e.target.closest("[data-dropzone-clear]");
    if (!btn) return;
    var z = btn.closest("[data-dropzone]");
    var input = z && z.querySelector("input[type=file]");
    if (!input) return;
    input.value = "";
    updateDropzone(z);
    input.click();
  });
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("[data-sortable] [data-move]");
    if (!b) return;
    e.preventDefault();
    var li = b.closest("li");
    if (b.getAttribute("data-move") === "up" && li.previousElementSibling) li.parentNode.insertBefore(li, li.previousElementSibling);
    if (b.getAttribute("data-move") === "down" && li.nextElementSibling) li.parentNode.insertBefore(li.nextElementSibling, li);
    li.parentNode.dispatchEvent(new CustomEvent("sorted", { bubbles: true }));
  });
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
  // One message style (a toast above the bottom bar) for short results and for errors.
  var toastTimer = null;
  function toast(text, bad, action) {
    var box = document.querySelector("[data-toast-box]");
    if (!box || !text) return;
    // Unhide first, then set the text: a live region announces text changed after it is shown.
    box.className = "toast" + (bad ? " bad" : "");
    box.setAttribute("role", bad ? "alert" : "status");
    box.hidden = false;
    box.textContent = text;
    if (action) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "ui-btn quiet sm";
      b.textContent = action.label;
      b.addEventListener("click", action.run);
      box.appendChild(b);
    }
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { box.hidden = true; }, action ? 8000 : bad ? 6000 : 4000);
  }
  window.whToast = toast;
  // The sample office is view only: a save, a call or a message says so here instead of going out (the server refuses it too).
  var sampleText = document.body.getAttribute("data-sample");
  if (sampleText) {
    var SAMPLE_OPEN = /^\/app\/(ask|assistant|search|logout|lang)(\/|\?|$)/;
    var stopSample = function (e) {
      e.preventDefault();
      e.stopImmediatePropagation();
      toast(sampleText, false, { label: document.body.getAttribute("data-sample-exit"), run: function () { location.href = "/app/sample/exit"; } });
    };
    var pathOf = function (url) { return new URL(url || location.href, location.href).pathname; };
    document.addEventListener("submit", function (e) {
      var by = e.submitter, f = e.target;
      var method = String((by && by.getAttribute("formmethod")) || f.getAttribute("method") || (f.hasAttribute("hx-post") ? "post" : "get")).toLowerCase();
      if (method === "post" && !SAMPLE_OPEN.test(pathOf((by && by.getAttribute("formaction")) || f.getAttribute("action") || f.getAttribute("hx-post")))) stopSample(e);
    }, true);
    document.addEventListener("click", function (e) {
      if (e.target.closest && e.target.closest('a[href^="tel:"], a[href^="sms:"], a[href^="mailto:"], a[href*="wa.me/"], a[href*="api.whatsapp.com"], a[href^="whatsapp:"], [data-wa-base]')) stopSample(e);
    }, true);
    document.addEventListener("htmx:beforeRequest", function (e) {
      if (e.detail.requestConfig.verb !== "get" && !SAMPLE_OPEN.test(pathOf(e.detail.requestConfig.path))) stopSample(e);
    });
  }
  document.addEventListener("click", function (e) {
    if (e.target.closest && e.target.closest("[data-toast-box]")) e.target.closest("[data-toast-box]").hidden = true;
  });
  // Standalone Settings preferences use their existing POST handlers with a narrow autosave marker.
  (function () {
    document.querySelectorAll("form[data-settings-language]").forEach(function (language) {
      var langSelect = language.elements.lang;
      var savedLang = langSelect.value;
      var submit = language.querySelector('button[type="submit"]');
      if (submit) submit.hidden = true;
      langSelect.addEventListener("change", function () {
        var next = langSelect.value;
        langSelect.disabled = true;
        post(language.action, { lang: next, autosave: "1" })
          .then(function (r) {
            if (!r || r.status !== 204 || r.redirected) throw new Error("save failed");
            savedLang = next;
            if (new URL(language.action).pathname === "/app/settings/site-language") {
              location.assign("/app/settings?lang=" + next + "&saved=1#me");
            } else {
              toast(tr("Saved", "اتحفظ"), false);
            }
          })
          .catch(function () { langSelect.value = savedLang; toast(tr("Not saved. Try again.", "ما اتحفظش. جرّب تاني."), true); })
          .finally(function () { langSelect.disabled = false; });
      });
    });
    // One-switch cards save on change: the 60-days line and the owner's portal enquiry alerts.
    document.querySelectorAll("#quiet-line [data-settings-quick-line], #portal-alerts input[role=switch]").forEach(function (box) {
      var saved = box.checked;
      var form = box.form;
      var submit = form.querySelector('button[type="submit"]');
      if (submit) submit.hidden = true;
      box.addEventListener("change", function () {
        var next = box.checked;
        box.disabled = true;
        post(form.getAttribute("action"), { on: next ? "1" : "0", autosave: "1" })
          .then(function (r) {
            if (!r || r.status !== 204 || r.redirected) throw new Error("save failed");
            saved = next;
            toast(tr("Saved", "اتحفظ"), false);
          })
          .catch(function () { box.checked = saved; toast(tr("Not saved. Try again.", "ما اتحفظش. جرّب تاني."), true); })
          .finally(function () { box.disabled = false; });
      });
    });
  })();
  // A short success line after a save (no links or fields in it) shows as the toast instead of at the page top.
  document.addEventListener("DOMContentLoaded", function () {
    var main = document.getElementById("main");
    var n = main && main.querySelector(":is(.notice, .ui-notice).ok");
    if (!n || n.hasAttribute("tabindex") /* saveBar.js focused it */ || n.querySelector("a, input, button, form") || n.textContent.trim().length > 90) return;
    toast(n.textContent.replace(/\s+/g, " ").trim(), false);
    n.hidden = true;
  });
  // An error the server sent back (.notice.bad) is shown where the person is looking (QA round 3, step 1): its words also go
  // to the toast above the bottom bar, and when the notice is off screen it is scrolled into view and focused, so a refusal
  // at the top of a long form is not missed by someone who tapped Save at the bottom. A wrong field marked by the browser
  // (:invalid) gets the focus instead when there is one.
  function showError(root) {
    var scope = root && root.querySelector ? root : document.getElementById("main") || document;
    // The review panel's "still needed to save" list is a status the person asked for by reaching the last step, not a refusal:
    // it never toasts or scrolls (it used to jump down before anything was done).
    var n = Array.prototype.find.call(scope.querySelectorAll(":is(.notice, .ui-notice).bad:not([hidden])"), function (x) { return !x.closest("[data-review]"); });
    if (!n) return;
    // A list reads as "heading item · item" (a toast is one line: the items must not run together).
    var lis = n.querySelectorAll("li");
    var head = n.querySelector("strong");
    var text = lis.length ? ((head ? head.textContent.trim() + " " : "") + Array.prototype.map.call(lis, function (li) { return li.textContent.replace(/\s+/g, " ").trim(); }).join(" · ")) : n.textContent.replace(/\s+/g, " ").trim();
    if (text) toast(text.length > 160 ? text.slice(0, 157) + "…" : text, true);
    var r = n.getBoundingClientRect();
    if (r.bottom < 0 || r.top > (window.innerHeight || document.documentElement.clientHeight)) {
      if (!n.hasAttribute("tabindex")) n.setAttribute("tabindex", "-1");
      try { n.scrollIntoView({ block: "center" }); } catch (e) { n.scrollIntoView(); }
      try { n.focus({ preventScroll: true }); } catch (e) { /* old browser */ }
    }
  }
  window.whShowError = showError;
  // The duplicate check names a phone box the server could not read: mark that box so its note shows (ui.css), clear the rest.
  document.addEventListener("htmx:afterSwap", function (e) {
    var t = e.detail && e.detail.target;
    if (!t || t.id !== "dup") return;
    var form = t.closest("form") || document;
    Array.prototype.forEach.call(form.querySelectorAll("input[name^='phone']"), function (box) {
      if (t.querySelector("[data-bad-phone='" + box.name + "']")) box.setAttribute("aria-invalid", "true");
      else box.removeAttribute("aria-invalid");
    });
  });
  document.addEventListener("DOMContentLoaded", function () { showError(null); });
  document.addEventListener("htmx:afterSwap", function (e) { if (e.detail && e.detail.target) showError(e.detail.target); });
  // The server's own sentence for a refusal (lib/errorText.js): a short plain text, or the `message` of a JSON error.
  function serverSays(xhr) {
    if (!xhr || !xhr.getResponseHeader) return "";
    var ct = String(xhr.getResponseHeader("Content-Type") || "");
    var text = String(xhr.responseText || "").trim();
    if (ct.indexOf("application/json") === 0) {
      try { text = String(JSON.parse(text).message || ""); } catch (err) { text = ""; }
    } else if (ct.indexOf("text/plain") !== 0) text = "";
    return text && text.length <= 200 ? text : "";
  }
  window.whServerSays = serverSays;
  // htmx buttons (Fill from description, Review, duplicate check): say so when the server can't be reached.
  document.addEventListener("htmx:responseError", function (e) {
    var xhr = e.detail && e.detail.xhr;
    var code = xhr ? xhr.status : 0;
    // The server's own reason (a short plain text) is shown as it is; anything else gets the generic line with the status.
    var why = serverSays(xhr);
    if (why) { toast(why, true); return; }
    toast(EN ? "Something went wrong (" + code + "). Try again." : "حصلت مشكلة (" + code + "). جرب تاني.", true);
  });
  function unreachable(e) {
    // Only the browser knows the server couldn't be reached, so it tells the server (logged and listed as a failure).
    reportError("htmx " + (e && e.type ? e.type : "unreachable") + " " + (e && e.detail && e.detail.pathInfo ? e.detail.pathInfo.requestPath : ""), location.origin + "/app/htmx", 0, "");
    toast(EN ? "Couldn't reach the server. Check the connection and try again." : "مقدرناش نوصل للسيرفر. اتأكد من النت وجرب تاني.", true);
  }
  document.addEventListener("htmx:sendError", unreachable);
  document.addEventListener("htmx:timeout", unreachable);
  // Every POST form locks its buttons after the first tap, so a slow server doesn't save the same thing twice.
  // Disabled a moment later, so the tapped button's own name and value are still sent.
  function unlock() {
    var busy = document.querySelectorAll("button.busy, button[data-locked]");
    for (var i = 0; i < busy.length; i++) { busy[i].disabled = false; busy[i].classList.remove("busy"); busy[i].removeAttribute("data-locked"); }
    var uf = document.getElementById("unit-form");
    if (uf && window.whGateSave) window.whGateSave(uf); // the unit form's Save is re-decided by its gate, not reopened by the timer
  }
  // A plain POST form is locked by busy.js (the one busy rule: the tapped button spins, every other control is disabled); this file no
  // longer locks the same form a second way. What stays below: the tap lock for pages that handle their own form, and button links.
  // Back after a save goes to the page before the form, not to the used form (QA round 3, step 6). A form page that was
  // submitted and then left (the save moved on to another page) is marked "used"; landing on it again with Back steps back
  // once more. A form that came back with an error (same page) is not marked. Telegram's webview may ignore history.back(),
  // so the page's own ← Back link is the fallback. sessionStorage can be missing or blocked: then Back works as before.
  (function () {
    var FORM_PAGE = /^\/app\/(add|units\/new|units\/[^/]+\/edit|leads\/new|deals\/new|catalogue\/projects\/new|catalogue\/projects\/[^/]+\/edit|owner\/library\/[^/]+\/edit)\/?$/;
    var store = null;
    try { store = window.sessionStorage; store.getItem("x"); } catch (e) { store = null; }
    if (!store) return;
    var get = function (k) { try { return JSON.parse(store.getItem(k) || "null"); } catch (e) { return null; } };
    var set = function (k, v) { try { if (v === null) store.removeItem(k); else store.setItem(k, JSON.stringify(v)); } catch (e) { /* full or blocked */ } };
    document.addEventListener("submit", function (e) {
      var f = e.target;
      if (!f || String(f.method || "").toLowerCase() !== "post" || !FORM_PAGE.test(location.pathname)) return;
      set("wh-form-pending", { path: location.pathname, at: Date.now() });
    }, true);
    window.addEventListener("pageshow", function () {
      var here = location.pathname;
      var pending = get("wh-form-pending");
      if (pending) {
        set("wh-form-pending", null);
        if (pending.path !== here && Date.now() - pending.at < 30 * 60 * 1000) {
          var used = get("wh-form-used") || {};
          used[pending.path] = Date.now();
          set("wh-form-used", used);
        }
      }
      // The result page: drop ?saved=1 so a reload does not say "Saved" again.
      if (/[?&]saved=1\b/.test(location.search) && history.replaceState) history.replaceState(history.state, "", location.pathname + location.search.replace(/([?&])saved=1(&|$)/, "$1").replace(/[?&]$/, "") + location.hash);
      if (!FORM_PAGE.test(here)) return;
      var marks = get("wh-form-used") || {};
      if (!marks[here] || Date.now() - marks[here] > 60 * 60 * 1000) return;
      delete marks[here];
      set("wh-form-used", marks);
      var back = document.querySelector("a[data-back]");
      var fallback = back && back.href ? back.href : "/app/";
      if (history.length > 1) {
        history.back();
        setTimeout(function () { if (location.pathname === here) location.replace(fallback); }, 400);
      } else location.replace(fallback);
    });
  })();
  window.addEventListener("pageshow", function () {
    unlock();
    var lk = document.querySelectorAll(":is(a.btn, a.ui-btn).busy, :is(a.btn, a.ui-btn).is-disabled");
    for (var i = 0; i < lk.length; i++) lk[i].classList.remove("busy", "is-disabled");
  });
  // Share the flyer image (the phone's share sheet) when the browser can; Download stays for the rest.
  (function () {
    var sb = document.querySelector("[data-share-image]");
    if (!sb) return;
    if (!navigator.share || !navigator.canShare) { sb.hidden = true; return; }
    sb.addEventListener("click", function () {
      fetch(sb.getAttribute("data-share-image"), { credentials: "same-origin" }).then(function (r) { return r.blob(); }).then(function (b) {
        var f = new File([b], sb.getAttribute("data-share-name") || "flyer.jpg", { type: b.type || "image/jpeg" });
        if (!navigator.canShare({ files: [f] })) return;
        return navigator.share({ files: [f] });
      }).catch(function () { /* cancelled */ });
    });
  })();
  // Nothing unread (read here or in the app): close this device's shown notifications and clear the icon counter, on any page.
  if (document.getElementById("inbox-bell") && !document.querySelector("#inbox-bell [data-unread]")) {
    if (navigator.clearAppBadge) navigator.clearAppBadge().catch(function () {});
    if ("serviceWorker" in navigator) navigator.serviceWorker.ready.then(function (reg) { return reg.getNotifications(); }).then(function (list) { list.forEach(function (n) { n.close(); }); }).catch(function () {});
  }
  // Any submit button locks at the tap, even when the page handles its form itself (AJAX or htmx), so the spinner shows
  // until the answer. A button whose form is not valid sends nothing, so it is not locked. Unlocked after 15 s at the latest.
  document.addEventListener("click", function (e) {
    // Button-style links (Edit, Compare, Send photos) show the same spinner while the next page loads.
    var link = e.target && e.target.closest ? e.target.closest("a.btn, a.ui-btn") : null;
    if (link && link.getAttribute("href") && link.getAttribute("href").charAt(0) !== "#" && !link.hasAttribute("target") && !link.hasAttribute("data-no-lock") && !(e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1)) {
      setTimeout(function () {
        link.classList.add("busy");
        // The flyer types: while one is loading the others cannot be tapped.
        var fl = link.closest("[data-flyer]");
        if (fl) Array.prototype.forEach.call(fl.querySelectorAll("a.btn, a.ui-btn"), function (a) { if (a !== link) a.classList.add("is-disabled"); });
      }, 0);
      setTimeout(unlock, 15000);
      return;
    }
    var b = e.target && e.target.closest ? e.target.closest("button[type=submit], button:not([type]), input[type=submit]") : null;
    if (!b || !b.form || b.disabled || b.hasAttribute("data-no-lock") || b.hasAttribute("data-confirm") || b.form.hasAttribute("data-confirm") || b.form.hasAttribute("data-no-lock")) return;
    if (b.form.getAttribute("target") || !b.form.checkValidity()) return;
    setTimeout(function () {
      if (b.disabled) return;
      b.disabled = true;
      b.setAttribute("data-locked", "");
      b.classList.add("busy");
    }, 0);
    setTimeout(unlock, 15000);
  }, true);
  // <select data-autosubmit>: changing it applies the filter at once (no inline handlers under the CSP).
  document.addEventListener("change", function (e) {
    var t = e.target;
    if (t && t.hasAttribute && t.hasAttribute("data-autosubmit") && t.form) t.form.submit();
    // <form data-autosave>: a switch inside it saves at once; the Save button stays for browsers without script.
    else if (t && t.type === "checkbox" && t.form && t.form.hasAttribute("data-autosave")) t.form.submit();
  });
  // Tabs made of radios: a link to something inside a hidden tab (#merge, #timeline) opens that tab first.
  function openTabFor(hash) {
    var el = hash && hash.length > 1 && document.getElementById(decodeURIComponent(hash.slice(1)));
    var panel = el && el.closest && el.closest(".tab-panel[data-tab]");
    var radio = panel && document.getElementById(panel.getAttribute("data-tab"));
    if (radio && !radio.checked) { radio.checked = true; el.scrollIntoView(); }
    if (el && el.tagName === "DETAILS" && el.classList.contains("qhelp-card")) {
      el.open = true;
      el.scrollIntoView();
    }
  }
  openTabFor(location.hash);
  window.addEventListener("hashchange", function () { openTabFor(location.hash); });
  // "Use where I am now" on the agency-only location box: fills the pin field with this phone's position.
  var here = document.querySelectorAll("[data-my-location]");
  for (var g = 0; g < here.length; g++) {
    if (!navigator.geolocation) continue;
    here[g].hidden = false;
    here[g].addEventListener("click", function () {
      var btn = this;
      var form = btn.form || btn.closest("form");
      var field = form && form.querySelector("input[name=pin], input[name=place]");
      btn.classList.add("busy");
      navigator.geolocation.getCurrentPosition(function (p) {
        btn.classList.remove("busy");
        var ll = p.coords.latitude.toFixed(6) + "," + p.coords.longitude.toFixed(6);
        if (field) field.value = field.name === "place" ? "https://maps.google.com/?q=" + ll : ll;
      }, function () {
        btn.classList.remove("busy");
        toast(btn.getAttribute("data-fail") || "", true);
      }, { enableHighAccuracy: true, timeout: 15000 });
    });
  }
  // htmx only swaps 2xx replies, so a refused move (409 etc.) leaves the board as it was; say so.
  document.addEventListener("htmx:responseError", function (e) {
    if (e.target.closest && e.target.closest("[data-board] .bmove") && !window.whServerSays(e.detail && e.detail.xhr)) toast(EN ? "Not moved. Refresh and try again." : "ما اتنقلش. حدّث الصفحة وجرب تاني.", true);
  });
  // After a move, bring the moved card into view (the board's columns scroll sideways).
  document.addEventListener("htmx:afterSettle", function () {
    var moved = document.querySelector("#board .bcard.is-moved, #board .bcard[style*='moved-card']");
    if (moved) moved.scrollIntoView({ inline: "center", block: "nearest" });
  });
  // ---- The new-unit form: a draft kept on this phone, a warning before leaving unsaved work, live price/phone readback.
  // Only the unit's public fields are kept; owner, notes, commission, address, location and photos never are.
  var DRAFT_KEY = "wh-unit-draft";
  var DRAFT_SKIP = /^(_csrf|version|code|photos|voice|describe|force|dup_ack|photo_pending|photo_keys|action|photo_order|remove_photo|photo_manual|owner_.*|notes|commission|co_broker|unit_no|address|pin)$/;
  try { if (/[?&]saved=1/.test(location.search)) { localStorage.removeItem(DRAFT_KEY); Object.keys(localStorage).forEach(function (k) { if (k.indexOf("wh-unit-photos:") === 0) localStorage.removeItem(k); }); } } catch (e) {}
  (function () {
    var form = document.getElementById("unit-form");
    if (!form) return;
    // An edit keeps its own draft per unit (and only while the unit has not changed on the server: its version must match).
    var isEdit = /\/edit$/.test(form.getAttribute("action") || "");
    var KEY = isEdit ? DRAFT_KEY + ":" + form.getAttribute("action") : DRAFT_KEY;
    var verEl = form.querySelector('[name="version"]');
    var ver = verEl ? verEl.value : "";
    var dirty = false, timer = null;
    function fieldsOf() { return Array.prototype.filter.call(form.elements, function (el) { return el.name && !DRAFT_SKIP.test(el.name) && el.type !== "file" && el.type !== "submit" && el.type !== "button" && el.type !== "hidden"; }); }
    function save() {
      try {
        var out = {};
        fieldsOf().forEach(function (el) {
          if (el.type === "checkbox") { if (isEdit) out[el.name] = out[el.name] || []; if (el.checked) (out[el.name] = out[el.name] || []).push(el.value); }
          else if (el.value || isEdit) out[el.name] = el.value;
        });
        if (Object.keys(out).length) localStorage.setItem(KEY, JSON.stringify({ at: Date.now(), v: out, ver: ver })); else localStorage.removeItem(KEY);
      } catch (e) {}
    }
    // Restore only into an empty form (a form re-shown after a refusal already has its values).
    try {
      var raw = localStorage.getItem(KEY);
      var d = raw ? JSON.parse(raw) : null;
      var empty = isEdit || fieldsOf().every(function (el) { return el.type === "checkbox" ? !el.checked : !el.value || el.tagName === "SELECT"; });
      if (isEdit && d && d.ver !== ver) { localStorage.removeItem(KEY); d = null; } // the unit changed since: the draft is old
      if (d && d.v && Date.now() - d.at < 7 * 24 * 3600 * 1000 && empty) {
        var restored = 0;
        fieldsOf().forEach(function (el) {
          var val = d.v[el.name];
          if (val === undefined) return;
          if (el.type === "checkbox") { var on = [].concat(val).indexOf(el.value) >= 0; if (el.checked !== on) { el.checked = on; restored++; } }
          else if (el.value !== String(val)) { el.value = String(val); restored++; }
        });
        // An edit with nothing different from the saved unit has nothing to restore.
        if (isEdit && !restored) throw new Error("nothing");
        var note = document.createElement("p");
        note.className = "ui-notice info";
        note.setAttribute("data-draft-note", "");
        note.textContent = (isEdit ? (EN ? "Your unsaved changes to this unit were restored. " : "رجّعنا تعديلاتك اللي ما اتحفظتش. ") : (EN ? "Your unfinished unit was restored. " : "رجّعنا الوحدة اللي ما كملتهاش. ")) + (EN ? "Photos and owner details are not kept. " : "الصور وبيانات المالك مش بتتحفظ. ");
        var discard = document.createElement("button");
        discard.type = "button"; discard.className = "ui-btn quiet sm"; discard.textContent = isEdit ? (EN ? "Undo my changes" : "الغي تعديلاتي") : (EN ? "Start over" : "ابدأ من الأول");
        discard.addEventListener("click", function () { try { localStorage.removeItem(KEY); } catch (e) {} dirty = false; location.reload(); });
        note.appendChild(discard);
        form.insertBefore(note, form.firstChild.nextSibling);
      }
    } catch (e) {}
    form.addEventListener("input", function () { dirty = true; clearTimeout(timer); timer = setTimeout(save, 500); });
    form.addEventListener("submit", function () { dirty = false; if (isEdit) { clearTimeout(timer); try { localStorage.removeItem(KEY); } catch (e) {} } });
    // An edit keeps its draft instead of asking before leaving.
    if (!isEdit) window.addEventListener("beforeunload", function (e) { if (dirty && !window.__whSaved) { e.preventDefault(); e.returnValue = ""; } });
    // Phone: say how the typed text is read, as you type.
    var DIG = { "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9" };
    function latin(t) { return String(t).replace(/[٠-٩]/g, function (c) { return DIG[c]; }); }
    function hint(name, fn, empty) {
      var inp = form.querySelector('[name="' + name + '"]');
      if (!inp) return;
      var s = document.createElement("small");
      s.className = "muted"; s.setAttribute("aria-live", "polite"); s.setAttribute("data-readback", name);
      inp.parentNode.appendChild(s);
      var run = function () { s.textContent = inp.value ? fn(inp.value) : (empty || ""); };
      inp.addEventListener("input", run);
      run();
    }
    // A usable phone: an Egyptian mobile (01…, 20…; landlines are not used) or foreign written with + or 00 and the country code (8 to 15 digits).
    function okPhone(v) {
      var t = latin(v).trim(), d = t.replace(/\D/g, "");
      if (/[^\d\s+\-().]/.test(t)) return false;
      if (/^(20)?0?1[0125]\d{8}$/.test(d)) return true;
      var intl = /^\+/.test(t) || /^00/.test(d);
      if (/^00/.test(d)) d = d.slice(2);
      return intl && d.length >= 8 && d.length <= 15 && d.charAt(0) !== "0";
    }
    // A phone that is already one of this broker's clients fills the owner's name and the lead code (only fields still empty).
    (function () {
      var phone = form.querySelector('[name="owner_phone"]');
      if (!phone) return;
      var nameEl = form.querySelector('[name="owner_name"]'), leadEl = form.querySelector('[name="owner_lead"]');
      var timer = null, lastAsked = "";
      phone.addEventListener("input", function () {
        clearTimeout(timer);
        var d = latin(phone.value).replace(/\D/g, "");
        if (!okPhone(phone.value) || d === lastAsked) return;
        timer = setTimeout(function () {
          lastAsked = d;
          fetch("/app/units/owner-lookup?phone=" + encodeURIComponent(d), { credentials: "same-origin", headers: { Accept: "application/json" } })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (j) {
              if (!j || !j.found) return;
              if (nameEl && !nameEl.value.trim() && j.name) { nameEl.value = j.name; nameEl.dispatchEvent(new Event("input", { bubbles: true })); }
              if (leadEl && !leadEl.value.trim()) { leadEl.value = j.ref; leadEl.dispatchEvent(new Event("input", { bubbles: true })); }
              var small = form.querySelector('[data-readback="owner_phone"]');
              if (small) { small.textContent = "✅ 🔗 " + (j.name ? j.name + " · " : "") + j.ref; small.classList.add("owner-found"); }
            })
            .catch(function () {});
        }, 500);
      });
    })();
    hint("owner_phone", function (v) { return okPhone(v) ? "✅" : (EN ? "⚠️ Egyptian numbers are 11 digits (01…); a foreign number starts with + and the country code. No landlines" : "⚠️ الرقم المصري 11 رقم (01…)، والأجنبي يبدأ بـ + وكود الدولة. مفيش أرضي"); }, EN ? "Mobile only (no landlines): 01012345678, or a foreign number with + and the country code (+971…)." : "موبايل بس (مش أرضي): 01012345678، أو رقم أجنبي بـ + وكود الدولة (+971…).");
    // Area: a typo guard ("1500" for a 150 m² flat) and the price per m² once the price is filled too.
    (function () {
      var area = form.querySelector('[name="area_value"]'), price = form.querySelector('[name="price_value"]'), type = form.querySelector('[name="property_type"]');
      if (!area) return;
      var s = document.createElement("small");
      s.className = "muted"; s.setAttribute("aria-live", "polite"); s.setAttribute("data-readback", "area_value");
      area.parentNode.appendChild(s);
      var num = function (v) { var x = latin(v || "").replace(/,/g, "").trim(); var m = x.match(/^(\d+(?:\.\d+)?)\s*(m|million|مليون|k|thousand|ألف|الف)?$/i); if (!m) return null; var n = parseFloat(m[1]), u = (m[2] || "").toLowerCase(); return u === "m" || u === "million" || u === "مليون" ? n * 1e6 : u ? n * 1e3 : n; };
      var run = function () {
        var a = num(area.value), p = price ? num(price.value) : null;
        if (!a) { s.textContent = ""; return; }
        var land = type && /land|farm/.test(type.value);
        if (!land && a < 15) { s.textContent = EN ? "⚠️ Very small: check the area" : "⚠️ صغيرة أوي: راجع المساحة"; return; }
        if (!land && a > 3000) { s.textContent = EN ? "⚠️ Very large: check the area" : "⚠️ كبيرة أوي: راجع المساحة"; return; }
        s.textContent = p && p >= 1000 ? "≈ " + Math.round(p / a).toLocaleString("en") + (EN ? " EGP per m²" : " ج.م للمتر") : "";
      };
      area.addEventListener("input", run);
      if (price) price.addEventListener("input", run);
      run();
    })();
    // Paid + remaining installments, added up (a plain sum, no judgement: the two are not always the price).
    (function () {
      var paid = form.querySelector('[name="down_payment_value"]'), rest = form.querySelector('[name="remaining_amount"]');
      if (!paid || !rest) return;
      var s = document.createElement("small");
      s.className = "muted"; s.setAttribute("aria-live", "polite"); s.setAttribute("data-readback", "paid_plus_remaining");
      rest.parentNode.appendChild(s);
      var num = function (v) { var x = latin(v || "").replace(/,/g, "").trim(); var m = x.match(/^(\d+(?:\.\d+)?)\s*(m|million|مليون|k|thousand|ألف|الف)?$/i); if (!m) return null; var n = parseFloat(m[1]), u = (m[2] || "").toLowerCase(); return u === "m" || u === "million" || u === "مليون" ? n * 1e6 : u ? n * 1e3 : n; };
      var run = function () {
        var a = num(paid.value), b = num(rest.value);
        s.textContent = a && b ? (EN ? "Paid + remaining = " : "المدفوع + المتبقي = ") + (a + b).toLocaleString("en") : "";
      };
      paid.addEventListener("input", run);
      rest.addEventListener("input", run);
      run();
    })();
  })();

  // Every money field (data-money: price, paid, remaining, installment, cash price; add and edit forms, the import editor, deals):
  // thousands separators as it is typed, and under it how the text is read: 13000000 reads "13M", "250 ألف" reads "250K".
  (function () {
    var DIG = { "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9" };
    var latin = function (t) { return String(t).replace(/[٠-٩]/g, function (c) { return DIG[c]; }); };
    function readPrice(t) {
      var x = latin(t).replace(/,/g, "").trim();
      var m = x.match(/^(\d+(?:\.\d+)?)\s*(m|million|مليون|k|thousand|ألف|الف)?$/i);
      if (!m) return null;
      var n = parseFloat(m[1]), u = (m[2] || "").toLowerCase();
      if (u === "m" || u === "million" || u === "مليون") n *= 1e6; else if (u) n *= 1e3;
      return n >= 1000 ? n : null;
    }
    // 13000000 reads "13M" / "13 مليون", 250000 reads "250K" / "250 ألف"; a number that is not round to 2 decimals shows in full.
    function shortPrice(n) {
      var big = n >= 1e6, k = big ? n / 1e6 : n / 1e3;
      if (n < 1e3 || Math.abs(k * 100 - Math.round(k * 100)) > 1e-6) return n.toLocaleString("en");
      var t = String(Math.round(k * 100) / 100);
      return EN ? t + (big ? "M" : "K") : t + (big ? " مليون" : " ألف");
    }
    function wire(inp) {
      if (inp._money) return;
      inp._money = true;
      var s = document.createElement("small");
      s.className = "muted"; s.setAttribute("aria-live", "polite"); s.setAttribute("data-readback", inp.name);
      inp.parentNode.appendChild(s);
      var run = function () {
        var n = inp.value ? readPrice(inp.value) : null;
        s.textContent = !inp.value ? "" : n ? "= " + shortPrice(n) : (EN ? "Not read as a price yet" : "لسه مش مقروء كسعر");
      };
      inp.addEventListener("input", function () {
        run();
        if (inp.selectionStart !== inp.value.length) return;
        // "9 مليون", "9m", "250 ألف": a number with a word is left as typed (the readback shows its value); only plain digits get commas.
        if (/[^\d.,\s٠-٩]/.test(inp.value)) return;
        var d = latin(inp.value).replace(/[^\d.]/g, "");
        if (!d) return;
        var parts = d.split(".");
        inp.value = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (parts.length > 1 ? "." + parts[1] : "");
      });
      if (inp.form) inp.form.addEventListener("submit", function () { inp.value = latin(inp.value).replace(/,/g, ""); }, true);
      run();
    }
    var wireAll = function (root) { [].forEach.call((root && root.querySelectorAll ? root : document).querySelectorAll("input[data-money]"), wire); };
    wireAll(document);
    document.addEventListener("htmx:load", function (e) { wireAll(e.target); });
  })();

  // A form that is waiting for the server can't be edited or tapped (inert), so nothing changes under the request.
  function setFormBusy(form, on) {
    if (!form) return;
    if (on) form.setAttribute("aria-busy", "true"); else form.removeAttribute("aria-busy");
    try { form.inert = on; } catch (e) {}
  }
  // The unit form's review panel: loaded by itself (last step, or on an edit page) and it decides whether Save is open.
  function runReview(form) {
    var r = form && form.querySelector("[data-auto-review]");
    if (r && window.htmx) htmx.trigger(r, "review-run");
  }
  function gateSave(form) {
    var save = form && form.querySelector("[data-save-row] button[type=submit]");
    if (!save) return;
    var panel = form.querySelector("[data-review]");
    var state = panel ? panel.getAttribute("data-review") : "";
    var warns = form.querySelectorAll("[data-warning]").length;
    var ack = form.querySelector("[data-warn-ack]");
    var open = state === "ok" && (!warns || (ack && ack.checked));
    if (!panel || form._stale) open = false; // no review yet, or the form changed since the review: Save waits
    var hint = form.querySelector("[data-ack-hint]");
    if (hint) hint.hidden = Boolean(ack && ack.checked);
    save.disabled = !open;
    save.title = open ? "" : (state === "blocked" ? (EN ? "Fill in what is missing first" : "كمّل الناقص الأول") : (warns ? (EN ? "Tick that you checked the warnings" : "علّم إنك راجعت التنبيهات") : ""));
  }
  window.whGateSave = gateSave;
  // Set up once per form element: a form that htmx swaps in (fill from text, voice) is a new element and needs its own.
  function wireUnitReview(unitFormEl) {
    if (!unitFormEl || unitFormEl._reviewWired || !unitFormEl.querySelector("[data-auto-review]")) return;
    unitFormEl._reviewWired = true;
    gateSave(unitFormEl);
    // The warnings tick survives a reload of the review when there is no new warning; a changed form needs a new look.
    var warnList = function (form) { return Array.prototype.map.call(form.querySelectorAll("[data-warning]"), function (w) { return w.getAttribute("data-warning"); }); };
    document.addEventListener("htmx:beforeSwap", function (e) {
      if (e.target && e.target.hasAttribute && e.target.hasAttribute("data-auto-review") && unitFormEl.contains(e.target)) {
        var a0 = unitFormEl.querySelector("[data-warn-ack]");
        unitFormEl._ackSig = a0 && a0.checked ? warnList(unitFormEl) : null;
      }
    });
    document.addEventListener("htmx:afterSwap", function (e) {
      if (e.target && e.target.hasAttribute && e.target.hasAttribute("data-auto-review") && unitFormEl.contains(e.target)) {
        var a1 = unitFormEl.querySelector("[data-warn-ack]");
        if (unitFormEl._ackSig && a1 && warnList(unitFormEl).every(function (f) { return unitFormEl._ackSig.indexOf(f) >= 0; })) a1.checked = true; // only warnings already seen: the tick stays
        unitFormEl._ackSig = null;
        unitFormEl._stale = false;
        gateSave(unitFormEl);
      }
    });
    // Anything that changes the form (or its photos) makes the review old: Save closes at once and the review runs again.
    var rvTimer = null;
    var stale = function () {
      unitFormEl._stale = true;
      gateSave(unitFormEl);
      // A stepped form shows no review before its last step; an edit page always has one, even if the first is still loading.
      if (!unitFormEl.querySelector("[data-review]") && unitFormEl.hasAttribute("data-steps")) return;
      clearTimeout(rvTimer);
      rvTimer = setTimeout(function () { runReview(unitFormEl); }, 700);
    };
    unitFormEl.addEventListener("photos:changed", function (e) { if (!(e.detail && e.detail.reorder)) stale(); });
    unitFormEl.addEventListener("change", function (e) {
      if (e.target && e.target.hasAttribute && (e.target.hasAttribute("data-warn-ack") || e.target.type === "file")) return;
      if (unitFormEl.querySelector("[data-review]")) stale();
    });
    // If the review can't be loaded the server still checks everything at Save, so Save is not left locked.
    // If the review can't be loaded, Save stays closed and the page says so, with a button to check again.
    var reviewFailed = function (e) {
      if (!(e.target && e.target.hasAttribute && e.target.hasAttribute("data-auto-review") && unitFormEl.contains(e.target))) return;
      e.target.innerHTML = '<section class="ui-card" data-review-failed><p class="ui-notice bad" role="alert">' + (EN ? "Couldn't check the details. Save is off until it works." : "مقدرناش نراجع البيانات. الحفظ مقفول لحد ما تنجح.") + ' <button type="button" class="ui-btn quiet sm" data-review-retry>' + (EN ? "Check again" : "راجع تاني") + '</button></p></section>';
      unitFormEl._stale = false;
      gateSave(unitFormEl);
    };
    document.addEventListener("htmx:responseError", reviewFailed);
    document.addEventListener("htmx:sendError", reviewFailed);
    unitFormEl.addEventListener("click", function (e) { if (e.target.closest && e.target.closest("[data-review-retry]")) runReview(unitFormEl); });
    unitFormEl.addEventListener("change", function (e) { if (e.target && e.target.hasAttribute && e.target.hasAttribute("data-warn-ack")) gateSave(unitFormEl); });
    // An edit page (not stepped) shows its review at once (its own hx-trigger "load", which htmx fires once it has set the
    // element up: a trigger sent from here could arrive before that and be lost) and keeps it current while the form changes.
    // The form can't be touched while a button's request runs (the automatic review is quiet).
    document.addEventListener("htmx:beforeRequest", function (e) {
      if (e.target && e.target.hasAttribute && e.target.hasAttribute("data-auto-review")) return;
      if (e.detail && e.detail.elt && unitFormEl.contains(e.detail.elt)) setFormBusy(unitFormEl, true);
    });
    document.addEventListener("htmx:afterRequest", function (e) {
      if (e.target && e.target.hasAttribute && e.target.hasAttribute("data-auto-review")) return;
      if (e.detail && e.detail.elt && unitFormEl.contains(e.detail.elt)) setFormBusy(unitFormEl, false);
    });
    // A missing item in the list takes you to its field (on its step).
    var jump = function (li) {
      var f = li.getAttribute("data-blocker");
      var input = f && unitFormEl.querySelector('[name="' + f + '"]');
      if (!input) return;
      var part = input.closest("[data-step]");
      if (part && part.hidden) unitFormEl.dispatchEvent(new CustomEvent("stepgoto", { detail: part.getAttribute("data-step") }));
      var more = input.closest("details");
      if (more) more.open = true;
      // A field kept by a box (the unit box's hidden place fields) is marked and focused through the box.
      var lab = input.closest("label, [data-field-wrap]");
      if (lab) lab.classList.add("field-missing");
      var target = input.type === "hidden" || input.hidden ? (lab && lab.querySelector("input:not([type=hidden])")) || input : input;
      setTimeout(function () { target.focus(); target.scrollIntoView({ block: "center" }); }, 0);
    };
    unitFormEl.addEventListener("click", function (e) { var li = e.target.closest && e.target.closest("[data-blocker]"); if (li) jump(li); });
    unitFormEl.addEventListener("keydown", function (e) { if (e.key !== "Enter" && e.key !== " ") return; var li = e.target.closest && e.target.closest("[data-blocker]"); if (li) { e.preventDefault(); jump(li); } });
  }
  wireUnitReview(document.getElementById("unit-form"));
  document.addEventListener("htmx:load", function (e) {
    var t = e.target;
    wireUnitReview(t && t.id === "unit-form" ? t : t && t.querySelector && t.querySelector("#unit-form"));
  });
  // Stepped forms (<form data-steps="A|B|C">): one step at a time with a progress bar, Back and Next. Next checks only
  // the fields of the step on screen. Without this script every step simply shows.
  function stepForm(form) {
    if (!form || form.hasAttribute("data-stepped")) return;
    form.addEventListener("input", function (e) {
      var lab = e.target && e.target.closest ? e.target.closest("label, [data-field-wrap]") : null;
      if (lab) lab.classList.remove("field-missing");
    });
    var names = form.getAttribute("data-steps").split("|");
    var parts = form.querySelectorAll("[data-step]");
    if (!parts.length) return;
    form.setAttribute("data-stepped", "");
    var bar = document.createElement("div");
    bar.className = "stepbar";
    var nav = document.createElement("div");
    nav.className = "row stepnav";
    var prev = document.createElement("button");
    prev.type = "button"; prev.className = "ui-btn quiet"; prev.textContent = form.getAttribute("data-prev") || "Back";
    var next = document.createElement("button");
    next.type = "button"; next.textContent = form.getAttribute("data-next") || "Next";
    next.setAttribute("data-tg-main", "");
    var spin = document.createElement("span");
    spin.className = "spin"; spin.setAttribute("aria-hidden", "true");
    next.appendChild(spin);
    nav.appendChild(prev); nav.appendChild(next);
    var stepErr = document.createElement("p");
    stepErr.className = "ui-notice bad step-err"; stepErr.setAttribute("role", "alert"); stepErr.hidden = true;
    form.insertBefore(bar, form.firstChild.nextSibling);
    form.insertBefore(stepErr, bar.nextSibling); // the message sits at the top, under the step bar, where it is seen
    var showStepErr = function () { stepErr.hidden = false; try { stepErr.scrollIntoView({ block: "center" }); } catch (x) { window.scrollTo(0, 0); } };
    form.appendChild(nav);
    var checkUrl = form.getAttribute("data-check");
    var at = 1;
    // A step whose sections the form's rules switched off (a rental has no delivery and payment step) is skipped: the bar lists
    // the steps that are on, numbered in order, and Next and Back go to the next one that is on.
    function stepsOn() {
      var on = [];
      for (var n = 1; n <= names.length; n++) {
        for (var i = 0; i < parts.length; i++) {
          if (Number(parts[i].getAttribute("data-step")) === n && !parts[i].hasAttribute("data-rule-off")) { on.push(n); break; }
        }
      }
      return on.length ? on : [1];
    }
    // The step on or after n in this direction (+1 / -1), or the nearest one that exists.
    function nearest(n, dir) {
      var on = stepsOn();
      if (on.indexOf(n) >= 0) return n;
      var pick = dir < 0 ? on.filter(function (s) { return s < n; }).pop() : on.filter(function (s) { return s > n; })[0];
      return pick || (dir < 0 ? on[0] : on[on.length - 1]);
    }
    function draw() {
      var on = stepsOn();
      for (var i = 0; i < parts.length; i++) parts[i].hidden = String(at) !== parts[i].getAttribute("data-step") || parts[i].hasAttribute("data-rule-off");
      bar.innerHTML = "";
      for (var k = 0; k < on.length; k++) {
        var dot = document.createElement("span");
        dot.className = "stepdot" + (on[k] < at ? " done" : on[k] === at ? " on" : "");
        dot.textContent = (k + 1) + ". " + names[on[k] - 1];
        bar.appendChild(dot);
      }
      prev.hidden = at === on[0];
      next.hidden = at === on[on.length - 1];
    }
    function show(n, dir) {
      at = nearest(Math.max(1, Math.min(names.length, n)), dir || 1);
      draw();
      stepErr.hidden = true;
      window.scrollTo(0, 0);
      document.dispatchEvent(new CustomEvent("steps:change"));
      // The last step is "check and save": the review loads by itself and decides whether Save is open.
      var on = stepsOn();
      if (at === on[on.length - 1]) runReview(form);
    }
    // The form's rules changed (sale or rental): the steps that are on change; the step on screen stays.
    form.addEventListener("rules:change", function () { at = nearest(at, 1); draw(); });
    // Next: the browser's own checks first; then, when the form has a check address, the server's field rules for this
    // step (a spinner shows while they run). A blocker on a field of this step keeps the step open with its message.
    // If the check cannot be reached, Next still moves on: the final save checks everything.
    form.addEventListener("stepgoto", function (e) { show(Number(e.detail)); });
    function busy(on) {
      setFormBusy(form, on);
      next.disabled = on;
      next.classList.toggle("is-busy", on);
    }
    var warnedDup = null;
    next.addEventListener("click", function () {
      var fields = form.querySelectorAll('[data-step="' + at + '"] input, [data-step="' + at + '"] select, [data-step="' + at + '"] textarea');
      for (var i = 0; i < fields.length; i++) if (fields[i].willValidate && !fields[i].checkValidity()) { fields[i].reportValidity(); return; }
      if (!checkUrl || !window.fetch || !window.FormData) { show(at + 1); return; }
      var here = at;
      busy(true);
      fetch(checkUrl, { method: "POST", body: new FormData(form), credentials: "same-origin", headers: { Accept: "application/json" } })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (j) {
          busy(false);
          if (here !== at) return;
          var shown = [];
          var blockers = (j && j.blockers) || [];
          for (var b = 0; b < blockers.length; b++) {
            // "Compound or area" is one blocker for two inputs; it is shown on the compound field.
            var fname = blockers[b].field === "location" ? "compound" : blockers[b].field;
            var input = form.querySelector('[data-step="' + here + '"] [name="' + fname + '"]');
            if (input) shown.push({ field: fname, label: blockers[b].label });
          }
          // A look-alike unit is a red warning with a link, shown once; tapping Next again goes on (the final save does not ask again: dup_ack).
          var dup = j && j.duplicate;
          if (!shown.length && dup && warnedDup !== dup) {
            warnedDup = dup;
            stepErr.textContent = "";
            var lnk = document.createElement("a");
            lnk.href = "/app/units/" + encodeURIComponent(dup);
            lnk.textContent = dup;
            stepErr.appendChild(document.createTextNode(EN ? "⚠️ This looks like " : "⚠️ شكلها نفس الوحدة "));
            stepErr.appendChild(lnk);
            stepErr.appendChild(document.createTextNode(EN ? " already in your list. Tap Next again if it is a different unit." : " اللي عندك. لو دي وحدة تانية دوس التالي تاني."));
            showStepErr();
            return;
          }
          // Tapping Next past the look-alike warning accepts it: the final save never asks about it again (dup_ack).
          if (!shown.length && dup && warnedDup === dup) {
            var da = form.querySelector('input[name="dup_ack"]');
            if (!da) { da = document.createElement("input"); da.type = "hidden"; da.name = "dup_ack"; form.appendChild(da); }
            da.value = "1";
          }
          if (!shown.length) { show(here + 1); return; }
          // Red outline on each field that blocks this step; it clears when the field is changed.
          for (var m = 0; m < shown.length; m++) {
            var mf = form.querySelector('[data-step="' + here + '"] [name="' + shown[m].field + '"]');
            var mw = mf && mf.closest("label, [data-field-wrap]");
            if (mw) mw.classList.add("field-missing");
          }
          stepErr.textContent = shown.map(function (x) { return x.label; }).join(" · ");
          showStepErr();
          var first = form.querySelector('[data-step="' + here + '"] [name="' + shown[0].field + '"]');
          if (first) first.focus({ preventScroll: true }); // the message at the top stays in view
        })
        .catch(function () { busy(false); show(here + 1); });
    });
    prev.addEventListener("click", function () { show(at - 1, -1); });
    // A required field left empty on an earlier step: jump back to it instead of a silent failed submit.
    form.addEventListener("invalid", function (e) {
      var part = e.target.closest && e.target.closest("[data-step]");
      if (part && part.hidden) { show(Number(part.getAttribute("data-step"))); setTimeout(function () { e.target.reportValidity(); }, 0); }
    }, true);
    show(1);
  }
  function initSteps(root) {
    var forms = (root || document).querySelectorAll("form[data-steps]");
    for (var i = 0; i < forms.length; i++) stepForm(forms[i]);
    if (root && root.matches && root.matches("form[data-steps]")) stepForm(root);
  }
  initSteps(document);
  document.addEventListener("htmx:load", function (e) { initSteps(e.target); });
  // Settings tabs ([data-settings-nav]): one section at a time; a #hash inside a section opens that section's tab.
  (function () {
    var nav = document.querySelector("[data-settings-nav]");
    if (!nav) return;
    var tabs = nav.querySelectorAll("a[role=tab]");
    function panelOf(id) {
      var el = id && document.getElementById(id);
      return el && el.closest ? el.closest("[data-settings-section]") : null;
    }
    function open(name) {
      var found = false;
      for (var i = 0; i < tabs.length; i++) {
        var on = tabs[i].getAttribute("href") === "#" + name;
        tabs[i].setAttribute("aria-selected", on ? "true" : "false");
        found = found || on;
      }
      var panels = document.querySelectorAll("[data-settings-section]");
      for (var j = 0; j < panels.length; j++) panels[j].hidden = found && panels[j].getAttribute("data-settings-section") !== name;
    }
    function fromHash() {
      var p = panelOf(location.hash.slice(1));
      open(p ? p.getAttribute("data-settings-section") : "me");
      var t = location.hash && document.getElementById(location.hash.slice(1));
      if (t && t.scrollIntoView) t.scrollIntoView();
    }
    nav.addEventListener("click", function (e) {
      var a = e.target.closest && e.target.closest("a[role=tab]");
      if (!a) return;
      e.preventDefault();
      open(a.getAttribute("href").slice(1));
      if (history.replaceState) history.replaceState(null, "", a.getAttribute("href"));
    });
    window.addEventListener("hashchange", fromHash);
    fromHash();
  })();
  // Notification rows: a kind switched off turns its channels and frequency off too; switching on brings back the earlier choice.
  document.addEventListener("change", function (e) {
    var sw = e.target;
    if (!sw.matches || !sw.matches(".notify-row input[role=switch]")) return;
    var row = sw.closest(".notify-row");
    var ctl = row.querySelectorAll("input[type=checkbox][name^=ch_], select[name^=ch_], select[name^=fq_]");
    for (var i = 0; i < ctl.length; i++) {
      var c = ctl[i];
      if (c.hasAttribute("data-fixed")) continue;
      if (!sw.checked) {
        if (c.type === "checkbox") { if (c.checked) c.setAttribute("data-was", ""); else c.removeAttribute("data-was"); c.checked = false; }
        c.disabled = true;
      } else {
        if (c.type === "checkbox") c.checked = c.hasAttribute("data-was");
        c.disabled = false;
      }
    }
  });
  // Alert preferences save one JSON field at a time, leaving reminders and quiet hours on their explicit Save.
  (function () {
    var controls = document.querySelectorAll(".notify-row [data-settings-preference], .notify-row [data-settings-autosave] input[role=switch]");
    for (var i = 0; i < controls.length; i++) {
      controls[i].dataset.settingsSaved = controls[i].matches("input[type=checkbox]") ? (controls[i].checked ? "1" : "0") : controls[i].value;
    }
    document.addEventListener("change", function (e) {
      var el = e.target;
      if (!el || el.dataset.settingsReverting) return;
      var row = el.closest && el.closest(".notify-row");
      if (!row) return;
      var isSwitch = el.matches("input[role=switch]") && el.closest("[data-settings-autosave]");
      if (!isSwitch && !el.hasAttribute("data-settings-preference")) return;
      var name = el.name;
      var value = isSwitch ? (el.checked ? "1" : "0") : el.value;
      var previous = el.dataset.settingsSaved;
      var wasDisabled = el.disabled;
      el.disabled = true;
      el.setAttribute("aria-busy", "true");
      post("/app/settings/preference", { name: name, value: value })
        .then(function (r) {
          if (!r || r.status !== 204 || r.redirected) throw new Error("save failed");
          el.dataset.settingsSaved = value;
          window.whToast(tr("Saved", "اتحفظ"), false);
        })
        .catch(function () {
          if (el.matches("input[type=checkbox]")) el.checked = previous === "1";
          else el.value = previous;
          if (isSwitch) {
            el.dataset.settingsReverting = "1";
            el.dispatchEvent(new Event("change", { bubbles: true }));
            delete el.dataset.settingsReverting;
          }
          window.whToast(tr("Not saved. Try again.", "ما اتحفظش. جرّب تاني."), true);
        })
        .finally(function () {
          el.disabled = wasDisabled;
          el.removeAttribute("aria-busy");
        });
    });
  })();
  // Folded settings ([data-fold]): each card's first heading opens and closes it. All start closed except the first,
  // the one a #hash points into, and any holding a notice or an error.
  function initFold(box) {
    var cards = box.querySelectorAll(":scope > .card");
    var target = location.hash && document.getElementById(location.hash.slice(1));
    for (var i = 0; i < cards.length; i++) {
      var card = cards[i];
      var head = card.querySelector("h2");
      if (!head || head.parentNode !== card) continue;
      head.classList.add("foldhead");
      head.setAttribute("role", "button");
      head.setAttribute("tabindex", "0");
      var open = i === 0 || (target && card.contains(target)) || card.querySelector(".notice, [aria-invalid=true]");
      card.classList.toggle("folded", !open);
      head.setAttribute("aria-expanded", open ? "true" : "false");
    }
  }
  function toggleFold(head) {
    var card = head.parentNode;
    var closed = card.classList.toggle("folded");
    head.setAttribute("aria-expanded", closed ? "false" : "true");
  }
  window.addEventListener("hashchange", function () {
    var target = document.getElementById(location.hash.slice(1));
    var card = target && target.closest("[data-fold] > .card.folded");
    var head = card && card.querySelector(":scope > .foldhead");
    if (head) toggleFold(head);
  });
  var folds = document.querySelectorAll("[data-fold]");
  for (var f = 0; f < folds.length; f++) initFold(folds[f]);
  document.addEventListener("click", function (e) {
    var head = e.target.closest && e.target.closest("[data-fold] .foldhead");
    if (head) toggleFold(head);
  });
  document.addEventListener("keydown", function (e) {
    if ((e.key === "Enter" || e.key === " ") && e.target.classList && e.target.classList.contains("foldhead")) { e.preventDefault(); toggleFold(e.target); }
  });
  // Voice search: the mic in a search box dictates into it and searches. Shown only where the browser can listen.
  // Tap once to start (mic turns red with a stop square), tap again to stop. The browser also ends a listen after a
  // pause; either way the text heard is searched once the browser has finished (onend), and the mic shows a spinner
  // only while that last result is being delivered.
  var Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
  var VOICE_ERRORS = {
    "not-allowed": [ "Allow the microphone for this site, then try again.", "اسمح للمايك للموقع ده، وجرب تاني." ],
    "service-not-allowed": [ "Allow the microphone for this site, then try again.", "اسمح للمايك للموقع ده، وجرب تاني." ],
    "audio-capture": [ "No microphone found. Connect one or type.", "مفيش مايك متوصل. وصّل مايك أو اكتب." ],
    "network": [ "Speech service is unreachable. Type your search instead.", "خدمة الصوت مش متاحة دلوقتي. اكتب بحثك." ],
    "ai": [ "The AI couldn't write that down. Tap the mic again to use the phone's voice.", "الذكاء الاصطناعي مقدرش يكتبها. اضغط المايك تاني عشان صوت التليفون." ],
    "no-speech": [ "Couldn't hear you. Try again or type.", "مسمعناش كويس. جرب تاني أو اكتب." ]
  };
  function setMic(btn, state) {
    btn.classList.toggle("recording", state === "recording");
    btn.classList.toggle("busy", state === "busy");
    btn.setAttribute("aria-pressed", state === "recording" ? "true" : "false");
    if (state !== "recording") railOff(btn);
    labelAct(btn);
  }
  // The round button's name follows what it does now: voice (empty box), search (typed text) or send (recording).
  function labelAct(btn) {
    var form = btn.form || btn.closest("form");
    var input = form && form.querySelector("input[name=q]");
    var typed = !!(input && input.value.trim());
    if (form) form.classList.toggle("has-text", typed);
    btn.setAttribute("aria-label", btn.classList.contains("recording") ? btn.getAttribute("data-l-send") : typed ? btn.getAttribute("data-l-go") : btn.getAttribute("data-l-mic"));
  }
  // The recording rail (voice.js) replaces the input while a note is recorded; Esc or the bin throws it away.
  function railOn(btn, form, input) {
    var prev = input.value;
    form.classList.add("is-rec");
    btn._railCtl = window.WHRail.open({ parent: form, before: btn, send: false, onDiscard: function () { discardNote(btn, form, input, prev); } });
    btn.focus();
  }
  function railOff(btn) {
    var ctl = btn._railCtl;
    if (!ctl) return;
    btn._railCtl = null;
    ctl.close();
    (btn.form || btn.closest("form")).classList.remove("is-rec");
  }
  function discardNote(btn, form, input, prev) {
    var rec = btn._rec;
    var ctl = btn._railCtl;
    if (!rec || !ctl) return;
    btn._railCtl = null;
    btn._discard = !rec.abort; // a MediaRecorder cannot abort: its stop handler must then skip the upload
    btn._rec = null;
    if (rec.abort) { try { rec.abort(); } catch (_) {} } else { try { rec.stop(); } catch (_) {} }
    btn.classList.remove("recording");
    btn.setAttribute("aria-pressed", "false");
    ctl.discard(function () {
      form.classList.remove("is-rec");
      input.value = prev;
      labelAct(btn);
      input.focus();
      window.WHRail.announce(window.WHRail.text.gone);
    });
  }
  function pickType() {
    var types = ["audio/ogg;codecs=opus", "audio/webm;codecs=opus", "audio/mp4", "audio/webm"];
    for (var i = 0; i < types.length; i++) if (window.MediaRecorder && MediaRecorder.isTypeSupported(types[i])) return types[i];
    return "";
  }
  // The search box shows a spinner while a search is on its way (the page changes once the form is sent).
  function busyBox(form, on) {
    var box = form && form.querySelector(".searchbox");
    if (box) box.classList.toggle("busy", on);
  }
  function send(form) {
    busyBox(form, true);
    form.submit();
  }
  function reviewVoice(btn, input, text) {
    input.value = text;
    labelAct(btn);
    input.focus();
    window.WHRail.announce(EN ? "Review the transcript, then search." : "راجع الكلام، وبعدين ابحث.");
  }
  // Records a note and sends it to the server, which writes it down with the AI. Falls back to the phone's speech
  // when the server cannot (btn._phone is set, and the next tap uses the phone).
  function transcribe(btn, form, blob) {
    var data = new FormData();
    data.append("voice", blob, "note");
    var meta = document.querySelector('meta[name="csrf-token"]');
    setMic(btn, "busy");
    fetch(btn.getAttribute("data-voice-url"), { method: "POST", body: data, credentials: "same-origin", headers: { "X-CSRF-Token": meta ? meta.content : "" } })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (out) {
        setMic(btn, "idle");
        if (out.ok && out.j.q) {
          // Proof the voice note is already paid, so searching its words costs nothing more.
          var vt = form.querySelector("input[name=vt]") || form.appendChild(Object.assign(document.createElement("input"), { type: "hidden", name: "vt" }));
          vt.value = out.j.voiceToken || "";
          return reviewVoice(btn, form.querySelector("input[name=q]"), out.j.q);
        }
        if (out.j.fallback) btn._phone = true;
        toast(out.j.error || (EN ? VOICE_ERRORS["no-speech"][0] : VOICE_ERRORS["no-speech"][1]), true);
      })
      .catch(function () {
        setMic(btn, "idle");
        btn._phone = true;
        toast(EN ? VOICE_ERRORS.ai[0] : VOICE_ERRORS.ai[1], true);
      });
  }
  function recordNote(btn, form) {
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
      var type = pickType();
      var rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
      var chunks = [];
      rec.ondataavailable = function (ev) { if (ev.data.size) chunks.push(ev.data); };
      rec.onstop = function () {
        btn._rec = null;
        stream.getTracks().forEach(function (t) { t.stop(); });
        if (btn._discard) { btn._discard = false; return; }
        transcribe(btn, form, new Blob(chunks, { type: rec.mimeType || type || "audio/webm" }));
      };
      btn._rec = rec;
      rec.start();
      setMic(btn, "recording");
      railOn(btn, form, form.querySelector("input[name=q]"));
    }).catch(function () {
      toast(EN ? VOICE_ERRORS["not-allowed"][0] : VOICE_ERRORS["not-allowed"][1], true);
    });
  }
  // The phone's own speech recognition, used when the AI path is not available.
  function listenPhone(btn, form, input) {
    var rec = new Speech();
    var heard = "";
    var failed = false;
    var timer = null;
    // Some browsers start listening but never send results or an end event. Give up after a while so the mic is not
    // stuck red or spinning, and say what to do.
    rec.guard = function (ms) {
      clearTimeout(timer);
      timer = setTimeout(function () {
        if (btn._rec !== rec) return;
        try { rec.abort(); } catch (_) {}
        btn._rec = null;
        setMic(btn, "idle");
        if (heard) reviewVoice(btn, input, heard);
        else toast(EN ? "Voice didn't respond. Check the mic, or type your search." : "الصوت مردش. اتأكد من المايك، أو اكتب بحثك.", true);
      }, ms);
    };
    rec.lang = EN ? "en-US" : "ar-EG";
    rec.interimResults = true;
    rec.continuous = false;
    btn._rec = rec;
    rec.onresult = function (ev) {
      var text = "";
      for (var i = 0; i < ev.results.length; i++) text += ev.results[i][0].transcript;
      heard = text.trim();
      input.value = text;
      rec.guard(10000);
    };
    rec.onerror = function (ev) {
      failed = true;
      var msg = VOICE_ERRORS[ev.error];
      if (msg) toast(EN ? msg[0] : msg[1], true);
    };
    rec.onend = function () {
      clearTimeout(timer);
      if (btn._rec !== rec) return;
      btn._rec = null;
      setMic(btn, "idle");
      if (failed) return;
      if (heard) reviewVoice(btn, input, heard);
      else toast(EN ? VOICE_ERRORS["no-speech"][0] : VOICE_ERRORS["no-speech"][1], true);
    };
    try {
      rec.start();
      setMic(btn, "recording");
      railOn(btn, form, input);
      rec.guard(12000);
    } catch (_) {
      btn._rec = null;
      toast(EN ? VOICE_ERRORS["no-speech"][0] : VOICE_ERRORS["no-speech"][1], true);
    }
  }
  function listen(btn) {
    if (btn._rec) {
      // Keep the recorder in a local: its end handler may clear btn._rec before stop() returns.
      var active = btn._rec;
      setMic(btn, "busy");
      active.stop();
      if (active.guard) active.guard(4000);
      return;
    }
    var form = btn.form || btn.closest("form");
    var input = form && form.querySelector("input[name=q]");
    if (!input) return;
    input.blur(); // dismiss the keyboard so the mic's state is what the user sees
    if (canRecord() && btn.getAttribute("data-voice-url") && !btn._phone) return recordNote(btn, form);
    btn._phone = false;
    listenPhone(btn, form, input);
  }
  function canRecord() {
    return !!(window.MediaRecorder && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  }
  // Enter (or the iPhone's blue Go key) searches the typed text. It never starts the mic. Arabic input composes with
  // isComposing, so Enter there only picks the word.
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Enter" || e.isComposing) return;
    var input = e.target.closest && e.target.closest("form[role=search] input[name=q]");
    if (!input) return;
    e.preventDefault();
    input.blur();
    if (input.value.trim()) { busyBox(input.form, true); if (input.form.requestSubmit) input.form.requestSubmit(); else send(input.form); }
  });
  // The round button: typed text searches (a normal submit); an empty box records. Its label follows the text.
  var mics = document.querySelectorAll("[data-mic]");
  for (var m = 0; m < mics.length; m++) {
    (function (btn) {
      var form = btn.form || btn.closest("form");
      var input = form && form.querySelector("input[name=q]");
      if (input) input.addEventListener("input", function () { labelAct(btn); });
      btn.addEventListener("click", function (e) {
        e.preventDefault();
        if (!btn._rec && input && input.value.trim()) { busyBox(form, true); if (form.requestSubmit) form.requestSubmit(); else form.submit(); return; }
        if (btn.classList.contains("busy")) return;
        if (!btn._rec && btn.hasAttribute("data-ai-off")) return toast(document.body.getAttribute("data-ai-off-hint") || "", true);
        if (!btn._rec && !Speech && !canRecord()) return toast(EN ? "Voice is not supported here. Type your search." : "الصوت مش مدعوم هنا. اكتب بحثك.", true);
        if (btn._rec) window.WHRail.announce(window.WHRail.text.sent);
        listen(btn);
      });
    })(mics[m]);
  }
  // A voice file picked on the unit form runs the same "fill from a voice note" request as the record button.
  document.addEventListener("change", function (e) {
    var input = e.target;
    if (!input || !input.matches || !input.matches("[data-voice-file]")) return;
    var n = input.files ? input.files.length : 0;
    if (n > 5) { input.value = ""; toast(EN ? "Up to 5 voice notes at a time." : "لحد 5 فويس نوت في المرة.", true); return; }
    var per = Number(input.getAttribute("data-cost")) || 0;
    if (n > 1 && per) toast(EN ? n + " voice notes · " + n * per + " credits" : n + " فويس نوت · " + n * per + " رصيد", false);
    var box = input.closest("section") || input.form;
    var fill = box && box.querySelector('[data-ai="unit_fill"]');
    if (fill && window.htmx) htmx.trigger(fill, "click");
    else if (input.form) input.form.submit();
  });
  // The home page's mic opens search with ?voice=1. Listening never starts on page load: browsers ask for the
  // microphone then, on every visit and back-navigation. Focus the box and let the user tap the mic.
  var start = document.querySelector("[data-voice-start]");
  if (start) start.focus();
  // Place suggestions: compounds, their other names, areas and sub-zones in one list (GET /app/places/suggest).
  var placeTimer = null;
  document.addEventListener("input", function (e) {
    var input = e.target;
    if (!input || !input.matches || !input.matches("[data-place-suggest]")) return;
    var list = document.getElementById(input.getAttribute("list"));
    var q = input.value.trim();
    if (!list || q.length < 2) return;
    clearTimeout(placeTimer);
    placeTimer = setTimeout(function () {
      fetch("/app/places/suggest?q=" + encodeURIComponent(q), { credentials: "same-origin", headers: { Accept: "application/json" } })
        .then(function (r) { return r.ok ? r.json() : { items: [] }; })
        .then(function (d) {
          list.innerHTML = "";
          window.__placeItems = d.items || [];
          window.__placeQ = q.toLowerCase();
          (d.items || []).forEach(function (it) {
            var o = document.createElement("option");
            o.value = it.label || it.name_en || it.name_ar;
            // Both names are searchable, so typing English finds an Arabic-shown place and the reverse.
            o.label = [it.path, it.name_en, it.name_ar].filter(Boolean).join(" · ");
            list.appendChild(o);
          });
        })
        .catch(function () {});
    }, 200);
  });
  // Area and sub-zone boxes work like the compound box: a native suggestion list (datalist) that the browser filters as
  // you type. Its entries are the names and aliases of the areas (sub-zones: only those of the chosen area), and a name
  // or alias picks its area. The hidden select keeps the id the form sends.
  var normalizeArea = function (t) {
    return String(t || "").toLowerCase().replace(/[\u064B-\u0652\u0640]/g, "").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/\s+/g, " ").trim();
  };
  var areaBoxOf = function (box) {
    var sel = box.form && box.form.querySelector('select[name="' + box.getAttribute("data-area-input") + '"]');
    var list = document.getElementById(box.getAttribute("data-list") || box.getAttribute("list") || "");
    return sel && list ? { sel: sel, list: list } : null;
  };
  var setAreaValue = function (sel, value) {
    // Only a real change is written: even an unchanged write to a form control while typing makes Chrome stop
    // refreshing the suggestion list under the box.
    if (sel.value === value) return;
    sel.value = value;
    // Setting the value from code fires no change event, but the review and the Save check listen for one.
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  };
  var areaTerms = function (opt) {
    return (opt.getAttribute("data-search") || "").split(" | ").concat(opt.textContent).map(function (t) { return t.trim(); }).filter(Boolean);
  };
  var areaIdFor = function (box) {
    var c = areaBoxOf(box);
    var typed = normalizeArea(box.value);
    if (!c || !typed) return "";
    var hits = Array.prototype.filter.call(c.sel.options, function (opt) {
      return opt.value && areaTerms(opt).some(function (t) { return normalizeArea(t) === typed; });
    });
    var hit = hits.filter(function (o) { return o.value === c.sel.value; })[0] || hits[0]; // keep the picked one among same names
    return hit ? hit.value : "";
  };
  // The suggestion list: every name and alias of the areas; for a sub-zone, only the chosen area's sub-zones.
  var fillAreaList = function (box) {
    var c = areaBoxOf(box);
    if (!c) return;
    var areaSel = box.form.querySelector('select[name="area_id"]');
    var under = c.sel.name === "subzone_id" && areaSel && areaSel.value ? areaSel.value : null;
    var seen = {};
    c.list.innerHTML = "";
    Array.prototype.forEach.call(c.sel.options, function (opt) {
      if (!opt.value || (under !== null && opt.getAttribute("data-parent") !== under)) return;
      areaTerms(opt).forEach(function (term) {
        if (seen[normalizeArea(term)]) return;
        seen[normalizeArea(term)] = true;
        var o = document.createElement("option");
        o.value = term;
        c.list.appendChild(o);
      });
    });
  };
  // The suggestions show as the app's own list (not the browser's datalist, which cannot be styled): the names and aliases of
  // the list that match what is typed, picked by click or Enter.
  var showAreaList = function (box) {
    var c = areaBoxOf(box);
    var pop = box.parentNode && box.parentNode.querySelector("[data-area-list]");
    if (!c || !pop) return;
    var typed = normalizeArea(box.value);
    var areaSel = box.form.querySelector('select[name="area_id"]');
    var under = c.sel.name === "subzone_id" && areaSel && areaSel.value ? areaSel.value : null;
    var opts = Array.prototype.filter.call(c.sel.options, function (o) { return o.value && (under === null || o.getAttribute("data-parent") === under); });
    var count = {};
    opts.forEach(function (o) { var k = normalizeArea(o.textContent); count[k] = (count[k] || 0) + 1; });
    // One row per place (an alias hit shows the main name); same-named places show their parent so they can be told apart.
    var hits = opts.filter(function (o) {
      return !typed || areaTerms(o).some(function (t) { return normalizeArea(t).indexOf(typed) >= 0; });
    }).slice(0, 8);
    pop.innerHTML = "";
    hits.forEach(function (o) {
      var b = document.createElement("button");
      var parent = o.parentNode && o.parentNode.label;
      b.type = "button"; b.className = "ubox-opt"; b.setAttribute("role", "option");
      b.setAttribute("data-id", o.value); b.setAttribute("data-name", o.textContent);
      b.textContent = o.textContent + (count[normalizeArea(o.textContent)] > 1 && parent ? " — " + parent : "");
      pop.appendChild(b);
    });
    pop.hidden = !hits.length;
  };
  document.addEventListener("mousedown", function (e) {
    var opt = e.target && e.target.closest && e.target.closest("[data-area-list] .ubox-opt");
    if (!opt) return;
    e.preventDefault(); // keep the focus in the box
    var box = opt.closest("label").querySelector("[data-area-input]");
    box.value = opt.getAttribute("data-name");
    var c = areaBoxOf(box);
    if (c) setAreaValue(c.sel, opt.getAttribute("data-id")); // by id: same-named places differ only by parent
    var pop = opt.parentNode;
    box.dispatchEvent(new Event("input", { bubbles: true }));
    box.dispatchEvent(new Event("change", { bubbles: true }));
    pop.hidden = true;
  });
  document.addEventListener("focusout", function (e) {
    var box = e.target;
    if (!box || !box.matches || !box.matches("[data-area-input]")) return;
    setTimeout(function () { var pop = box.parentNode && box.parentNode.querySelector("[data-area-list]"); if (pop) pop.hidden = true; }, 150);
  });
  document.addEventListener("keydown", function (e) {
    var box = e.target;
    if (e.key === "Escape" && box && box.matches && box.matches("[data-area-input]")) { var pop = box.parentNode.querySelector("[data-area-list]"); if (pop) pop.hidden = true; }
  });
  document.addEventListener("input", function (e) {
    var box = e.target;
    if (!box || !box.matches || !box.matches("[data-area-input]")) return;
    showAreaList(box);
    var c = areaBoxOf(box);
    if (!c) return;
    var id = areaIdFor(box);
    setAreaValue(c.sel, id);
    box.setCustomValidity(!normalizeArea(box.value) || id ? "" : box.getAttribute("data-msg-pick") || "");
  });
  document.addEventListener("focusin", function (e) {
    if (e.target && e.target.matches && e.target.matches("[data-area-input]")) { fillAreaList(e.target); showAreaList(e.target); }
  });
  // Changing the area refills the sub-zone list and drops a sub-zone that belongs to another area.
  document.addEventListener("change", function (e) {
    var areaSel = e.target;
    if (!areaSel || areaSel.name !== "area_id" || !areaSel.form) return;
    var subSel = areaSel.form.querySelector('select[name="subzone_id"]');
    var subBox = areaSel.form.querySelector('input[data-area-input="subzone_id"]');
    if (!subSel || !subBox) return;
    fillAreaList(subBox);
    subBox.disabled = !areaSel.value; // sub-zone waits for an area
    var opt = subSel.selectedOptions[0];
    if (subSel.value && areaSel.value && opt && opt.getAttribute("data-parent") !== areaSel.value) {
      subBox.value = "";
      subBox.setCustomValidity("");
      setAreaValue(subSel, "");
    }
  });
  // A compound brings its own area (filled and locked); a compound or area the list does not know makes the area
  // mandatory and ticks "not in the list" so the new place goes to the approval queue with its area.
  // The list is read for the typed value itself: a change that comes before its suggestions arrived (fast typing, paste,
  // autofill) asks for them first, so a known compound is never taken for a new one.
  document.addEventListener("change", function (e) {
    var input = e.target;
    if (!input || !input.matches || !input.matches("[data-place-suggest]")) return;
    var typed = input.value.trim();
    if (typed.length >= 2 && window.__placeQ !== typed.toLowerCase() && window.fetch) {
      clearTimeout(placeTimer);
      fetch("/app/places/suggest?q=" + encodeURIComponent(typed), { credentials: "same-origin", headers: { Accept: "application/json" } })
        .then(function (r) { return r.ok ? r.json() : { items: [] }; })
        .catch(function () { return { items: [] }; })
        .then(function (d) {
          window.__placeItems = d.items || [];
          window.__placeQ = typed.toLowerCase();
          if (input.value.trim() === typed) input.dispatchEvent(new Event("change", { bubbles: true }));
        });
      return;
    }
    placeArea(input);
  });
  // Place box states: known place -> its area shown as one line (boxes stay hidden); unknown name -> a warning with close
  // matches and an "add as new" button; add-new opens a small part with the required area and the optional extras.
  function placeBits(input) {
    var form = input.form;
    var box = input.closest("[data-place]");
    if (!form || !box) return null;
    return {
      box: box, areaSel: form.querySelector('select[name="area_id"]'), subSel: form.querySelector('select[name="subzone_id"]'),
      areaInput: form.querySelector('input[data-area-input="area_id"]'),
      isNew: form.querySelector('input[name="compound_new"]'), panel: box.querySelector("[data-place-new]"),
      warn: box.querySelector("[data-place-warn]"), sum: box.querySelector("[data-place-summary]"), input: input
    };
  }
  function optText(sel) { return sel && sel.value && sel.selectedOptions[0] ? sel.selectedOptions[0].textContent : ""; }
  // A value set from code (a known compound fills its area) also shows in the visible box next to the select.
  function areaSync(sel) {
    var box = sel && sel.form && sel.form.querySelector('input[data-area-input="' + sel.name + '"]');
    if (!box) return;
    box.value = optText(sel);
    box.setCustomValidity("");
  }
  function placeShowSummary(b) {
    areaSync(b.areaSel);
    areaSync(b.subSel);
    var t = [optText(b.areaSel), optText(b.subSel)].filter(Boolean).join(" › ");
    b.sum.querySelector("[data-place-path]").textContent = t;
    b.sum.hidden = !t;
  }
  function placeOpenNew(b, open) {
    b.panel.hidden = !open;
    b.isNew.disabled = !open;
    if (open) { b.warn.hidden = true; b.sum.hidden = true; b.areaInput.setAttribute("required", "required"); } else { b.areaInput.removeAttribute("required"); }
  }
  function placeArea(input) {
    var b = placeBits(input);
    if (!b || !b.areaSel) return;
    var v = input.value.trim().toLowerCase();
    var hit = (window.__placeItems || []).filter(function (it) { return (it.name_en || "").toLowerCase() === v || (it.name_ar || "").toLowerCase() === v; })[0];
    b.warn.hidden = true;
    if (!v) { placeOpenNew(b, false); b.sum.hidden = true; return; }
    if (hit && hit.area_id) {
      placeOpenNew(b, false);
      b.areaSel.value = hit.area_id;
      if (b.subSel) b.subSel.value = hit.kind === "compound" || hit.subzone_id ? hit.subzone_id || "" : b.subSel.value;
      b.areaSel.dispatchEvent(new Event("change", { bubbles: true })); // same handler as a manual pick: enables and refills the sub-zone box
      placeShowSummary(b);
      return;
    }
    if (!b.panel.hidden) return; // the add-new part is already open for this name
    b.sum.hidden = true;
    var items = (window.__placeItems || []).slice(0, 3);
    b.warn.querySelector("[data-place-warn-text]").textContent = (b.box.getAttribute("data-msg-warn") || "").replace("%s", input.value.trim());
    var did = b.warn.querySelector("[data-place-did]");
    did.innerHTML = "";
    items.forEach(function (it) {
      var btn = document.createElement("button");
      btn.type = "button"; btn.className = "ui-btn quiet sm"; btn.setAttribute("data-place-pick", it.label || it.name_en || it.name_ar);
      btn.textContent = (it.label || it.name_en || it.name_ar) + (it.path ? " · " + it.path : "");
      did.appendChild(btn);
    });
    b.warn.hidden = false;
  }
  document.addEventListener("click", function (e) {
    var t = e.target && e.target.closest ? e.target.closest("[data-place-add],[data-place-cancel],[data-place-pick]") : null;
    if (!t) return;
    var box = t.closest("[data-place]");
    var input = box && box.querySelector("[data-place-suggest]");
    var b = input && placeBits(input);
    if (!b) return;
    if (t.hasAttribute("data-place-pick")) {
      input.value = t.getAttribute("data-place-pick");
      input.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (t.hasAttribute("data-place-add")) {
      b.areaSel.value = ""; if (b.subSel) b.subSel.value = "";
      placeOpenNew(b, true);
      b.areaSel.focus();
    } else {
      placeOpenNew(b, false);
      b.warn.hidden = true;
      input.focus();
    }
  });
})();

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
