// web/static/coldcalls.js — Live SSE updates and optimistic 409 self-healing for Cold Calls and Leads.
(function () {
  "use strict";

  // A form with unsaved typing in its notes box keeps its old version, so saving it gets a 409 instead of silently overwriting a newer note.
  function bumpVersions(rowEl, version) {
    var verInputs = rowEl.querySelectorAll('input[name="version"]');
    for (var i = 0; i < verInputs.length; i++) {
      var form = verInputs[i].form;
      var note = form && form.querySelector('[name="notes"]');
      if (note && note.value !== note.defaultValue) continue;
      verInputs[i].value = String(version);
    }
  }

  var sheetEl = document.querySelector("[data-cc-sheet]");
  if (sheetEl && typeof EventSource !== "undefined") {
    var sheetId = sheetEl.getAttribute("data-cc-sheet");
    var es = new EventSource("/app/cold-calls/stream?sheetId=" + encodeURIComponent(sheetId));
    es.addEventListener("cold_call", function (ev) {
      try {
        var payload = JSON.parse(ev.data || "{}");
        if (payload.row && payload.row.id) {
          var rowEl = document.querySelector('[data-cc-row="' + payload.row.id + '"]');
          if (rowEl) {
            rowEl.classList.add("cc-updated");
            var st = rowEl.querySelector("[data-cc-status]");
            if (st) st.textContent = payload.row.statusLabel || payload.row.status;
            bumpVersions(rowEl, payload.row.version);
          }
        }
      } catch (e) {
        // ignore parse errors
      }
    });
  }

  var leadsEl = document.querySelector("[data-leads-live]");
  if (leadsEl && typeof EventSource !== "undefined") {
    var les = new EventSource("/app/leads/stream");
    les.addEventListener("lead", function () {
      var banner = document.querySelector("[data-leads-live-note]");
      if (banner) banner.hidden = false;
    });
  }

  // Sync "Include call notes when creating unit" toggle with Create Unit links.
  var notesToggle = document.querySelector("[data-cc-include-notes]");
  if (notesToggle) {
    notesToggle.addEventListener("change", function () {
      var val = notesToggle.checked ? "1" : "0";
      var links = document.querySelectorAll("[data-cc-create-unit]");
      for (var i = 0; i < links.length; i++) {
        var rowId = links[i].getAttribute("data-row-id");
        if (rowId) links[i].href = "/app/units/new?ccRow=" + encodeURIComponent(rowId) + "&ccNotes=" + val;
      }
    });
  }

  // Calling queue: after tapping Call, open "Log outcome" so the result is recorded on return.
  document.addEventListener("click", function (ev) {
    var call = ev.target && ev.target.closest && ev.target.closest("[data-cc-call]");
    if (!call) return;
    var row = call.closest("[data-cc-row]");
    var log = row && row.querySelector("[data-cc-log]");
    if (!log) return;
    log.open = true;
    setTimeout(function () { log.scrollIntoView({ block: "center" }); var b = log.querySelector("button"); if (b) b.focus(); }, 300);
  });

  // Intercept inline Cold Call AJAX forms for instant updates and 409 self-healing without full reload.
  document.addEventListener("submit", async function (ev) {
    var form = ev.target;
    if (!form || !form.hasAttribute("data-cc-ajax") || ev.defaultPrevented) return;
    ev.preventDefault();
    var tokenEl = form.querySelector('input[name="_csrf"]');
    var token = tokenEl ? tokenEl.value : "";
    var data = {};
    var fields = form.querySelectorAll("input, select, textarea");
    for (var i = 0; i < fields.length; i++) {
      var el = fields[i];
      if (!el.name || el.name === "_csrf") continue;
      if ((el.type === "checkbox" || el.type === "radio") && !el.checked) continue;
      data[el.name] = el.value;
    }
    if (ev.submitter && ev.submitter.name) {
      data[ev.submitter.name] = ev.submitter.value;
    }
    if (form.getAttribute("aria-busy") === "true") return;
    var buttons = form.querySelectorAll("button");
    form.setAttribute("aria-busy", "true");
    for (var b = 0; b < buttons.length; b++) buttons[b].disabled = true;
    var done = function () {
      form.removeAttribute("aria-busy");
      for (var k = 0; k < buttons.length; k++) buttons[k].disabled = false;
    };
    try {
      var resp = await fetch(form.action, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": token },
        body: JSON.stringify(data)
      });
      var body = await resp.json().catch(function () { return {}; });
      var msgBox = document.querySelector("[data-cc-notice]");
      if (resp.status === 409 && body.row) {
        var rowEl = document.querySelector('[data-cc-row="' + body.row.id + '"]');
        if (rowEl) {
          var st = rowEl.querySelector("[data-cc-status]");
          if (st) st.textContent = body.row.statusLabel || body.row.status;
          bumpVersions(rowEl, body.row.version);
        }
        if (msgBox) {
          msgBox.textContent = body.message || "Updated elsewhere";
          msgBox.hidden = false;
        }
        done();
        return;
      }
      if (!resp.ok) {
        if (msgBox) {
          msgBox.textContent = body.message || "Error";
          msgBox.hidden = false;
        }
        done();
        return;
      }
      if (body.outcome === "existing_lead" && msgBox) {
        msgBox.textContent = body.message || "Already handled in CRM";
        msgBox.hidden = false;
        setTimeout(function () { window.location.reload(); }, 900);
        return;
      }
      // Calling queue: an owner saved with "next" asks about the unit first; "stay" keeps this row open.
      var queueMode = new URL(window.location.href).searchParams.get("calling") === "1";
      if (queueMode && body.row && (data.after === "stay" || (data.after === "next" && /convert-owner$/.test(form.action)))) {
        var here = new URL(window.location.href);
        ["undo", "v", "cbCancelled", "other", "kind", "unit"].forEach(function (k) { here.searchParams.delete(k); });
        here.searchParams.set("stay", body.row.id);
        if (data.after === "next") here.searchParams.set("unit", "1");
        if (body.requestError) here.searchParams.set("requestWarning", "1");
        window.location.assign(here);
        return;
      }
      if (body.undoable && body.row) {
        var next = new URL(window.location.href);
        next.searchParams.set("undo", body.row.id);
        next.searchParams.set("v", String(body.row.version));
        if (body.callbackCancelled) next.searchParams.set("cbCancelled", "1"); else next.searchParams.delete("cbCancelled");
        if (body.otherSheets) next.searchParams.set("other", String(body.otherSheets)); else next.searchParams.delete("other");
        if (body.undoKind) next.searchParams.set("kind", body.undoKind); else next.searchParams.delete("kind");
        window.location.assign(next);
      } else if (body.requestError) {
        var url = new URL(window.location.href);
        url.searchParams.set("requestWarning", "1");
        window.location.assign(url);
      } else {
        // Reload without a stale wrong-number undo offer.
        var clean = new URL(window.location.href);
        ["undo", "v", "cbCancelled", "other", "kind", "stay", "unit"].forEach(function (k) { clean.searchParams.delete(k); });
        window.location.assign(clean);
      }
    } catch (e) {
      // Offline: a plain form post would lose the tapped button (the status), so ask for a retry instead.
      done();
      var box = document.querySelector("[data-cc-notice]");
      if (box) {
        box.textContent = (document.documentElement.lang || "").indexOf("ar") === 0 ? "مفيش نت دلوقتي. جرّب تاني." : "No connection. Please try again.";
        box.hidden = false;
      }
    }
  });
})();
