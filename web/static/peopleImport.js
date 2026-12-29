// web/static/peopleImport.js — Shared browser-side .xlsx grid reader for Leads Import and Cold Call Import.
// Parses .xlsx tab-by-tab via ZipRead + XlsxRead in the browser and posts JSON grids to data-grid-url; .csv falls back to standard form submit.
(function () {
  "use strict";
  var form = document.querySelector("form[data-people-grid]");
  if (!form || typeof ZipRead === "undefined" || typeof XlsxRead === "undefined" || typeof DecompressionStream === "undefined") return;
  var ar = document.documentElement.lang === "ar";
  var TEXT = ar
    ? { reading: "قراءة الملف", sending: "إرسال الصفوف", checking: "مراجعة الأرقام", tab: "تاب", of: "من", rows: "صف", fail: "مقدرناش نقرأ الملف. جرب تحفظه تاني كـ .xlsx.", net: "حصلت مشكلة في الاتصال. جرب تاني.", expired: "انتهت الجلسة أو صلاحية الصفحة. حدّث الصفحة وجرب تاني.", xls: "احفظ الملف كـ .xlsx أو .csv وارفعه تاني.", big: "الملف كبير: الحد 5,000 صف و 5 ميجا للملف. قسّمه لأكتر من ملف." }
    : { reading: "Reading the file", sending: "Sending the rows", checking: "Checking phone numbers", tab: "Tab", of: "of", rows: "rows", fail: "Could not read the file. Try saving it again as .xlsx.", net: "A connection problem. Try again.", expired: "Your session expired. Reload the page and try again.", xls: "Save the file as .xlsx or .csv and try again.", big: "File too large: the limit is 5,000 rows and 5 MB per file. Split it into smaller files." };

  var status = form.querySelector("[data-pg-status]");
  var button = form.querySelector("button[type=submit]");
  var box = document.createElement("div");
  box.className = "xi-progress ui-card stack";
  box.hidden = true;
  box.setAttribute("role", "status");
  var title = document.createElement("strong");
  var bar = document.createElement("progress");
  bar.className = "pbar";
  bar.max = 100;
  bar.value = 0;
  var detail = document.createElement("p");
  detail.className = "muted";
  box.appendChild(title);
  box.appendChild(bar);
  box.appendChild(detail);
  if (status) status.parentNode.insertBefore(box, status);

  function show(label, pct, text) {
    box.hidden = false;
    title.textContent = label + " · " + Math.round(pct) + "%";
    bar.value = pct;
    detail.textContent = text || "";
  }
  function say(msg, bad) {
    if (!status) return;
    status.textContent = msg;
    status.className = "ui-notice info" + (bad ? " bad" : "");
    status.hidden = false;
  }

  function extraFields() {
    var out = {};
    var inputs = form.querySelectorAll("input, select");
    for (var i = 0; i < inputs.length; i++) {
      var el = inputs[i];
      if (!el.name || el.name === "_csrf" || el.type === "file") continue;
      if (el.type === "checkbox") {
        out[el.name] = el.checked ? (el.value || "1") : "0";
      } else if (el.type === "radio") {
        if (el.checked) out[el.name] = el.value || "1";
      } else {
        out[el.name] = el.value;
      }
    }
    return out;
  }

  function send(url, token, body, onUpload) {
    return new Promise(function (resolve, reject) {
      var x = new XMLHttpRequest();
      x.open("POST", url);
      x.withCredentials = true;
      x.setRequestHeader("Content-Type", "application/json");
      x.setRequestHeader("X-CSRF-Token", token);
      x.upload.onprogress = function (e) { if (e.lengthComputable) onUpload(e.loaded / e.total); };
      x.upload.onload = function () { onUpload(1); };
      x.onload = function () {
        var data = {};
        try { data = JSON.parse(x.responseText); } catch (e) { data = {}; }
        resolve({ ok: x.status >= 200 && x.status < 300, status: x.status, data: data });
      };
      x.onerror = function () { reject(new Error("network")); };
      x.send(body);
    });
  }

  form.addEventListener("submit", async function (ev) {
    var input = form.querySelector("input[type=file]");
    var file = input && input.files && input.files[0];
    if (file && /\.xls$/i.test(file.name)) {
      ev.preventDefault();
      say(TEXT.xls, true);
      return;
    }
    // A form may cap the file size (cold-call sheets: the same 5 MB the app and the plain upload enforce).
    var maxMb = Number(form.getAttribute("data-max-mb")) || 0;
    if (file && maxMb && file.size > maxMb * 1024 * 1024) {
      ev.preventDefault();
      say(TEXT.big, true);
      return;
    }
    if (!file || !/\.xlsx$/i.test(file.name)) return;
    ev.preventDefault();
    if (button) button.disabled = true;
    if (status) status.hidden = true;
    try {
      show(TEXT.reading, 0, "");
      var zip = await ZipRead.open(file);
      var wb = await XlsxRead.readWorkbook(zip, {
        onProgress: function (p) {
          var frac = p.rowsTotal ? Math.min(1, p.rowsDone / p.rowsTotal) : 0;
          var where = p.name ? " · " + TEXT.tab + " " + Math.min(p.tabsTotal, p.tabsDone + 1) + " " + TEXT.of + " " + p.tabsTotal + ": " + p.name : "";
          show(TEXT.reading, frac * 70, where);
        }
      });
      if (!wb.tabs.length) {
        box.hidden = true;
        say(TEXT.fail, true);
        return;
      }
      var token = form.querySelector("input[name=_csrf]").value;
      var payload = Object.assign(extraFields(), { filename: file.name, tabs: wb.tabs, skipped: wb.skipped || [] });
      var r = await send(form.getAttribute("data-grid-url"), token, JSON.stringify(payload), function (f) {
        if (f < 1) show(TEXT.sending, 70 + f * 20, Math.round(f * 100) + "%");
        else show(TEXT.checking, 92, "");
      });
      box.hidden = true;
      if (r.ok && r.data.url) {
        window.location.href = r.data.url;
        return;
      }
      say(r.data.message || (r.status === 401 || r.status === 403 ? TEXT.expired : r.status === 413 ? TEXT.big : TEXT.net), true);
    } catch (e) {
      box.hidden = true;
      say(e && e.code === "TOO_LARGE" ? TEXT.big : e && (e.code === "NOT_ZIP" || e.code === "NOT_XLSX" || e.code === "BAD_ENTRY") ? TEXT.fail : TEXT.net, true);
    } finally {
      if (button) button.disabled = false;
    }
  });
})();
