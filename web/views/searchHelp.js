// web/views/searchHelp.js — The guide's "Questions" tab: every question search takes, from domain/searchQuestions.js.
"use strict";

const { html } = require("../html");
const { GROUPS } = require("../../domain/searchQuestions");

const T = (lang, pair) => pair[lang === "en" ? 1 : 0];
const ROLE = { o: ["صاحب الشركة والمدير", "Owner and manager"], t: ["قائد الفريق", "Team lead"], b: ["البروكر", "Broker"], d: ["مدخل البيانات", "Data entry"] };
const EXAMPLE = { name: ["منى", "Mona"], client: ["أحمد", "Ahmed"], area: ["التجمع", "New Cairo"], code: ["A-100", "A-100"] };

// The page is open to everyone, so names and places are made-up examples, never account data.
const fill = (lang, text) => text.replace(/\{(\w+)\}/g, (_, key) => T(lang, EXAMPLE[key]));
const who = (lang, roles) => roles === "otbd" ? T(lang, ["الكل", "Everyone"])
  : [...roles].map((r) => T(lang, ROLE[r])).join(lang === "en" ? ", " : "، ");

function searchHelpContent(lang) {
  const say = (ar, en) => html`<span dir="auto">${fill(lang, lang === "en" ? en : ar)}</span>`;
  return html`
<section class="card">
  <p>${T(lang, ["اكتب أو سجّل السؤال في البحث بالعربي أو بالإنجليزي. الأسماء والمناطق هنا أمثلة، اكتب أسماء الناس والأماكن عندك. أي حاجة بتغير بيانات بتتأكد منها الأول.", "Type or say any of these in search, in Arabic or English. Names and areas here are examples: use your own. Anything that changes data asks you to confirm first."])}</p>
</section>
${GROUPS.map((group) => html`<section class="card" id="q-${group.id}">
  <h2>${T(lang, [group.ar, group.en])}</h2>
  <table class="qhelp">
    <thead><tr><th scope="col">${T(lang, ["اكتب", "Type"])}</th><th scope="col">${T(lang, ["هيطلع لك", "What you get"])}</th><th scope="col">${T(lang, ["مين يقدر", "Who"])}</th></tr></thead>
    <tbody>${group.items.map((item) => html`<tr>
      <td><strong>${say(item.ar, item.en)}</strong>${(item.also || []).filter(([ar, en]) => (lang === "en" ? en : ar)).map(([ar, en]) => html`<br><span class="muted">${say(ar, en)}</span>`)}</td>
      <td>${T(lang, item.get)}</td>
      <td class="muted">${who(lang, item.who)}</td>
    </tr>`)}</tbody>
  </table>
</section>`)}`;
}

module.exports = { searchHelpContent };
