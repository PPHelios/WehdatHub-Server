// web/views/searchHelp.js — The guide's "Questions" tab: every question search takes, from domain/searchQuestions.js.
"use strict";

const { html, raw } = require("../html");
const Authz = require("../../lib/authz");
const { GROUPS } = require("../../domain/searchQuestions");

const T = (lang, pair) => pair[lang === "en" ? 1 : 0];
const ROLE = { o: ["صاحب الشركة والمدير", "Owner and manager"], t: ["تيم ليد", "Team lead"], b: ["البروكر", "Broker"], d: ["مدخل البيانات", "Data entry"] };
const EXAMPLE = { name: ["منى", "Mona"], client: ["أحمد", "Ahmed"], area: ["التجمع", "New Cairo"], code: ["A-100", "A-100"] };
const roleOf = (broker) => (!broker ? null : Authz.isDataEntry(broker) ? "d" : Authz.isTeamLead(broker) ? "t" : Authz.isManager(broker) ? "o" : "b");

// The page is open to everyone, so names and places are made-up examples, never account data.
const fill = (lang, text) => text.replace(/\{(\w+)\}/g, (_, key) => T(lang, EXAMPLE[key]));
const who = (lang, roles) => roles === "otbd" ? T(lang, ["الكل", "Everyone"])
  : [...roles].map((r) => T(lang, ROLE[r])).join(lang === "en" ? ", " : "، ");

function searchHelpContent(lang, broker = null) {
  const myRole = roleOf(broker);
  const en = lang === "en";
  const say = (ar, enText) => html`<span dir="auto">${fill(lang, en ? enText : ar)}</span>`;
  const total = GROUPS.reduce((sum, g) => sum + g.items.length, 0);
  const visibleCount = (group) => (myRole ? group.items.filter((it) => it.who.includes(myRole)).length : group.items.length);
  return html`
<div class="qhelp-root" data-qhelp-root${myRole ? html` data-qhelp-my-role="${myRole}"` : ""}>
<section class="card qhelp-intro">
  <p>${T(lang, [
    "اكتب أو قول اللي عايزه في خانة البحث زي ما بتتكلم مع زميلك — بالعربي أو الإنجليزي. بدّل الأسماء والأماكن اللي في الأمثلة ببياناتك إنت. لو السؤال هيغيّر أي بيانات، التطبيق بيسألك تأكد الأول قبل ما يحفظ (الأوامر اللي بتعدّل بيانات متاحة حالياً في تطبيق الموبايل).",
    "Type or say what you need in the search bar just like you'd tell a colleague — in Arabic or English. Swap the example names and areas for your own. Actions that change data ask you to confirm before saving (currently available in the mobile app)."
  ])}</p>
</section>
<div class="card qhelp-toolbar stack">
  <div class="row wrap qhelp-controls">
    <input type="search" class="qhelp-search" data-qhelp-search aria-label="${T(lang, ["دور على سؤال أو كلمة", "Search questions"])}" placeholder="${T(lang, ["🔍 دور على سؤال أو كلمة...", "🔍 Search a question or keyword..."])}">
    ${myRole ? html`<button type="button" class="secondary small" data-qhelp-role aria-pressed="true" data-l-mine="${T(lang, ["أسئلتي بس", "My questions"])}" data-l-all="${T(lang, ["كل الأدوار", "All roles"])}">${T(lang, ["أسئلتي بس", "My questions"])}</button>` : ""}
  </div>
  <div class="row wrap qhelp-chips" role="tablist" aria-label="${T(lang, ["الأقسام", "Categories"])}">
    <button type="button" class="qhelp-chip on" data-qhelp-cat="" aria-pressed="true">${T(lang, ["الكل", "All"])} <span class="muted" data-qhelp-total>${myRole ? GROUPS.reduce((s, g) => s + visibleCount(g), 0) : total}</span></button>
    ${GROUPS.map((g) => html`<button type="button" class="qhelp-chip" data-qhelp-cat="${g.id}" aria-pressed="false">${T(lang, [g.ar, g.en])} <span class="muted" data-qhelp-cat-count="${g.id}">${visibleCount(g)}</span></button>`)}
  </div>
</div>
<p class="card muted qhelp-empty" data-qhelp-empty hidden>${T(lang, ["مفيش أسئلة مطابقة لبحثك. جرب كلمة تانية.", "No questions match your search. Try another word."])}</p>
<div class="qhelp-groups">
${GROUPS.map((group, i) => html`<details class="card qhelp-card" id="q-${group.id}" data-qhelp-group="${group.id}"${i === 0 ? raw(" open") : ""}>
  <summary><h2>${T(lang, [group.ar, group.en])}${group.command ? html` <span class="muted small">(${T(lang, ["تطبيق الموبايل · بتأكيد قبل الحفظ", "Mobile app · confirms before saving"])})</span>` : ""}</h2></summary>
  <ul class="qhelp-list">
  ${group.items.map((item) => {
    const primary = fill(lang, en ? item.en : item.ar);
    const alts = (item.also || []).map(([ar, enAlt]) => (en ? enAlt : ar)).filter(Boolean).map((alt) => fill(lang, alt));
    const searchHay = [primary, ...alts, T(lang, item.get)].join(" ").toLowerCase();
    const hiddenByRole = myRole && !item.who.includes(myRole);
    return html`<li class="qhelp-item" data-qhelp-item data-who="${item.who}" data-search="${searchHay}" data-copy-scope${hiddenByRole ? raw(" hidden") : ""}>
      <div class="qhelp-item-head">
        <strong dir="auto" data-copy-src>${primary}</strong>
        <span class="muted small">${who(lang, item.who)}</span>
      </div>
      <p class="qhelp-item-get">${T(lang, item.get)}</p>
      <div class="row wrap qhelp-actions">
        ${group.command
          ? html`<span class="muted small">✏️ ${T(lang, ["متاح في تطبيق الموبايل بتأكيد قبل الحفظ", "Mobile app · confirms before saving"])}</span>`
          : html`<a class="btn small secondary" href="/app/ask?q=${encodeURIComponent(primary)}&mode=auto" data-qhelp-try>${T(lang, ["جرّب السؤال", "Try it"])}</a>`}
        <button type="button" class="secondary small" data-copy="self" data-copy-fail="${T(lang, ["مقدرتش أنسخ. حدد السؤال وانسخه بإيدك.", "Couldn't copy. Select the text and copy it yourself."])}">${T(lang, ["نسخ", "Copy"])}</button>
      </div>
      ${alts.length ? html`<details class="qhelp-also"><summary class="small muted">${T(lang, ["طرق تانية للسؤال", "Other ways to ask"])} (${alts.length})</summary>
        <ul>${alts.map((alt) => html`<li class="muted small" dir="auto">${alt}</li>`)}</ul>
      </details>` : ""}
    </li>`;
  })}
  </ul>
</details>`)}
</div>
</div>`;
}

module.exports = { searchHelpContent };
