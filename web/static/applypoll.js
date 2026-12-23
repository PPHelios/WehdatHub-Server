// web/static/applypoll.js — The review page of an Excel import while it is being saved in the background: asks the server
// how far it is every 2 seconds, moves the bar, and reloads the page when the saving is over (or taken up again).
(function () {
  "use strict";
  var box = document.querySelector("[data-apply-poll]");
  if (!box) return;
  var url = box.getAttribute("data-apply-poll");
  var bar = box.querySelector("progress");
  var count = box.querySelector("[data-apply-count]");
  var ar = document.documentElement.lang === "ar";
  var nf = new Intl.NumberFormat(ar ? "ar-EG-u-nu-latn" : "en");
  var TEXT = ar
    ? { auth: "الجلسة انتهت. سجّل دخولك تاني وشوف حالة الاستيراد.", gone: "الاستيراد ده مش موجود أو انتهت صلاحيته.", lost: "الاتصال اتقطع. الحفظ ممكن يكون لسه شغال — حدّث الصفحة.", retry: "حدّث الحالة" }
    : { auth: "Your session expired. Sign in again to check the import status.", gone: "This import was not found or has expired.", lost: "Connection lost. Saving may still be running — refresh to check.", retry: "Check status" };
  var MAX_MISSES = 6;
  var misses = 0;
  var notice = null;
  function showError(msg, canRetry) {
    if (!notice) {
      notice = document.createElement("p");
      notice.className = "card notice bad";
      notice.setAttribute("role", "alert");
      box.appendChild(notice);
    }
    notice.textContent = msg + " ";
    if (canRetry) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "secondary small";
      btn.textContent = TEXT.retry;
      btn.onclick = function () {
        misses = 0;
        notice.remove();
        notice = null;
        tick();
      };
      notice.appendChild(btn);
    }
  }
  function tick() {
    fetch(url, { credentials: "same-origin", headers: { Accept: "application/json" } })
      .then(function (r) {
        if (r.status === 401 || r.status === 403) return Promise.reject({ fatal: true, msg: TEXT.auth });
        if (r.status === 404) return Promise.reject({ fatal: true, msg: TEXT.gone });
        return r.ok ? r.json() : Promise.reject({ fatal: false });
      })
      .then(function (s) {
        misses = 0;
        if (notice) { notice.remove(); notice = null; }
        if (s.status !== "applying") { window.location.reload(); return; }
        if (bar && s.total) { bar.max = s.total; bar.value = s.done; }
        if (count && s.total) count.textContent = nf.format(s.done) + " / " + nf.format(s.total);
        setTimeout(tick, 2000);
      })
      .catch(function (err) {
        if (err && err.fatal) { showError(err.msg, false); return; }
        misses++;
        if (misses >= MAX_MISSES) { showError(TEXT.lost, true); return; }
        setTimeout(tick, Math.min(10000, 2000 * (misses + 1)));
      });
  }
  setTimeout(tick, 1500);
})();
