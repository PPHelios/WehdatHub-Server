// web/routes/compare.js — Compare up to 3 units for a client (Release A, C7): the broker picks 2 or 3 of the agency's
// active units and gets one link (/<agency>/compare/<token>) to send; the page shows client-safe facts side by side.
"use strict";

const Kit = require("../views/kit");

const Compare = require("../../lib/compareLinks");
const { html } = require("../html");

const { L } = require("../../lib/copy");
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const day = (d) => (d ? require("../../domain/leadStages").toCairoLocal(new Date(d)).slice(0, 10) : "");

function register(web, { pool, page }) {
  const show = async (req, res, { codes = [], fresh = null, error = null } = {}, status = 200) => {
    const lang = langOf(req);
    const recent = await Compare.linksOf(pool, req.session.broker);
    const slots = [0, 1, 2].map((i) => codes[i] || "");
    return page(req, res, {
      title: L(lang, "مقارنة وحدات", "Compare units"),
      nav: "units",
      body: html`${Kit.pageHeading({ title: L(lang, "مقارنة وحدات للعميل", "Compare units for a client"), glyph: "compare" })}
${error ? Kit.notice({ tone: "bad", text: error.text, data: { "compare-error": error.code } }) : ""}
${fresh
  ? Kit.card({
      id: "compare-link",
      tone: "ok",
      title: L(lang, "اللينك جاهز", "The link is ready"),
      body: html`<p class="share-url" data-compare-url>${fresh.url}</p>
  <p class="row">${Kit.button({ label: L(lang, "ابعته على واتساب", "Send on WhatsApp"), icon: "send", href: `https://wa.me/?text=${encodeURIComponent(`${L(fresh.lang, "مقارنة الوحدات", "Unit comparison")} ${fresh.codes.join(" · ")}\n${fresh.url}`)}`, attrs: { rel: "noopener" } })} ${Kit.button({ label: L(lang, "انسخ اللينك", "Copy link"), type: "button", variant: "quiet", size: "sm", data: { copy: "[data-compare-url]", "copy-fail": L(lang, "مقدرتش أنسخ اللينك. حدده وانسخه بإيدك.", "Couldn't copy the link. Select it and copy it yourself.") } })}</p>`
    })
  : ""}
<form method="post" action="/app/compare" class="ui-card stack">
  <p class="muted">${L(lang, "اكتب كود 2 أو 3 وحدات متاحة. العميل بيشوف السعر وسعر المتر والمواصفات وأول نظام سداد والتسليم جنب بعض، من غير أي بيانات داخلية.", "Enter 2 or 3 available unit codes. The client sees price, price per m², details, the first payment plan and delivery side by side, with nothing internal.")}</p>
  <div class="compare-fields">${slots.map((c, i) => html`<input name="code" value="${c}" dir="ltr" size="10" placeholder="${L(lang, `كود ${i + 1}`, `Code ${i + 1}`)}" aria-label="${L(lang, `كود ${i + 1}`, `Code ${i + 1}`)}">`)}</div>
  <label>${L(lang, "لغة الصفحة", "Page language")} <select name="lang"><option value="ar">عربي</option><option value="en">English</option></select></label>
  ${Kit.button({ label: L(lang, "اعمل لينك المقارنة", "Make the comparison link") })}
</form>
${recent.length ? Kit.card({ title: L(lang, "مقارناتك", "Your comparisons"), body: html`<ul class="muted">${recent.map((r) => html`<li data-compare-opens="${r.open_count}">${day(r.created_at)} · ${r.codes.join(" · ")} · ${L(lang, `اتفتح ${r.open_count} مرة`, `opened ${r.open_count} time(s)`)} <form method="post" action="/app/links/${r.token_hash}/revoke" class="inline" data-confirm="${L(lang, "توقف اللينك ده؟ العميل مش هيقدر يفتحه تاني.", "Stop this link? The client will not be able to open it again.")}">${Kit.button({ label: L(lang, "وقّف اللينك", "Stop this link"), variant: "quiet", danger: true, size: "sm", icon: "stop", data: { "revoke-link": true } })}</form></li>`)}</ul>` }) : ""}`
    }, status);
  };

  web.get("/compare", (req, res) => show(req, res, { codes: Compare.parseCodes(req.query.codes || "") }));

  web.post("/compare", async (req, res) => {
    const lang = langOf(req);
    const codes = Compare.parseCodes(req.body.code);
    const linkLang = req.body.lang === "en" ? "en" : "ar";
    const out = await Compare.createCompareLink(pool, req.session.broker, codes, { lang: linkLang });
    if (out.error === "count") return show(req, res, { codes, error: { code: "count", text: L(lang, "اختار من 2 لـ 3 وحدات.", "Choose 2 or 3 units.") } }, 400);
    if (out.error) return show(req, res, { codes, error: { code: "missing", text: L(lang, `مش لاقيين وحدة متاحة بالكود: ${(out.missing || []).join("، ")}`, `No available unit with code: ${(out.missing || []).join(", ")}`) } }, 400);
    return show(req, res, { codes: out.codes, fresh: { ...out, lang: linkLang } });
  });
}

module.exports = { register };
