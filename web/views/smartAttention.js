// web/views/smartAttention.js — Ranked Smart Attention card shared by the agency/solo dashboard.
// Uses existing design system classes (ui-card, ui-dot, ui-empty) with no hardcoded colors or font sizes.
"use strict";

const { html } = require("../html");
const { L } = require("../../lib/copy");
const { button } = require("./kit/button");

const DOT_CLASS = {
  critical: "bad",
  warning: "warn",
  opportunity: "info",
  positive: "ok"
};

function renderItem(item, lang) {
  const tone = DOT_CLASS[item.severity] || "info";
  return html`<li class="ui-smart-item" data-smart-insight="${item.id}" data-severity="${item.severity}">
    <div class="ui-smart-head">
      <span class="ui-dot ${tone}" aria-hidden="true"></span>
      <strong>${item.title}</strong>
    </div>
    <p class="muted ui-note">${item.detail}</p>
    ${item.action.href ? button({ href: item.action.href, label: item.actionLabel, variant: "quiet", size: "sm", cls: "ui-smart-link" }) : ""}
  </li>`;
}

function smartAttentionCard(attention, lang) {
  if (!attention) return "";
  const items = attention.items || [];
  const top = attention.top || items.slice(0, 3);
  const rest = items.slice(top.length);
  const title = L(lang, "محتاج انتباهك", "Needs your attention");
  return html`<section class="ui-card stack" id="smart-attention" data-smart-attention>
    <div class="ui-card-head">
      <h2>✦ ${title}</h2>
      ${items.length ? html`<span class="ui-dot ${items.some((x) => x.severity === "critical") ? "bad" : items.some((x) => x.severity === "warning") ? "warn" : "ok"}">${items.length}</span>` : ""}
    </div>
    ${!items.length
      ? html`<p class="ui-empty">${L(lang, "مفيش تنبيهات دلوقتي. لما وحدة أو ليد يحتاج متابعة هيظهر هنا.", "No alerts right now. Units and leads that need you will show here.")}</p>`
      : html`<ul class="ui-smart-list">${top.map((item) => renderItem(item, lang))}</ul>
        ${rest.length ? html`<details class="ui-smart-more">
          <summary>${L(lang, `عرض كل الـ ${items.length} تنبيهات`, `View all ${items.length} insights`)}</summary>
          <ul class="ui-smart-list">${rest.map((item) => renderItem(item, lang))}</ul>
        </details>` : ""}`}
  </section>`;
}

module.exports = { smartAttentionCard };
