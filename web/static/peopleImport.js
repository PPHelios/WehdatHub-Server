// web/static/peopleImport.js — Shared browser-side .xlsx grid reader for Leads Import and Cold Call Import.
// Parses .xlsx tab-by-tab via ZipRead + XlsxRead in the browser, splits large workbooks into safe parts via XlsxRead.splitParts,
// and posts JSON grids to data-grid-url; .csv falls back to standard form submit.
(function () {
  "use strict";
  var form = document.querySelector("form[data-people-grid]");
  if (!form || typeof ZipRead === "undefined" || typeof XlsxRead === "undefined" || typeof DecompressionStream === "undefined") return;
  var ar = document.documentElement.lang === "ar";
  var TEXT = ar
    ? { reading: "قراءة الملف", sending: "إرسال الصفوف", checking: "مراجعة الأرقام", part: "الجزء", tab: "تاب", of: "من", rows: "صف", fail: "مقدرناش نقرأ الملف. جرب تحفظه تاني كـ .xlsx.", net: "حصلت مشكلة في الاتصال. جرب تاني.", expired: "انتهت الجلسة أو صلاحية الصفحة. حدّث الصفحة وجرب تاني.", xls: "احفظ الملف كـ .xlsx أو .csv وارفعه تاني.", big: "الملف كبير: الحد 5,000 صف و 5 ميجا للملف CSV. قسّمه أو احفظه كـ .xlsx وهيتقسم لوحده.", retry: "أعد رفع الأجزاء اللي فشلت", openFirst: "افتح الجزء الأول" }
    : { reading: "Reading the file", sending: "Sending the rows", checking: "Checking phone numbers", part: "Part", tab: "Tab", of: "of", rows: "rows", fail: "Could not read the file. Try saving it again as .xlsx.", net: "A connection problem. Try again.", expired: "Your session expired. Reload the page and try again.", xls: "Save the file as .xlsx or .csv and try again.", big: "File too large: CSV limit is 5,000 rows and 5 MB. Split it or save as .xlsx to auto-split.", retry: "Retry failed parts", openFirst: "Open Part 1" };
  var NOTE = "الملف اتقسم لـ {n} أجزاء. راجع كل جزء واحفظه بالترتيب.\nThe file was split into {n} parts. Review and save each part in order.";

  var status = form.querySelector("[data-pg-status]");
  var button = form.querySelector("button[type=submit]");
  var nf = new Intl.NumberFormat(ar ? "ar-EG-u-nu-latn" : "en");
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

  var note = document.createElement("div");
  note.className = "ui-notice info xi-parts";
  note.setAttribute("role", "status");
  note.hidden = true;
  if (status) status.parentNode.insertBefore(note, status);

  function showParts(urls, n, onRetry) {
    note.textContent = "";
    NOTE.split("\n").forEach(function (line) {
      var p = document.createElement("p");
      p.dir = "auto";
      p.textContent = line.replace(/\{n\}/g, nf.format(n));
      note.appendChild(p);
    });
    var firstUrl = urls.find(Boolean);
    if (firstUrl) {
      var open = document.createElement("a");
      open.href = firstUrl;
      open.className = "ui-btn";
      open.textContent = TEXT.openFirst;
      note.appendChild(open);
    }
    urls.forEach(function (u, i) {
      if (!u) return;
      var a = document.createElement("a");
      a.href = u;
      a.className = "ui-btn quiet";
      a.textContent = TEXT.part + " " + (i + 1) + " " + TEXT.of + " " + n;
      note.appendChild(a);
    });
    if (onRetry) {
      var retry = document.createElement("button");
      retry.type = "button";
      retry.className = "ui-btn quiet";
      retry.setAttribute("data-pg-retry", "");
      retry.textContent = TEXT.retry;
      retry.onclick = onRetry;
      note.appendChild(retry);
    }
    note.hidden = false;
  }

  function trim(tab) {
    return {
      name: tab.name,
      rows: (tab.rows || []).map(function (r) {
        var v = r.v.slice();
        while (v.length && (v[v.length - 1] === null || v[v.length - 1] === undefined)) v.pop();
        return { n: r.n, v: v };
      })
    };
  }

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
      if (!el.name || el.name === "_csrf" || el.name === "_rid" || el.type === "file") continue;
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

  function send(url, token, body, onUpload, reqId) {
    return new Promise(function (resolve, reject) {
      var x = new XMLHttpRequest();
      x.open("POST", url);
      x.withCredentials = true;
      x.setRequestHeader("Content-Type", "application/json");
      x.setRequestHeader("X-CSRF-Token", token);
      if (reqId) x.setRequestHeader("X-Request-Id", reqId);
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

  var fileInput = form.querySelector("input[type=file]");
  if (fileInput) {
    fileInput.addEventListener("change", function () {
      note.hidden = true;
      if (status) status.hidden = true;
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
    var isXlsx = Boolean(file && /\.xlsx$/i.test(file.name));
    var noSplit = form.getAttribute("data-no-split") === "1";
    var canSplit = !noSplit && typeof XlsxRead.splitParts === "function";
    // CSV (or browsers without splitParts when splitting is enabled) enforce the single-file MB cap up front; .xlsx shrinks in the browser.
    var maxMb = Number(form.getAttribute("data-max-mb")) || 0;
    if (file && maxMb && (!isXlsx || (!canSplit && !noSplit)) && file.size > maxMb * 1024 * 1024) {
      ev.preventDefault();
      say(TEXT.big, true);
      return;
    }
    if (!isXlsx) return;
    ev.preventDefault();
    if (button) button.disabled = true;
    note.hidden = true;
    if (status) status.hidden = true;
    var urls = [];
    var parts = null;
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
      parts = canSplit ? XlsxRead.splitParts(wb.tabs) : [wb.tabs];
      if (noSplit && parts[0]) {
        var totalRows = parts[0].reduce(function (s, t) { return s + (t.rows ? t.rows.length : 0); }, 0);
        if (totalRows > (XlsxRead.PART_ROWS || 5000) + 100) {
          box.hidden = true;
          say(TEXT.big, true);
          return;
        }
      }
      var n = parts.length;
      var token = form.querySelector("input[name=_csrf]").value;
      var baseFields = extraFields();
      var partIds = parts.map(function () { return typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : ""; });
      urls = new Array(n).fill(null);

      async function uploadIndices(indices) {
        var failed = [];
        var firstErr = "";
        for (var idx = 0; idx < indices.length; idx++) {
          var k = indices[idx];
          var part = parts[k];
          var total = part.reduce(function (s, t) { return s + t.rows.length; }, 0);
          var lo = 70 + (30 * idx) / indices.length;
          var span = 30 / indices.length;
          var label = n > 1 ? TEXT.part + " " + (k + 1) + " " + TEXT.of + " " + n + " · " : "";
          var fields = Object.assign({}, baseFields);
          if (n > 1 && fields.title) fields.title = String(fields.title).slice(0, 100) + " (" + TEXT.part + " " + (k + 1) + "/" + n + ")";
          var payload = Object.assign(fields, {
            filename: n > 1 ? file.name + " (part " + (k + 1) + " of " + n + ")" : file.name,
            tabs: part.map(trim),
            skipped: k === 0 ? wb.skipped || [] : []
          });
          try {
            var r = await send(form.getAttribute("data-grid-url"), token, JSON.stringify(payload), function (f) {
              if (f < 1) show(label + TEXT.sending, lo + f * span * 0.7, Math.round(f * 100) + "%");
              else show(label + TEXT.checking, lo + span * 0.9, total ? nf.format(total) + " " + TEXT.rows : "");
            }, partIds[k]);
            if (r.ok && r.data.url) urls[k] = r.data.url;
            else {
              failed.push(k);
              if (!firstErr) firstErr = label + (r.data.message || (r.status === 401 || r.status === 403 ? TEXT.expired : r.status === 413 ? TEXT.big : TEXT.net));
            }
          } catch (err) {
            failed.push(k);
            if (!firstErr) firstErr = label + TEXT.net;
          }
        }
        box.hidden = true;
        if (!failed.length) {
          if (n === 1) {
            window.location.href = urls[0];
            return;
          }
          showParts(urls, n);
          return;
        }
        if (n > 1 || urls.some(Boolean)) showParts(urls, n, function () { note.hidden = true; if (status) status.hidden = true; uploadIndices(failed); });
        say(firstErr || TEXT.net, true);
      }

      await uploadIndices(parts.map(function (_, i) { return i; }));
    } catch (e) {
      box.hidden = true;
      if (urls.some(Boolean)) showParts(urls, parts ? parts.length : urls.length);
      say(e && e.code === "TOO_LARGE" ? TEXT.big : e && (e.code === "NOT_ZIP" || e.code === "NOT_XLSX" || e.code === "BAD_ENTRY") ? TEXT.fail : TEXT.net, true);
    } finally {
      if (button) button.disabled = false;
    }
  });
})();
