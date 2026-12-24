// web/static/app/settings.js — part of app.js (served joined, see web/appScript.js): Settings tabs, notification preferences, folded cards.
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
