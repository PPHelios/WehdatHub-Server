// web/views/credits.js — "What uses credits": the one table every agency sees (Plan page, My usage, landing), read from
// credit_actions so the owner's prices and the screens never disagree.
"use strict";

const { html } = require("../html");
const Ui = require("./ui");

const { L } = require("../../lib/copy");

const FREE_ACTIONS = [
  ["صفحة اتقرت قبل كده من أي شركة، والفلاير", "A page any agency already read, and flyers"],
  ["الصفحة التالية وتغيير الترتيب أو الحالة لنفس البحث", "More results, another order or status of the same search"],
  ["الإضافة والتعديل من الموقع، تحميل إكسل أو CSV، لينك العميل، فلاتر البحث", "Adding and editing on the website, Excel or CSV import, client links, search filters"],
  ["البحث بالكتابة لما الرصيد يخلص (بالمحلل المحلي)", "Typed search when credits run out (local parser)"]
];

/** The table of actions and their credits (actions = rows of credit_actions), plus what is always free. */
function creditTable(actions, lang) {
  const en = lang === "en";
  return html`<details class="ui-card" data-credit-table>
  <summary>${L(lang, "إيه اللي بياخد رصيد؟", "What uses credits?")}</summary>
  <p class="ui-muted">${L(lang, "كل عمل بالذكاء الاصطناعي بياخد رصيد، وبيتسجل في سجل الاستخدام ويشوفه المدير.", "Every AI action uses credits and is logged; managers can see the log.")}</p>
  ${Ui.table({
    head: [L(lang, "العمل", "Action"), L(lang, "الرصيد", "Credits")],
    body: html`${actions.map((x) => html`<tr data-action="${x.action}"><td class="primary">${en ? x.label_en : x.label_ar}</td><td class="num" data-label="${L(lang, "الرصيد", "Credits")}">${x.credits}</td></tr>`)}${FREE_ACTIONS.map((x) => html`<tr data-free><td class="primary">${en ? x[1] : x[0]}</td><td class="num" data-label="${L(lang, "الرصيد", "Credits")}">0</td></tr>`)}`
  })}
  <p class="ui-muted">${L(lang, "لو الرصيد خلص: الإضافة والبحث بيفضلوا شغالين من الموقع؛ اللي بيقف هو الذكاء الاصطناعي لحد أول الشهر أو لحد ما تشتري رصيد زيادة (صالح ٣٠ يوم من الشراء).", "When credits run out, adding and searching still work on the website; only AI stops until next month or until you buy extra credits (valid 30 days from purchase).")}</p>
</details>`;
}

module.exports = { creditTable };
