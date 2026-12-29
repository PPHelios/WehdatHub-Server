// web/views/dailyTipCard.js — Quiet daily tip card on Home (domain/tips.js), shown only after First Steps closes.
"use strict";

const { html } = require("../html");
const Kit = require("./kit");
const { icon } = require("../icons");
const { L } = require("../../lib/copy");

function dailyTipCard(tips, lang, csrf, { idx = null } = {}) {
  if (!tips?.open || !tips.items?.length) return "";
  const len = tips.items.length;
  const at = idx !== null && Number.isFinite(idx) ? ((idx % len) + len) % len : tips.index;
  const tip = tips.items[at];
  const count = L(lang, `${at + 1} من ${len}`, `${at + 1} of ${len}`);
  const prevUrl = `/app/?tip=${(at - 1 + len) % len}`;
  const nextUrl = `/app/?tip=${(at + 1) % len}`;
  return html`<section class="ui-card daily-tip" data-daily-tip="${tip.id}" aria-labelledby="daily-tip-title">
  <div class="ui-card-head">
    <span class="ui-card-sub">${icon("star", 15)} ${L(lang, "نصيحة اليوم", "Tip of the day")} · ${count}</span>
    <form method="post" action="/app/onboarding/tips"><input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="action" value="dismiss"><input type="hidden" name="tip" value="${tip.id}">${Kit.button({ type: "submit", variant: "quiet", size: "sm", label: L(lang, "إخفاء", "Hide") })}</form>
  </div>
  <h2 id="daily-tip-title">${tip.title}</h2>
  <p class="muted">${tip.body}</p>
  <div class="ui-form-actions row wrap between">
    <div class="row wrap">
      ${tip.href ? html`<form method="post" action="/app/onboarding/tips"><input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="action" value="try"><input type="hidden" name="tip" value="${tip.id}"><input type="hidden" name="href" value="${tip.href}">${Kit.button({ type: "submit", size: "sm", label: L(lang, "جرّبها", "Try it") })}</form>` : ""}
      <form method="post" action="/app/onboarding/tips"><input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="action" value="got_it"><input type="hidden" name="tip" value="${tip.id}">${Kit.button({ type: "submit", variant: "quiet", size: "sm", label: L(lang, "تمام، فهمت", "Got it") })}</form>
    </div>
    ${len > 1 ? html`<div class="row daily-tip-nav">
      ${Kit.button({ href: prevUrl, variant: "quiet", size: "sm", label: L(lang, "السابق", "Back"), attrs: { "aria-label": L(lang, "النصيحة السابقة", "Previous tip") } })}
      ${Kit.button({ href: nextUrl, variant: "quiet", size: "sm", label: L(lang, "التالي", "Next"), attrs: { "aria-label": L(lang, "النصيحة التالية", "Next tip") } })}
    </div>` : ""}
  </div>
</section>`;
}

module.exports = { dailyTipCard };
