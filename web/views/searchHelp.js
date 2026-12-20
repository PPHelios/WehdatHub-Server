// web/views/searchHelp.js — The guide's "Questions" tab: every question search takes, from domain/searchQuestions.js.
"use strict";

const { html, raw } = require("../html");
const { GROUPS } = require("../../domain/searchQuestions");

const T = (lang, pair) => pair[lang === "en" ? 1 : 0];
const ROLE = { o: ["صاحب الشركة والمدير", "Owner and manager"], t: ["تيم ليد", "Team lead"], b: ["البروكر", "Broker"], d: ["مدخل البيانات", "Data entry"] };
const EXAMPLE = { name: ["منى", "Mona"], client: ["أحمد", "Ahmed"], area: ["التجمع", "New Cairo"], code: ["A-100", "A-100"] };

// The page is open to everyone, so names and places are made-up examples, never account data.
const fill = (lang, text) => text.replace(/\{(\w+)\}/g, (_, key) => T(lang, EXAMPLE[key]));
const who = (lang, roles) => roles === "otbd" ? T(lang, ["الكل", "Everyone"])
  : [...roles].map((r) => T(lang, ROLE[r])).join(lang === "en" ? ", " : "، ");

function searchHelpContent(lang) {
  const say = (ar, en) => html`<span dir="auto">${fill(lang, lang === "en" ? en : ar)}</span>`;
  return html`
<section class="card qhelp-intro">
  <p>${T(lang, [
    "اكتب أو قول اللي عايزه في خانة البحث زي ما بتتكلم مع زميلك — بالعربي أو الإنجليزي. بدّل الأسماء والأماكن اللي في الأمثلة ببياناتك إنت. لو السؤال هيغيّر أي بيانات، التطبيق بيسألك تأكد الأول قبل ما يحفظ (الأوامر اللي بتعدّل بيانات متاحة حالياً في تطبيق الموبايل).",
    "Type or say what you need in the search bar just like you'd tell a colleague — in Arabic or English. Swap the example names and areas for your own. Actions that change data ask you to confirm before saving (currently available in the mobile app)."
  ])}</p>
</section>
<div class="qhelp-groups">
${GROUPS.map((group, i) => html`<details class="card qhelp-card" id="q-${group.id}"${i === 0 ? raw(" open") : ""}>
  <summary><h2>${T(lang, [group.ar, group.en])}${group.command ? html` <span class="muted small">(${T(lang, ["تطبيق الموبايل · بتأكيد قبل الحفظ", "Mobile app · confirms before saving"])})</span>` : ""}</h2></summary>
  <div class="qhelp-scroll">
  <table class="qhelp">
    <thead><tr><th scope="col">${T(lang, ["اكتب", "Type"])}</th><th scope="col">${T(lang, ["هيطلع لك", "What you get"])}</th><th scope="col">${T(lang, ["مين يقدر", "Who"])}</th></tr></thead>
    <tbody>${group.items.map((item) => html`<tr>
      <td><strong>${say(item.ar, item.en)}</strong>${(item.also || []).filter(([ar, en]) => (lang === "en" ? en : ar)).map(([ar, en]) => html`<br><span class="muted">${say(ar, en)}</span>`)}</td>
      <td>${T(lang, item.get)}</td>
      <td class="muted">${who(lang, item.who)}</td>
    </tr>`)}</tbody>
  </table>
  </div>
</details>`)}
</div>`;
}

module.exports = { searchHelpContent };
