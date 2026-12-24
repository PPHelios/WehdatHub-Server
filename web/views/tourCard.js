// web/views/tourCard.js — The guided tour's card in the sample office (domain/tour.js): on a page opened with ?tour=N, what
// the page is for, and plain links to the next and the last stop. No script needed.
"use strict";

const { html } = require("../html");
const Kit = require("./kit");
const Tour = require("../../domain/tour");
const { L } = require("../../lib/copy");

/** path: the request's own path and query. Nothing outside the sample office or without a stop number that exists. */
function tourCard(broker, lang, path) {
  if (!broker?.sample_of) return "";
  const url = new URL(String(path || "/"), "http://local");
  const n = url.searchParams.get("tour");
  const stops = Tour.build(broker, lang);
  if (!/^[1-9]$/.test(n || "") || Number(n) > stops.length) return "";
  const at = Number(n);
  const s = stops[at - 1];
  const to = (i) => Tour.withStop(stops[i - 1].href, i);
  url.searchParams.delete("tour");
  const stay = url.pathname + url.search;
  const last = at === stops.length;
  const count = L(lang, `${at} من ${stops.length}`, `${at} of ${stops.length}`);
  return html`<section class="ui-card tour-card" role="dialog" aria-modal="false" aria-label="${L(lang, "جولة تعريفية", "Guided tour")}" data-tour="${at}">
  <p class="ui-card-sub">${count}</p>
  <h2>${s.title}</h2>
  <p>${s.text}</p>
  <div class="ui-form-actions">${last
    ? html`${Kit.button({ href: "/app/sample/exit", size: "sm", label: L(lang, "ابدأ بحسابي", "Start with my account"), data: { "tour-end": true } })}${Kit.button({ href: stay, variant: "quiet", size: "sm", label: L(lang, "كمّل فرجة", "Keep looking"), data: { "tour-stay": true } })}`
    : Kit.button({ href: to(at + 1), size: "sm", label: L(lang, "التالي", "Next"), data: { "tour-next": true } })}
  ${at > 1 ? Kit.button({ href: to(at - 1), variant: "quiet", size: "sm", label: L(lang, "رجوع", "Back"), data: { "tour-back": true } }) : ""}
  ${last ? "" : Kit.button({ href: stay, variant: "quiet", size: "sm", label: L(lang, "تخطي", "Skip"), data: { "tour-skip": true } })}</div>
</section>`;
}

module.exports = { tourCard };
