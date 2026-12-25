// Google Analytics and Meta Pixel for the public website pages only, and only on the live domain.
(() => {
  if (!/^(www\.)?wehdathub\.com$/.test(location.hostname)) return;
  const load = (src) => { const s = document.createElement("script"); s.async = true; s.src = src; document.head.appendChild(s); };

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
})();
