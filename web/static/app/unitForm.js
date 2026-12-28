// web/static/app/unitForm.js — part of app.js (served joined, see web/appScript.js): the add and edit unit form.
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
    function fmtPhone(v) {
      var d = latin(v).replace(/\D/g, "");
      var m = d.match(/^(?:20)?0?(1[0125]\d{8})$/);
      if (m) {
        var n = "0" + m[1];
        return n.slice(0, 4) + " " + n.slice(4, 7) + " " + n.slice(7);
      }
      if (/^00/.test(d)) d = d.slice(2);
      return "+" + d;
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
    hint("owner_phone", function (v) { return okPhone(v) ? "✅ " + fmtPhone(v) : (EN ? "⚠️ Egyptian numbers are 11 digits (01…); a foreign number starts with + and the country code. No landlines" : "⚠️ الرقم المصري 11 رقم (01…)، والأجنبي يبدأ بـ + وكود الدولة. مفيش أرضي"); }, EN ? "Mobile only (no landlines): 01012345678, or a foreign number with + and the country code (+971…)." : "موبايل بس (مش أرضي): 01012345678، أو رقم أجنبي بـ + وكود الدولة (+971…).");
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

  // Every shared phone box (label.ui-phone): formatted readback + green checkmark once a valid mobile/international number is entered.
  (function () {
    var DIG = { "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9" };
    var latin = function (t) { return String(t).replace(/[٠-٩]/g, function (c) { return DIG[c]; }); };
    function okPhone(v) {
      var t = latin(v).trim(), d = t.replace(/\D/g, "");
      if (/[^\d\s+\-().]/.test(t)) return false;
      if (/^(20)?0?1[0125]\d{8}$/.test(d)) return true;
      var intl = /^\+/.test(t) || /^00/.test(d);
      if (/^00/.test(d)) d = d.slice(2);
      return intl && d.length >= 8 && d.length <= 15 && d.charAt(0) !== "0";
    }
    function fmtPhone(v) {
      var d = latin(v).replace(/\D/g, "");
      var m = d.match(/^(?:20)?0?(1[0125]\d{8})$/);
      if (m) {
        var n = "0" + m[1];
        return n.slice(0, 4) + " " + n.slice(4, 7) + " " + n.slice(7);
      }
      if (/^00/.test(d)) d = d.slice(2);
      return "+" + d;
    }
    function wire(inp) {
      if (inp._phone || (inp.closest && inp.closest("#unit-form") && inp.name === "owner_phone")) return;
      inp._phone = true;
      var s = document.createElement("small");
      s.className = "muted"; s.setAttribute("dir", "ltr"); s.setAttribute("aria-live", "polite"); s.setAttribute("data-phone-readback", inp.name || "");
      inp.parentNode.appendChild(s);
      var run = function () { s.textContent = inp.value && okPhone(inp.value) ? "✅ " + fmtPhone(inp.value) : ""; };
      inp.addEventListener("input", run);
      run();
    }
    var wireAll = function (root) { [].forEach.call((root && root.querySelectorAll ? root : document).querySelectorAll('label.ui-phone input[type="tel"]'), wire); };
    wireAll(document);
    document.addEventListener("htmx:load", function (e) { wireAll(e.target); });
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
    function formatPlain(val) {
      if (/[^\d.,\s٠-٩]/.test(val)) return val;
      var d = latin(val).replace(/[^\d.]/g, "");
      if (!d) return val;
      var parts = d.split(".");
      return parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (parts.length > 1 ? "." + parts[1] : "");
    }
    function wire(inp) {
      if (inp._money) return;
      inp._money = true;
      if (inp.value) inp.value = formatPlain(inp.value);
      var s = document.createElement("small");
      s.className = "muted"; s.setAttribute("aria-live", "polite"); s.setAttribute("data-readback", inp.name);
      inp.parentNode.appendChild(s);
      var run = function () {
        var n = inp.value ? readPrice(inp.value) : null;
        s.textContent = !inp.value ? "" : n ? "= " + shortPrice(n) : (EN ? "Not read as a price yet" : "لسه مش مقروء كسعر");
      };
      inp.addEventListener("input", function () {
        run();
        // "9 مليون", "9m", "250 ألف": a number with a word is left as typed (the readback shows its value); only plain digits get commas.
        if (/[^\d.,\s٠-٩]/.test(inp.value)) return;
        var before = inp.value;
        var caret = inp.selectionStart;
        var rawBefore = caret == null ? null : latin(before.slice(0, caret)).replace(/[^\d.]/g, "").length;
        var next = formatPlain(before);
        if (next === before) return;
        inp.value = next;
        if (rawBefore != null && inp.setSelectionRange) {
          var seen = 0, pos = next.length;
          for (var i = 0; i < next.length; i++) {
            if (seen === rawBefore) { pos = i; break; }
            if (next.charAt(i) !== ",") seen++;
          }
          try { inp.setSelectionRange(pos, pos); } catch (e) {}
        }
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
