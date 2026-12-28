// web/static/app/forms.js — part of app.js (served joined, see web/appScript.js): messages, errors, locked buttons, Back after save, tabs, location.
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
  // The owner's pages: an old link to a part that now lives on another tab ("#places") goes there.
  var moved = document.querySelector("[data-hash-places]");
  if (moved) {
    var places = JSON.parse(moved.getAttribute("data-hash-places"));
    var follow = function () {
      var id = location.hash.slice(1);
      if (!document.getElementById(id) && Object.prototype.hasOwnProperty.call(places, id)) location.replace(places[id] + "#" + id);
    };
    follow();
    window.addEventListener("hashchange", follow);
  }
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
  var NON_TEXT_INPUTS = { hidden: 1, checkbox: 1, radio: 1, submit: 1, button: 1, reset: 1, file: 1, image: 1, range: 1, color: 1 };
  function isEditableField(el) {
    if (!el || el.disabled || el.readOnly) return false;
    if (el.tagName === "INPUT" && NON_TEXT_INPUTS[(el.type || "text").toLowerCase()]) return false;
    return !el.getClientRects || el.getClientRects().length > 0;
  }
  function applyEnterKeyHints(root) {
    var forms = (root || document).querySelectorAll("form");
    for (var i = 0; i < forms.length; i++) {
      var form = forms[i];
      var nodes = form.querySelectorAll("input, textarea");
      var fields = [];
      for (var j = 0; j < nodes.length; j++) {
        if (isEditableField(nodes[j])) fields.push(nodes[j]);
      }
      var isGet = (form.getAttribute("method") || "get").toLowerCase() === "get";
      var inputCount = 0;
      for (var k = 0; k < fields.length; k++) {
        if (fields[k].tagName === "INPUT") inputCount++;
      }
      for (var m = 0; m < fields.length; m++) {
        var el = fields[m];
        if (el.tagName !== "INPUT" || el.hasAttribute("enterkeyhint")) continue;
        if ((el.type || "").toLowerCase() === "search" || (isGet && ((inputCount === 1 && fields.length === 1) || el.name === "q"))) {
          el.setAttribute("enterkeyhint", "search");
        } else {
          el.setAttribute("enterkeyhint", m === fields.length - 1 ? "done" : "next");
        }
      }
    }
  }
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Enter" || e.isComposing || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
    var el = e.target;
    if (!el || el.tagName !== "INPUT" || el.getAttribute("enterkeyhint") !== "next") return;
    if (el.getAttribute("aria-expanded") === "true") return;
    var form = el.form || (el.closest ? el.closest("form") : null);
    if (!form) return;
    var nodes = form.querySelectorAll("input, textarea, select");
    var found = false;
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (n === el) { found = true; continue; }
      if (!found || !isEditableField(n)) continue;
      e.preventDefault();
      n.focus();
      try { n.scrollIntoView({ block: "center" }); } catch (err) {}
      return;
    }
  });
  applyEnterKeyHints(document);
  document.addEventListener("htmx:afterSettle", function () {
    applyEnterKeyHints(document);
    var moved = document.querySelector("#board .bcard.is-moved, #board .bcard[style*='moved-card']");
    if (moved) moved.scrollIntoView({ inline: "center", block: "nearest" });
  });
