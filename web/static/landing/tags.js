// Google Analytics and Meta Pixel for the public website pages only, and only on the live domain.
// Events: page views, and a click on a store button ([data-store]) with the platform only.
(() => {
  if (!/^(www\.)?wehdathub\.com$/.test(location.hostname)) return;
  const load = (src) => { const s = document.createElement("script"); s.async = true; s.src = src; document.head.appendChild(s); };

  // The invite code (?ref=) leaves the address bar before either service reads it.
  const url = new URL(location.href);
  if (url.searchParams.has("ref")) {
    url.searchParams.delete("ref");
    history.replaceState(history.state, "", url.pathname + url.search + url.hash);
  }

  window.dataLayer = window.dataLayer || [];
  function gtag() { window.dataLayer.push(arguments); }
  gtag("js", new Date());
  gtag("config", "G-X03RHNMQWB");
  load("https://www.googletagmanager.com/gtag/js?id=G-X03RHNMQWB");

  const fbq = window.fbq = function () { if (fbq.callMethod) fbq.callMethod.apply(fbq, arguments); else fbq.queue.push(arguments); };
  Object.assign(fbq, { push: fbq, loaded: true, version: "2.0", queue: [] });
  window._fbq = fbq;
  // Page views only: no automatic reading of buttons or form fields.
  fbq("set", "autoConfig", false, "1705329791035759");
  fbq("init", "1705329791035759");
  fbq("track", "PageView");
  load("https://connect.facebook.net/en_US/fbevents.js");

  document.addEventListener("click", (event) => {
    const button = event.target.closest("[data-store]");
    if (!button) return;
    const params = { platform: button.dataset.store };
    gtag("event", "install_click", params);
    fbq("trackCustom", "InstallClick", params);
    try {
      if (typeof navigator !== "undefined" && navigator.sendBeacon) {
        navigator.sendBeacon("/app/signup/click", new Blob([JSON.stringify(params)], { type: "application/json" }));
      }
    } catch (_e) { /* never block store navigation */ }
  });
})();
