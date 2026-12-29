// web/static/app/share.js — part of app.js (served joined, see web/appScript.js): sending unit photos and preparing ads.
  // Unit photos to a client (/app/units/<code>/share-media): files through the share sheet, one tap to WhatsApp.
  document.addEventListener("click", function (e) {
    var btn = e.target.closest ? e.target.closest("[data-share-media]") : null;
    if (!btn) return;
    var box = document.getElementById("share-media");
    var status = box && box.querySelector("[data-share-status]");
    var say = function (t) { if (status) status.textContent = t; };
    var imgs = box ? box.querySelectorAll("[data-share-photo]") : [];
    btn.disabled = true;
    var noLogo = false;
    var logoNote = function () { return noLogo ? (document.documentElement.lang === "en" ? " The agency logo could not be added to the photos." : " ما قدرناش نضيف لوجو الشركة على الصور.") : ""; };
    Promise.all(Array.prototype.map.call(imgs, function (img, i) {
      return fetch(img.getAttribute("src"), { credentials: "same-origin" })
        .then(function (r) { if (r.headers.get("X-Logo") === "missing") noLogo = true; return r.ok ? r.blob() : null; })
        .then(function (b) { return b ? new File([b], "photo-" + (i + 1) + ".jpg", { type: b.type || "image/jpeg" }) : null; });
    })).then(function (files) {
      files = files.filter(Boolean);
      var ta = box.querySelector("textarea[data-share-copy]");
      if (noLogo) say(logoNote().trim());
      var data = { files: files, text: (ta ? ta.value : box.getAttribute("data-share-text")) || "" };
      // Some apps (WhatsApp on Android) drop the text sent with photos, so the description is copied first: paste it after the photos.
      try { if (navigator.clipboard && data.text) navigator.clipboard.writeText(data.text).then(function () { say((document.documentElement.lang === "en" ? "Description copied: paste it under the photos if it is missing." : "الوصف اتنسخ: الصقه تحت الصور لو مش ظاهر.") + logoNote()); }, function () {}); } catch (e) { /* the text is also on the page */ }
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
      var form = e.target.closest && e.target.closest("[data-post-options]");
      if (form) form.submit();
      // Ads page, Logo tab: the sample photo follows the choices before saving.
      var logoForm = e.target.closest && e.target.closest("[data-post-logo-form]");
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
    function box() { return document.getElementById("post-box"); }
    function adFields(b, extra) {
      var ta = b.querySelector("[data-post-text]");
      return Object.assign({ platform: b.getAttribute("data-post-platform"), lang: b.getAttribute("data-post-lang"), logo: b.getAttribute("data-post-logo") === "1", price: b.getAttribute("data-post-price"), edited: ta ? ta.value !== ta.defaultValue : false }, extra || {});
    }
    // Edited ad text survives a change of options (the page reloads) and a visit to the logo settings: kept for this tab.
    function textFields(b) { return b.querySelectorAll("textarea[name=text], [data-post-title]"); }
    function textKey(b, el) { return "aq_ad_text:" + b.getAttribute("data-post-user") + ":" + b.getAttribute("data-post-name") + ":" + (el.id || "post"); }
    document.addEventListener("input", function (e) {
      var b = box();
      if (!b || !e.target.matches || !e.target.matches("textarea[name=text], [data-post-title]") || !b.contains(e.target)) return;
      try {
        if (e.target.value === e.target.defaultValue) sessionStorage.removeItem(textKey(b, e.target));
        else sessionStorage.setItem(textKey(b, e.target), e.target.value);
      } catch (err) {}
    });
    document.addEventListener("DOMContentLoaded", function () {
      var b = box();
      if (!b) return;
      var restored = [];
      Array.prototype.forEach.call(textFields(b), function (el) {
        var kept = null;
        try { kept = sessionStorage.getItem(textKey(b, el)); } catch (err) {}
        if (kept === null || kept === el.defaultValue) return;
        el.value = kept;
        restored.push(el);
      });
      if (!restored.length) return;
      var note = document.createElement("p");
      note.className = "row muted";
      note.setAttribute("data-post-kept", "");
      note.textContent = en ? "Your edited text is kept. " : "النص اللي عدّلته محفوظ. ";
      var reset = document.createElement("button");
      reset.type = "button";
      reset.className = "link";
      reset.textContent = en ? "Use the new text" : "استخدم النص الجديد";
      // htmx re-checks the warnings on keyup.
      function recheck(el) { el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true })); }
      reset.addEventListener("click", function () {
        restored.forEach(function (el) {
          el.value = el.defaultValue;
          try { sessionStorage.removeItem(textKey(b, el)); } catch (err) {}
          recheck(el);
        });
        note.remove();
      });
      note.appendChild(reset);
      b.insertBefore(note, b.firstChild);
      setTimeout(function () { restored.forEach(recheck); }, 0);
    });
    function say(b, t) { var s = b.querySelector("[data-post-status]"); if (s) s.textContent = t; }
    function picked(b) {
      return Array.prototype.filter.call(b.querySelectorAll("[data-post-photo]"), function (c) { return c.checked; })
        .map(function (c) { return c.parentNode.querySelector("img").getAttribute("data-src"); });
    }
    function fetchFiles(b, urls) {
      var files = [];
      var name = b.getAttribute("data-post-name") || "unit";
      files.noLogo = false;
      return urls.reduce(function (p, url, i) {
        return p.then(function () {
          return fetch(url, { credentials: "same-origin" }).then(function (r) { if (r.headers.get("X-Logo") === "missing") files.noLogo = true; return r.ok ? r.blob() : null; }).then(function (blob) {
            if (blob) files.push(new File([blob], name + "-" + (i + 1) + ".jpg", { type: blob.type || "image/jpeg" }));
          });
        });
      }, Promise.resolve()).then(function () { return files; });
    }
    function copyText(b) {
      var ta = b.querySelector("[data-post-text]");
      var text = ta ? ta.value : "";
      if (!navigator.clipboard || !text) return Promise.resolve(false);
      return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return false; });
    }
    document.addEventListener("click", function (e) {
      var b = box();
      if (!b || !e.target.closest) return;
      // Make any photo the cover (moves it first and ticks it).
      var coverBtn = e.target.closest("[data-post-make-cover]");
      if (coverBtn) {
        e.preventDefault();
        var item = coverBtn.closest("label");
        var list = b.querySelector("[data-post-photos]");
        var cb = item && item.querySelector("[data-post-photo]");
        if (item && list) {
          list.insertBefore(item, list.firstChild);
          if (cb) cb.checked = true;
          say(b, en ? "Cover photo updated." : "تم تحديث صورة الغلاف.");
        }
        return;
      }
      // Portals: copy title and description together in one tap.
      var both = e.target.closest("[data-post-copy-both]");
      if (both) {
        var langKey = both.getAttribute("data-post-copy-both");
        var titleEl = document.getElementById("post-title-" + langKey);
        var textEl = document.getElementById("post-text-" + langKey);
        var combined = [titleEl ? titleEl.value.trim() : "", textEl ? textEl.value.trim() : ""].filter(Boolean).join("\n\n");
        var doneBoth = navigator.clipboard && combined ? navigator.clipboard.writeText(combined).then(function () { return true; }, function () { return false; }) : Promise.resolve(false);
        doneBoth.then(function (ok) {
          say(b, ok ? (en ? "Title and description copied." : "اتنسخ العنوان والوصف.") : (en ? "Copy did not work: select the text and copy it." : "النسخ ماشتغلش: علّم النص وانسخه."));
          usage("ad_copy", adFields(b, { ok: ok, part: "both" }));
        });
        return;
      }
      // Portals: the title and each language's description are copied one by one (they go in separate fields).
      var one = e.target.closest("[data-post-copy-el]");
      if (one) {
        var el = document.getElementById(one.getAttribute("data-post-copy-el"));
        var value = el ? el.value : "";
        var done = navigator.clipboard && value ? navigator.clipboard.writeText(value).then(function () { return true; }, function () { return false; }) : Promise.resolve(false);
        done.then(function (ok) {
          say(b, ok ? (en ? "Copied. Paste it in the matching field." : "اتنسخ. الصقه في الخانة بتاعته.") : (en ? "Copy did not work: select the text and copy it." : "النسخ ماشتغلش: علّم النص وانسخه."));
          usage("ad_copy", adFields(b, { ok: ok, part: /title/.test(one.getAttribute("data-post-copy-el")) ? "title" : "text" }));
        });
        return;
      }
      if (e.target.closest("[data-post-copy]")) {
        copyText(b).then(function (ok) {
          say(b, ok ? (en ? "Text copied. Paste it in your post." : "النص اتنسخ. الصقه في البوست.") : (en ? "Copy did not work: select the text and copy it." : "النسخ ماشتغلش: علّم النص وانسخه."));
          usage("ad_copy", adFields(b, { ok: ok }));
        });
        return;
      }
      var shareBtn = e.target.closest("[data-post-share]");
      var downBtn = e.target.closest("[data-post-download]");
      if (!shareBtn && !downBtn) return;
      var urls = picked(b);
      if (!urls.length) return say(b, en ? "Pick at least one photo." : "اختار صورة واحدة على الأقل.");
      var btn = shareBtn || downBtn;
      btn.disabled = true;
      say(b, en ? "Preparing the photos…" : "بنجهز الصور…");
      fetchFiles(b, urls).then(function (files) {
        if (!files.length) { say(b, en ? "The photos could not be loaded." : "الصور ماتحملتش."); return false; }
        var solo = b.getAttribute("data-post-solo") === "1";
        var note = files.noLogo ? (en ? (solo ? " The logo could not be added to the photos." : " The agency logo could not be added to the photos.") : (solo ? " ما قدرناش نضيف اللوجو على الصور." : " ما قدرناش نضيف لوجو الشركة على الصور.")) : "";
        if (downBtn) {
          files.forEach(function (f) {
            var a = document.createElement("a");
            a.href = URL.createObjectURL(f);
            a.download = f.name;
            document.body.appendChild(a);
            a.click();
            setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
          });
          say(b, (en ? "Photos downloaded." : "الصور اتنزلت.") + note);
          usage("ad_download", adFields(b, { photos: files.length }));
          return true;
        }
        // Some apps drop the text sent with photos: it is copied first, so it can be pasted under them.
        return copyText(b).then(function () {
          if (!navigator.canShare || !navigator.canShare({ files: files })) {
            say(b, (en ? "This browser can't share photos: use Download, then post. The text is copied." : "المتصفح ده مابيشاركش صور: نزّلها وانشر. النص اتنسخ.") + note);
            usage("ad_share", adFields(b, { photos: files.length, ok: false, result: "unsupported" }));
            return false;
          }
          var ta = b.querySelector("[data-post-text]");
          if (note) say(b, note.trim());
          return navigator.share({ files: files, text: ta ? ta.value : "" }).catch(function (err) {
            if (err && err.name === "AbortError") return "cancelled";
            return navigator.share({ files: files });
          }).then(function (r) {
            say(b, r === "cancelled" ? note.trim() : (en ? "Shared. The text is also copied." : "اتشارك. والنص منسوخ كمان.") + note);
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
