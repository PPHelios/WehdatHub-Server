"use strict";

const { icon } = require("../icons");
const { escapeHtml } = require("../html");

const screenName = (slug, i, lang) => `landing/screens/${slug}-${i + 1}-${lang}.webp`;

// One feature page: the broker's problem, then a few real app screens to step through (phone first).
function story(guide, en, { assets, signupOpen, category, nextHref, nextName }) {
  const lang = en ? "en" : "ar";
  const at = en ? 1 : 0;
  const t = (pair) => escapeHtml(pair[at]);
  const words = (ar, english) => (en ? english : ar);
  const many = guide.steps.length > 1;
  const stages = many ? `<nav class="bm-stages" aria-label="${words("خطوات المثال", "Example steps")}">${guide.steps.map((s, i) =>
    `<button type="button" data-go="${i}"${i ? "" : ' aria-current="step"'}><b>${words("١٢٣"[i], i + 1)}</b>${t(s.label)}</button>`).join("")}</nav>` : "";
  const scenes = guide.steps.map((s, i) => `<section data-scene="${i}"${i ? " hidden" : ""}>
    <h2 tabindex="-1">${t(s.title)}</h2><p>${t(s.text)}</p>
    <img class="bm-shot" src="${assets.url(screenName(guide.slug, i, lang))}" width="585" height="1050" alt="${t(s.title)}"${i ? ' loading="lazy"' : ""}>
    ${i < guide.steps.length - 1 ? `<button type="button" class="btn btn-p bm-next" data-go="${i + 1}">${words("التالي", "Next")}: ${t(guide.steps[i + 1].label)}</button>` : ""}
  </section>`).join("");
  const trial = signupOpen ? `<a class="btn btn-p" href="/app/signup?lang=${lang}">${words("جرّب ببلاش", "Start free trial")}</a>` : "";
  return `<article class="wrap bm">
    <div class="bm-intro">
      <p class="bm-brand">${icon("search-check", 20)} ${escapeHtml(category)}</p>
      <h1>${t(guide.heading)}</h1><p>${t(guide.description)}</p>
    </div>
    <div class="bm-demo">${stages}${scenes}
      <small class="bm-label">${words("شاشات من التطبيق ببيانات للتجربة", "Real app screens with sample data")}</small>
    </div>
    <div class="bm-benefit"><h2>${t(guide.benefit[0])}</h2><p>${t(guide.benefit[1])}</p>
      <div class="bm-cta">${trial}<a class="btn ${trial ? "btn-o" : "btn-p"}" href="/?lang=${lang}#book">${words("احجز عرض توضيحي", "Book a demo")}</a></div>
      <a class="bm-after" href="${nextHref}">${words("بعد كده", "Next")}: ${escapeHtml(nextName)}</a>
    </div>
  </article><script defer src="${assets.url("landing/story.js")}"></script>`;
}

module.exports = { story, screenName };
