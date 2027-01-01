// web/routes/compare.js — Compare up to 3 units for a client (Release A, C7): the broker picks 2 or 3 of the agency's
// active units and gets one link (/<agency>/compare/<token>) to send; the page shows client-safe facts side by side.
"use strict";

const Kit = require("../views/kit");

const Compare = require("../../lib/compareLinks");
const { focusHref } = require("./openedLinks");
const { html } = require("../html");

const { L } = require("../../lib/copy");
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const day = (d) => (d ? require("../../domain/leadStages").toCairoLocal(new Date(d)).slice(0, 10) : "");

function register(web, { pool, page }) {
  const show = async (req, res, { codes = [], lead = "", fresh = null, error = null } = {}, status = 200) => {
    const lang = langOf(req);
    const recent = await Compare.linksOf(pool, req.session.broker);
    const slots = Array.from({ length: Compare.MAX_UNITS }, (_, i) => codes[i] || "");
    return page(req, res, {
      title: L(lang, "مقارنة وحدات", "Compare units"),
      nav: "units",
      help: "compare",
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
  <p class="muted">${L(lang, "اكتب كود من 2 لـ 5 وحدات متاحة. العميل بيقدر يقول عجبته ولا لأ ويطلب معاينة، وبيشوف السعر وسعر المتر والمواصفات وأول نظام سداد والتسليم جنب بعض، من غير أي بيانات داخلية.", "Enter 2 to 5 available unit codes. The client can like, reject or ask for a showing, and sees price, price per m², details, the first payment plan and delivery side by side, with nothing internal.")}</p>
  ${lead ? html`<input type="hidden" name="lead" value="${lead}">` : ""}
  <div class="compare-fields">${slots.map((c, i) => html`<input name="code" value="${c}" dir="ltr" size="10" placeholder="${L(lang, `كود ${i + 1}`, `Code ${i + 1}`)}" aria-label="${L(lang, `كود ${i + 1}`, `Code ${i + 1}`)}">`)}</div>
  <label>${L(lang, "لغة الصفحة", "Page language")} <select name="lang"><option value="ar">عربي</option><option value="en">English</option></select></label>
  ${Kit.button({ label: L(lang, "اعمل لينك المقارنة", "Make the comparison link") })}
</form>
${recent.length ? Kit.card({ title: L(lang, "مقارناتك", "Your comparisons"), body: html`<ul class="muted">${recent.map((r) => html`<li data-compare-opens="${r.open_count}">${day(r.created_at)} · ${r.codes.join(" · ")} · ${L(lang, `اتفتح ${r.open_count} مرة`, `opened ${r.open_count} time(s)`)} ${r.answers.map((a) => Kit.tag({ text: `${a.code}: ${Compare.ANSWER_WORDS[a.answer][lang === "en" ? 1 : 0]}${a.reason ? ` (${Compare.REASONS[a.reason][lang === "en" ? 1 : 0]})` : ""}`, tone: a.answer === "no" ? "warn" : "ok" }))} ${Kit.button({ href: focusHref({ kind: "compare", id: r.token_hash }), label: L(lang, "عرض النشاط", "View activity"), variant: "quiet", size: "sm" })} ${recordForm(r, lang)} <form method="post" action="/app/links/${r.token_hash}/revoke" class="inline" data-confirm="${L(lang, "توقف اللينك ده؟ العميل مش هيقدر يفتحه تاني.", "Stop this link? The client will not be able to open it again.")}">${Kit.button({ label: L(lang, "وقّف اللينك", "Stop this link"), variant: "quiet", danger: true, size: "sm", icon: "stop", data: { "revoke-link": true } })}</form></li>`)}</ul>` }) : ""}`
    }, status);
  };

  web.get("/compare", (req, res) => show(req, res, { codes: Compare.parseCodes(req.query.codes || ""), lead: String(req.query.lead || "").slice(0, 20) }));

  web.post("/compare/:id/answer", async (req, res) => {
    await Compare.recordByBroker(pool, req.session.broker, req.params.id, String(req.body.code || ""), String(req.body.answer || ""), String(req.body.reason || ""));
    return res.redirect(303, "/app/compare");
  });

  web.post("/compare", async (req, res) => {
    const lang = langOf(req);
    const codes = Compare.parseCodes(req.body.code);
    const linkLang = req.body.lang === "en" ? "en" : "ar";
    const lead = String(req.body.lead || "").slice(0, 20);
    const out = await Compare.createCompareLink(pool, req.session.broker, codes, { lang: linkLang, lead });
    if (out.error === "count") return show(req, res, { codes, error: { code: "count", text: L(lang, "اختار من 2 لـ 5 وحدات.", "Choose 2 to 5 units.") }, lead }, 400);
    if (out.error === "lead" || out.error === "plan") return show(req, res, { codes, error: { code: out.error, text: out.error === "lead" ? L(lang, "مش لاقيين الليد ده.", "Lead not found.") : L(lang, "الباقة الحالية مش بتسمح بلينك جديد.", "Your plan doesn't allow a new link right now.") } }, 400);
    if (out.error) return show(req, res, { codes, error: { code: "missing", text: L(lang, `مش لاقيين وحدة متاحة بالكود: ${(out.missing || []).join("، ")}`, `No available unit with code: ${(out.missing || []).join(", ")}`) } }, 400);
    return show(req, res, { codes: out.codes, lead, fresh: { ...out, lang: linkLang } });
  });
}

/** The client said it by phone or in a chat: the broker writes it down. */
function recordForm(r, lang) {
  const word = (w) => w[lang === "en" ? 1 : 0];
  return html`<details><summary>${L(lang, "سجّل رد العميل", "Record the client's answer")}</summary>
    <form method="post" action="/app/compare/${r.token_hash}/answer" class="row wrap">
    ${Kit.select({ name: "code", label: L(lang, "الوحدة", "Unit"), options: r.codes.map((c) => [c, c]) })}
    ${Kit.select({ name: "answer", label: L(lang, "الرد", "Answer"), options: Compare.ANSWERS.map((a) => [a, word(Compare.ANSWER_WORDS[a])]) })}
    ${Kit.select({ name: "reason", label: L(lang, "السبب (لو مش مناسبة)", "Reason (if not for them)"), options: [["", "—"], ...Object.entries(Compare.REASONS).map(([k, w]) => [k, word(w)])] })}
    ${Kit.button({ label: L(lang, "سجّل", "Record"), size: "sm" })}</form></details>`;
}

module.exports = { register };
