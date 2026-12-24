// web/static/app/pages.js — part of app.js (served joined, see web/appScript.js): search history, slow pages, photos, uploads, stage board, Back, reordering, file picker.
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
