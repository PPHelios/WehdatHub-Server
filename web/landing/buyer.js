"use strict";

const { icon } = require("../icons");

// Scripted examples of Client requests, the match notification and the lead's matching units.
module.exports = function buyerStory(en, heading, description, assets, signupOpen) {
  const t = (ar, english) => en ? english : ar;
  const name = t("مريم أحمد", "Mariam Ahmed");
  const summary = t("شقة · بيع · الشيخ زايد · ٣ غرف · لحد ٥ مليون", "Apartment · Sale · Sheikh Zayed · 3 beds · Up to EGP 5M");
  const requests = t("طلبات الليدز", "Client requests");
  const lang = en ? "en" : "ar";
  const ref = '<bdi class="bm-ref">L-0042</bdi>';
  const labels = [t("الطلب", "Request"), t("الحفظ", "Saved"), t("التنبيه", "Alert"), t("المعاينة", "Viewing")];
  const next = (i, label) => `<button type="button" class="btn btn-p bm-next" data-go="${i}">${label}</button>`;
  // Titles, labels and buttons follow the app's Client requests page, lead page and match notification.
  const screen = (title, body) => `<div class="bm-app"><div class="bm-bar"><strong>${title}</strong>${icon("bell",19)}</div>${body}</div>`;
  const scenes = [
    [
      t("العميل على التليفون", "The client is on the phone"),
      screen(requests, `
        <div class="bm-form">
          <strong>${t("طلب جديد", "New request")}</strong>
          <div>${t("العميل عايز إيه؟", "What does the client want?")}<div class="bm-field">${t("شقة ٣ غرف في الشيخ زايد لحد ٥ مليون", "3-bedroom apartment in Sheikh Zayed up to 5 million")}</div></div>
          <div>${t("الليد (اختياري): الكود أو الموبايل", "Client (optional): reference or phone")}<div class="bm-field">${ref}</div></div>
          ${next(1, t("حفظ الطلب", "Save the request"))}
        </div>`)
    ],
    [
      t("مفيش وحدة دلوقتي، والطلب محفوظ", "No unit yet, and the request is saved"),
      screen(requests, `
        <div class="bm-tabs"><b>${t("الحالية (١)", "Pending (1)")}</b><span>${t("اتنفذت (٠)", "Fulfilled (0)")}</span></div>
        <div class="bm-card"><strong>${summary} ${icon("bell",15)}</strong><span class="bm-green">${ref} · ${name}</span>
        <span>${t("٠ وحدة مناسبة", "0 fit now")}</span></div>`) +
        next(2, t("بعد أسبوع…", "A week later…"))
    ],
    [
      t("زميلك ضاف شقة، وجالك تنبيه", "A teammate adds a unit and you get an alert"),
      screen(t("الإشعارات", "Notifications"), `
        <button type="button" class="bm-card bm-alert" data-go="3">
          <strong>🏠 ${t("وحدة جديدة تناسب مريم أحمد", "A new unit fits Mariam Ahmed")} (${ref})</strong>
          <span><bdi>A1061</bdi> · ${t("شقة ٣ غرف في الشيخ زايد · ١٤٥ م²", "3-bedroom apartment in Sheikh Zayed · 145 m²")}</span>
          <strong class="bm-green">${t("٤٬٨٠٠٬٠٠٠ جنيه", "EGP 4,800,000")}</strong>
        </button>`) + next(3, t("افتح ملف مريم", "Open Mariam’s file"))
    ],
    [
      t("الشقة قدامك، كلّمها", "The apartment is ready. Call her"),
      screen(name, `<div class="bm-card"><strong>${t("طلبات الليد", "Requests")}</strong>
        <span>${summary}</span><span class="bm-green">${t("١ وحدة مناسبة · التنبيهات شغالة", "1 fit now · Alerts on")}</span>
        <div class="bm-unit"><bdi>A1061</bdi> · ${t("٤٬٨٠٠٬٠٠٠ جنيه", "EGP 4,800,000")}</div></div>`) +
        `<div class="bm-end"><p>${t("«لقيتلك شقة ٣ غرف في زايد. تحبّي تشوفيها السبت؟»", "“I found you a three-bedroom in Zayed. Would Saturday work to see it?”")}</p>
        <a class="btn btn-o" href="/features/viewing-calendar${en ? "?lang=en" : ""}">${t("الخطوة الجاية: حدّد المعاينة", "Next: book the viewing")}</a>
        <button type="button" data-go="0">${t("جرّب تاني", "Replay")}</button></div>`
    ]
  ];
  const trial = signupOpen ? `<a class="btn btn-p" href="/app/signup?lang=${lang}">${t("جرّب ببلاش", "Start free trial")}</a>` : "";
  return `<article class="wrap bm">
    <div class="bm-intro">
      <p class="bm-brand">${icon("search-check",20)} ${t("مطابقة طلبات العملاء", "Buyer matching")}</p>
      <h1>${heading}</h1><p>${description}</p>
    </div>
    <div class="bm-demo">
      <nav class="bm-stages" aria-label="${t("مراحل المثال", "Example stages")}">
        ${labels.map((label,i)=>`<button type="button" data-go="${i}" ${i ? "" : 'aria-current="step"'}>${label}</button>`).join("")}
      </nav>
      ${scenes.map(([title,body],i)=>`<section data-buyer-scene="${i}" ${i ? "hidden" : ""}>
        <h2 tabindex="-1">${title}</h2>${body}</section>`).join("")}
      <small class="bm-label">${t("مثال ببيانات للتجربة", "Example with sample data")}</small>
    </div>
    <div class="bm-benefit"><h2>${t("كل وحدة جديدة ممكن ترجّعلك عميل", "A new listing can bring a client back")}</h2>
    <p>${t("اسم العميل وتفاصيل الوحدة بيوصلوك في تنبيه واحد. التنبيهات متاحة لحد ٣٠ طلب لكل بروكر.", "One alert gives you the client and the unit. Alerts cover up to 30 requests per broker.")}</p>
    <div class="bm-cta">${trial}<a class="btn ${trial ? "btn-o" : "btn-p"}" href="/?lang=${lang}#book">${t("احجز عرض توضيحي", "Book a demo")}</a></div></div>
  </article><script defer src="${assets.url("landing/buyer.js")}"></script>`;
};
