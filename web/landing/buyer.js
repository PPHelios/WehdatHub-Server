"use strict";

const { icon } = require("../icons");

// Scripted examples of Client requests, the match notification and the lead's matching units.
module.exports = function buyerStory(en, heading, description, assets) {
  const t = (ar, english) => en ? english : ar;
  const name = t("مريم أحمد", "Mariam Ahmed");
  const brief = t("شقة للبيع في الشيخ زايد، ٣ غرف، لحد ٥ مليون جنيه", "3-bedroom apartment for sale in Sheikh Zayed, up to EGP 5 million");
  const summary = t("شقة · بيع · الشيخ زايد · ٣ غرف · لحد ٥ مليون", "Apartment · Sale · Sheikh Zayed · 3 beds · Up to EGP 5M");
  const requests = t("طلبات الليدز", "Client requests");
  const labels = [
    t("طلب مريم", "The request"), t("بعد الحفظ", "Saved"),
    t("بعد أسبوع", "A week later"), t("الوحدة المناسبة", "The match")
  ];
  const next = (i, label) => `<button type="button" class="btn btn-p bm-next" data-go="${i}">${label}</button>`;
  const screen = (title, body) => `<div class="bm-app"><div class="bm-bar"><span aria-hidden="true">${en ? "←" : "→"}</span><strong>${title}</strong>${icon("bell",19)}</div>${body}</div>`;
  const scenes = [
    [
      t("وأنت على التليفون", "During the call"),
      t("جملة واحدة بتلخّص طلب مريم. ضغطة على «حفظ» والطلب يفضل معاك.", "One sentence captures Mariam’s brief. Tap Save to see what happens next."),
      screen(requests, `
        <div class="bm-form">
          <div>${t("اوصف اللي الليد عايزه", "Describe what the client wants")}<div class="bm-field">${brief}</div></div>
          <div>${t("الليد (كود أو رقم، اختياري)", "Lead (code or phone, optional)")}<div class="bm-field"><bdi>L-0042</bdi></div></div>
          <div class="bm-toggle">${t("نبهني لما يظهر حاجة جديدة (طلب ليد)", "Alert me when something new matches (client request)")}<i aria-hidden="true"></i></div>
          ${next(1, t("حفظ", "Save"))}
        </div>`)
    ],
    [
      t("اتحفظ باسم مريم", "Saved for Mariam"),
      t("لسه مفيش وحدة مناسبة، بس الطلب مفتوح. مش محتاج تعيد نفس البحث كل يوم.", "Zero matches today. Her request stays open, so you can skip repeating the same search tomorrow."),
      screen(requests, `
        <div class="bm-chips"><b>${t("مفتوحة", "Pending")}</b><span>${t("اتنفذت", "Fulfilled")}</span></div>
        <div class="bm-card"><strong>🔔 ${summary}</strong><span class="bm-green">👤 ${name}</span>
        <span>${t("٠ مطابقة", "0 matches")}</span>
        <div class="bm-chips"><span>${t("اتنفذ", "Fulfilled")}</span><span>${t("امسح", "Delete")}</span></div></div>`) +
        next(2, t("شوف إيه اللي حصل بعد أسبوع", "See what happens a week later"))
    ],
    [
      t("شقة جديدة في زايد", "A new listing in Zayed"),
      t("زميلك ضاف شقة بـ٤ مليون و٨٠٠ ألف. وسط كل طلبات المكتب، وصلك تنبيه باسم مريم.", "A teammate adds an apartment for EGP 4.8 million. The alert tells you exactly who it fits."),
      screen(t("الإشعارات", "Notifications"), `
        <button type="button" class="bm-card bm-alert" data-go="3">
          <strong>🏠 ${t("وحدة جديدة تناسب مريم أحمد", "A new unit fits Mariam Ahmed")} <bdi>(L-0042)</bdi></strong>
          <span><bdi>A1061</bdi> · ${t("شقة للبيع في الشيخ زايد · ٣ غرف · ١٤٥ م²", "Sheikh Zayed · 3-bedroom apartment · 145 m²")}</span>
          <strong class="bm-green">${t("٤٬٨٠٠٬٠٠٠ جنيه", "EGP 4,800,000")}</strong>
        </button>`) + next(3, t("افتح طلب مريم", "Open Mariam’s request"))
    ],
    [
      t("أقل من الميزانية بـ٢٠٠ ألف جنيه", "EGP 200,000 under budget"),
      t("٣ غرف في زايد زي ما مريم طلبت. والمفضلة بتخلّي الشقة قدامك في مكالمتكم الجاية.", "Three bedrooms in the right area. A spot on the shortlist keeps this apartment handy for your next call."),
      screen(name, `<div class="bm-card"><strong>${summary}</strong>
        <span>${t("١ · مطابقة", "1 · Matches")} &nbsp; 🔔 ${t("التنبيهات شغالة", "Alerts on")}</span>
        <div class="bm-unit"><bdi>A1061</bdi> · ${t("شقة ٣ غرف · ١٤٥ م²", "3-bedroom apartment · 145 m²")}</div>
        <small>${t("٤٬٨٠٠٬٠٠٠ جنيه · الشيخ زايد · اتحدثت النهاردة", "EGP 4,800,000 · Sheikh Zayed · Updated today")}</small>
        <button type="button" class="bm-pick" aria-pressed="false" data-picked="${t("في المفضلة ✓", "Shortlisted ✓")}">${t("تفضيل", "Shortlist")}</button>
        </div>`)
    ]
  ];
  return `<article class="wrap bm">
    <div class="bm-intro">
      <a class="bm-brand" href="/?lang=${en ? "en" : "ar"}">${icon("search-check",22)} ${t("مطابقة طلبات العملاء بالوحدات", "Buyer matching")}</a>
      <h1>${heading}</h1><p>${description}</p>
      <nav class="bm-stages" aria-label="${t("مراحل المثال", "Example stages")}">
        ${labels.map((label,i)=>`<button type="button" data-go="${i}" ${i ? "" : 'aria-current="step"'}><b>${(i+1).toLocaleString(en ? "en" : "ar-EG")}</b>${label}</button>`).join("")}
      </nav>
    </div>
    <div class="bm-demo">
      <div class="bm-label">${t("مثال تفاعلي ببيانات للتجربة", "Interactive example · Sample data")}</div>
      ${scenes.map(([title,text,body],i)=>`<section data-buyer-scene="${i}" ${i ? "hidden" : ""}>
        <h2 tabindex="-1">${title}</h2><p>${text}</p>${body}</section>`).join("")}
      <div class="bm-end" hidden><p role="status">${t("دلوقتي عندك سبب تكلّمها تاني: «يا مريم، لقيتلك شقة ٣ غرف في زايد بـ٤ مليون و٨٠٠ ألف. تحبّي تشوفيها؟»", "Now you can call with an offer. “Mariam, I found a three-bedroom apartment in Zayed for EGP 4.8 million. Would you like to see it?”")}</p>
      <button type="button" data-go="0">${t("جرّب تاني", "Replay")}</button></div>
    </div>
    <div class="bm-benefit"><h2>${t("افتكر العميل المناسب مع كل وحدة جديدة", "A new listing can restart an old conversation")}</h2>
    <p>${t("لما وحدة تناسب طلب محفوظ والتنبيهات شغّالة، وحدات هب بيفكّرك باسم العميل وتفاصيل الشقة.", "With alerts on, a match brings the buyer’s name and the apartment details together. No digging through old messages.")}</p>
    <a class="btn btn-p" href="/?lang=${en ? "en" : "ar"}#book">${t("احجز عرض توضيحي", "Book a demo")}</a></div>
  </article><script defer src="${assets.url("landing/buyer.js")}"></script>`;
};
