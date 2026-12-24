// Loaded only on the staging site: the sample phone numbers may belong to real people, so no call or WhatsApp leaves it.
(function () {
  document.addEventListener("click", function (e) {
    var a = e.target && e.target.closest && e.target.closest('a[href^="tel:"], a[href*="wa.me/"], a[href^="whatsapp:"], [data-wa-base]');
    if (!a) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    alert(document.documentElement.lang === "en" ? "Calls and WhatsApp are off on staging." : "المكالمات والواتساب مقفولين في نسخة التجربة.");
  }, true);
})();
