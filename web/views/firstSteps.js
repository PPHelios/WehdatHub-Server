// web/views/firstSteps.js — The first steps card on Home (services/onboarding.js checklistFor): what is done, the next
// step with one line on why, and "Hide". The app's StarterCard draws the same list.
"use strict";

const { html } = require("../html");
const { icon } = require("../icons");
const Kit = require("./kit");
const { L } = require("../../lib/copy");

const hrefOf = (s) => (s.seen ? `/app/onboarding/step/${s.id}` : s.href);

/** `sample`: offer the guided tour of the sample office under the steps (when it is loaded). */
function firstStepsCard(list, lang, { sample = false } = {}) {
  if (!list?.open) return "";
  const count = L(lang, `${list.done} من ${list.total}`, `${list.done} of ${list.total}`);
  return html`<section class="ui-card first-steps" data-first-steps aria-labelledby="first-steps-title">
  <div class="ui-card-head"><h2 id="first-steps-title">${L(lang, "خطواتك الأولى", "Your first steps")}</h2>
  <form method="post" action="/app/onboarding/welcome">${Kit.button({ type: "submit", variant: "quiet", size: "sm", label: L(lang, "إخفاء", "Hide") })}</form></div>
  <div class="ui-prog"><span class="muted">${list.finished ? L(lang, "خلصت كل الخطوات", "All steps done") : L(lang, "تقدر ترجعلها من الإعدادات", "You can bring them back from Settings")}</span><b>${count}</b><progress max="${list.total}" value="${list.done}" aria-label="${count}"></progress></div>
  <ol class="rows">${list.steps.map((s, i) => html`<li><a class="listrow${s.done ? " is-done" : ""}${s.id === list.next ? " is-next" : ""}" href="${hrefOf(s)}" data-step="${s.id}"${s.id === list.next ? html` data-next-step` : ""}>
    <span class="first-steps-mark" aria-hidden="true">${s.done ? icon("check", 16) : i + 1}</span>
    <span class="grow"><strong>${s.label}</strong>${s.done ? html`<span class="sr-only"> ${L(lang, "تمت", "done")}</span>` : s.optional ? html` <span class="muted">${L(lang, "(اختياري)", "(optional)")}</span>` : ""}${s.id === list.next ? html`<span class="muted first-steps-why">${s.why}</span>` : ""}</span></a></li>`)}</ol>
  ${sample ? html`<div class="ui-form-actions">${Kit.button({ href: "/app/sample?tour=1", variant: "quiet", size: "sm", icon: "building", label: L(lang, "خد جولة في مكتب تجريبي", "Take the tour") })}</div>` : ""}
</section>`;
}

module.exports = { firstStepsCard };
