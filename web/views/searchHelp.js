// web/views/searchHelp.js — The guide's "Questions" tab: every question search takes, from domain/searchQuestions.js.
"use strict";

const { html, raw } = require("../html");
const Kit = require("./kit");
const Authz = require("../../lib/authz");
const { TEAM_WORDS } = require("../../lib/copy");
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
  // A one-person account gets the questions it can use alone, with no roles to pick between.
  const solo = Boolean(broker?.workspace?.solo);
  const myRole = solo ? null : roleOf(broker);
  const en = lang === "en";
  const alone = (it) => it.who.includes("b") && !TEAM_WORDS.test([it.ar, it.en, ...it.get, ...(it.also || []).flat()].join(" "));
  const groups = solo ? GROUPS.map((g) => ({ ...g, items: g.items.filter(alone) })).filter((g) => g.items.length && !TEAM_WORDS.test(`${g.ar} ${g.en}`)) : GROUPS;
  const total = groups.reduce((sum, g) => sum + g.items.length, 0);
  const visibleCount = (group) => (myRole ? group.items.filter((it) => it.who.includes(myRole)).length : group.items.length);
  return html`
<div class="qhelp-root" data-qhelp-root${myRole ? html` data-qhelp-my-role="${myRole}"` : ""}>
<section class="ui-card qhelp-intro">
  <p>${T(lang, [
    `اكتب أو قول اللي عايزه في خانة البحث ${solo ? "بكلامك العادي" : "زي ما بتتكلم مع زميلك"} — بالعربي أو الإنجليزي. بدّل الأسماء والأماكن اللي في الأمثلة ببياناتك إنت. لو السؤال هيغيّر أي بيانات، التطبيق بيسألك تأكد الأول قبل ما يحفظ (الأوامر اللي بتعدّل بيانات متاحة حالياً في تطبيق الموبايل).`,
    `Type or say what you need in the search bar ${solo ? "in your own words" : "just like you'd tell a colleague"} — in Arabic or English. Swap the example names and areas for your own. Actions that change data ask you to confirm before saving (currently available in the mobile app).`
  ])}</p>
  <p>${T(lang, [
    "الريسيل والبرايمري منفصلين. من غير ما تحدد السوق، البحث بيطلع ريسيل. قول «برايمري» لمشاريع المطورين. لو الكلام ينفع للاتنين (زي التقسيط أو الاستلام) المساعد بيسألك. تغيير الوضع بيبدأ بحث جديد.",
    "Resale and Primary are separate. With no market named, you get Resale. Say \"primary\" for developer projects. If the words fit both (installments, delivery) the assistant asks. Changing mode starts a new search."
  ])}</p>
</section>
<div class="ui-card qhelp-toolbar stack">
  <div class="row wrap qhelp-controls">
    <input type="search" class="qhelp-search" data-qhelp-search aria-label="${T(lang, ["دور على سؤال أو كلمة", "Search questions"])}" placeholder="${T(lang, ["دور على سؤال أو كلمة...", "Search a question or keyword..."])}">
    ${myRole ? Kit.button({ label: T(lang, ["أسئلتي بس", "My questions"]), variant: "quiet", size: "sm", type: "button", data: { "qhelp-role": true, "l-mine": T(lang, ["أسئلتي بس", "My questions"]), "l-all": T(lang, ["كل الأدوار", "All roles"]) }, attrs: { "aria-pressed": "true" } }) : ""}
  </div>
  <div class="row wrap qhelp-chips" role="group" aria-label="${T(lang, ["الأقسام", "Categories"])}">
    ${Kit.button({ label: html`${T(lang, ["الكل", "All"])} <span class="muted" data-qhelp-total>${myRole ? groups.reduce((s, g) => s + visibleCount(g), 0) : total}</span>`, variant: "quiet", size: "sm", type: "button", cls: "qhelp-chip on", data: { "qhelp-cat": "" }, attrs: { "aria-pressed": "true" } })}
    ${groups.map((g) => Kit.button({ label: html`${T(lang, [g.ar, g.en])} <span class="muted" data-qhelp-cat-count="${g.id}">${visibleCount(g)}</span>`, variant: "quiet", size: "sm", type: "button", cls: "qhelp-chip", data: { "qhelp-cat": g.id }, attrs: { "aria-pressed": "false" } }))}
  </div>
</div>
<p class="ui-card muted qhelp-empty" data-qhelp-empty hidden>${T(lang, ["مفيش أسئلة مطابقة لبحثك. جرب كلمة تانية.", "No questions match your search. Try another word."])}</p>
<div class="qhelp-groups">
${groups.map((group, i) => html`<details class="ui-card qhelp-card" id="q-${group.id}" data-qhelp-group="${group.id}"${i === 0 ? raw(" open") : ""}>
  <summary><h2>${T(lang, [group.ar, group.en])}${group.command ? html` <span class="muted ui-note">(${T(lang, ["تطبيق الموبايل · بتأكيد قبل الحفظ", "Mobile app · confirms before saving"])})</span>` : ""}</h2></summary>
  <ul class="qhelp-list">
  ${group.items.map((item) => {
    const primary = fill(lang, en ? item.en : item.ar);
    const alts = (item.also || []).map(([ar, enAlt]) => (en ? enAlt : ar)).filter(Boolean).map((alt) => fill(lang, alt));
    const searchHay = [primary, ...alts, T(lang, item.get)].join(" ").toLowerCase();
    const hiddenByRole = myRole && !item.who.includes(myRole);
    return html`<li class="qhelp-item" data-qhelp-item data-who="${item.who}" data-search="${searchHay}" data-copy-scope${hiddenByRole ? raw(" hidden") : ""}>
      <div class="qhelp-item-head">
        <strong dir="auto" data-copy-src>${primary}</strong>
        ${solo ? "" : html`<span class="muted ui-note">${who(lang, item.who)}</span>`}
      </div>
      <p class="qhelp-item-get">${T(lang, item.get)}</p>
      <div class="row wrap qhelp-actions">
        ${group.command
          ? html`<span class="muted ui-note">${T(lang, ["متاح في تطبيق الموبايل بتأكيد قبل الحفظ", "Mobile app · confirms before saving"])}</span>`
          : Kit.button({ label: T(lang, ["جرّب السؤال", "Try it"]), href: `/app/ask?q=${encodeURIComponent(primary)}&mode=auto`, variant: "quiet", size: "sm", data: { "qhelp-try": true } })}
        ${Kit.button({ label: T(lang, ["نسخ", "Copy"]), variant: "quiet", size: "sm", type: "button", data: { copy: "self", "copy-fail": T(lang, ["مقدرتش أنسخ. حدد السؤال وانسخه بإيدك.", "Couldn't copy. Select the text and copy it yourself."]) } })}
      </div>
      ${alts.length ? html`<details class="qhelp-also"><summary class="ui-note muted">${T(lang, ["طرق تانية للسؤال", "Other ways to ask"])} (${alts.length})</summary>
        <ul>${alts.map((alt) => html`<li class="muted ui-note" dir="auto">${alt}</li>`)}</ul>
      </details>` : ""}
    </li>`;
  })}
  </ul>
</details>`)}
</div>
</div>`;
}

module.exports = { searchHelpContent };
