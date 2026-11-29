// web/static/coldcalls.js — Live SSE updates and optimistic 409 self-healing for Cold Calls and Leads.
(function () {
  "use strict";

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
            var verInputs = rowEl.querySelectorAll('input[name="version"]');
            for (var i = 0; i < verInputs.length; i++) verInputs[i].value = String(payload.row.version);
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

  // Intercept inline Cold Call AJAX forms for instant updates and 409 self-healing without full reload.
  document.addEventListener("submit", async function (ev) {
    var form = ev.target;
    if (!form || !form.hasAttribute("data-cc-ajax")) return;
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
          var verInputs = rowEl.querySelectorAll('input[name="version"]');
          for (var j = 0; j < verInputs.length; j++) verInputs[j].value = String(body.row.version);
        }
        if (msgBox) {
          msgBox.textContent = body.message || "Updated elsewhere";
          msgBox.hidden = false;
        }
        return;
      }
      if (!resp.ok) {
        if (msgBox) {
          msgBox.textContent = body.message || "Error";
          msgBox.hidden = false;
        }
        return;
      }
      if (body.outcome === "existing_lead" && msgBox) {
        msgBox.textContent = body.message || "Already handled in CRM";
        msgBox.hidden = false;
        setTimeout(function () { window.location.reload(); }, 900);
        return;
      }
      if (body.requestError) {
        var url = new URL(window.location.href);
        url.searchParams.set("requestWarning", "1");
        window.location.assign(url);
      } else window.location.reload();
    } catch (e) {
      // network error: fallback to standard navigation
      form.removeAttribute("data-cc-ajax");
      form.submit();
    }
  });
})();
