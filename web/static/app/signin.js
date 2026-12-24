// web/static/app/signin.js — part of app.js (served joined, see web/appScript.js): web push, passkeys, WhatsApp sign-in.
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
  // Say up front why alerts can't reach this browser, and what to do about it.
  (function () {
    var status = document.querySelector("#push [data-push-status]");
    if (!status) return;
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !window.Notification) {
      status.textContent = tr("This browser can't receive notifications (on iPhone: add the site to the home screen first).", "المتصفح ده مش بيستقبل إشعارات (على الآيفون: ضيف الموقع للشاشة الرئيسية الأول).");
    } else if (Notification.permission === "denied") {
      status.textContent = tr("Notifications are blocked. Allow them in this site's settings (the icon beside the address), then reload.", "الإشعارات مقفولة. اسمح بيها من إعدادات الموقع (العلامة جنب العنوان) وبعدين حدّث الصفحة.");
    } else if (Notification.permission === "default") {
      status.textContent = tr("Not on in this browser yet. Press “Turn on here”.", "لسه مش مفعلة على المتصفح ده. دوس «فعّل الإشعارات هنا».");
    }
  })();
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
