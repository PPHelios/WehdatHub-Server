// web/routes/assistant.js — "Ask" (Release B, C10 + N1): the assistant on the website. The broker asks about a project,
// their clients, follow-ups or units; the answer comes from the agency's own data only, with the data dates, or says it
// is not in our data. A web answer (owner switch) is shown apart, labelled unverified, with its source links. An answer
// from project data has "Send on WhatsApp" and "Copy" buttons. Managers also see the recent questions the data could not
// answer, so they know what to add. Logic lives in services/assistant.js.
"use strict";

const Kit = require("../views/kit");

const Assistant = require("../../services/assistant");
const ProjectSearch = require("../../services/projectSearch");
const AssistantQuery = require("../../services/assistantQuery");
const RateLimit = require("../../lib/rateLimit");
const Credits = require("../../services/credits");
const Billing = require("../../services/billing");
const AiUserLimits = require("../../services/aiUserLimits");
const AI = require("../../lib/ai");
const { resultsView } = require("../views/projectResults");
const { MODES } = require("../../domain/assistantRouter");
const SearchShortcuts = require("../../services/searchShortcuts");
const Today = require("../../services/today");
const { seg } = require("../views/ui");
const A = require("../../domain/assistant");
const { isManager, isAgencyOwner } = require("../../lib/authz");
const AiBlock = require("../../lib/aiBlock");
const { html, raw } = require("../html");
const { icon } = require("../icons");
const { coachTip } = require("../views/coach");
const ApiAssistant = require("../../api/assistant");

const { L } = require("../../lib/copy");
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const MODE_LABELS = {
  auto: ["تلقائي", "Auto"],
  resale: ["ريسيل", "Resale"],
  primary: ["برايمري", "Primary"],
  reports: ["التقارير", "Reports"]
};
// Commands change data and are confirmed in the app; on the website they are only named as such, never run.
const COMMAND_RE = /^\s*(?:remind me|add (?:a )?note|book |schedule |(?:re)?assign |move .+ to |mark .+ done|called |فكرني|ضيف ملاحظ|اكتب ملاحظ|سجل ملاحظ|احجز |حدد معاين|حول |انقل |كلمت (?!كام|كم)|اتصلت )/i;

/** The app's quick questions, without commands (and without favourites or recent searches). */
function quickSearch(shortcuts, lang) {
  const groups = shortcuts.groups.filter((g) => !g.command).map((g) => ({ ...g, items: g.items.filter((i) => !i.need) })).filter((g) => g.items.length);
  return html`<details class="ui-card stack" data-quick-search><summary>${L(lang, "بحث سريع", "Quick search")}</summary>
  ${groups.map((g) => html`<h3>${L(lang, g.title.ar, g.title.en)}</h3><div class="row wrap">${g.items.map((item) => html`<form method="post" action="/app/ask" data-search-form>
    <input type="hidden" name="mode" value="${item.mode}">${Kit.button({ label: lang === "en" ? item.en : item.ar, name: "q", value: lang === "en" ? item.en : item.ar, variant: "quiet", size: "sm" })}</form>`)}</div>`)}
</details>`;
}

/** Words or numbers the unit search could not place, shown with the answer so no condition is dropped silently. */
function notApplied(units, question, lang) {
  const word = (t) => String(t?.term ?? t?.typed ?? t);
  const terms = [...new Set([...(units.ask?.terms || []), ...(units.ask?.numbers || []), ...(units.ignoredTerms || []), ...(units.unapplied || [])].map(word))].filter(Boolean);
  if (!terms.length) return "";
  const market = units.marketLock ? `&market=${encodeURIComponent(units.marketLock)}` : "";
  const action = units.status === "ask" ? Kit.button({ href: `/app/search?q=${encodeURIComponent(question)}&drop=1${market}`, label: L(lang, "ابحث من غيرها", "Search without it") }) : "";
  return Kit.notice({ tone: "warn", title: L(lang, "متطبقش على البحث:", "Not applied to this search:"), text: terms.join("، "), action, attrs: { "data-ask-unknown": "" } });
}

const day = (d) => new Date(d).toISOString().slice(0, 10);

const ERRORS = {
  rate: ["استنى شوية وجرب تاني.", "Too many requests. Wait a moment and try again."],
  empty: ["اكتب سؤالك.", "Write your question."],
  command: ["الأوامر اللي بتغيّر بيانات بتتنفذ من تطبيق الموبايل، أو من صفحة الليد هنا.", "Commands that change data run in the mobile app, or from the client's page here."],
  info: ["مش لاقي المشروع أو الوحدة دي.", "That project or unit wasn't found."],
  notes_full: ["الملاحظات وصلت للحد (4000 حرف). اختصرها من صفحة المشروع الأول.", "These notes are full (4,000 characters). Trim them on the project page first."],
  ai: ["المساعد مش متاح دلوقتي، جرب كمان شوية.", "The assistant is not available right now; try again shortly."]
};

/** Grouped results for a question (services/projectSearch.js; the app asks GET /api/ask/results for the same list). */
async function resultsBlock(pool, broker, query, lang, assets) {
  const r = await ProjectSearch.fromQuery(pool, broker, query, { AI });
  const explicit = {};
  for (const k of ["pmin", "pmax", "amin", "amax", "dmax", "imax", "bed", "units"]) if (query[k] !== undefined && query[k] !== "") explicit[k] = String(query[k]);
  return { data: r, view: resultsView(lang, r, { q: String(query.q || "").trim().slice(0, 500), sort: r.sort, drop: String(query.drop || ""), explicit, base: "/app/ask/results", trackSrc: assets ? assets.url("askTrack.js") : null }) };
}

/** "Wrong" / "Not what I asked": the app's feedback (POST /api/v1/assistant/feedback) on a web answer; htmx swaps the buttons for a thank-you. */
function feedbackForm({ question, intent, route, lang }) {
  return html`<form method="post" action="/app/ask/feedback" class="row wrap" data-feedback hx-post="/app/ask/feedback" hx-swap="outerHTML" aria-label="${L(lang, "إيه المشكلة في الإجابة؟", "What was wrong with the answer?")}">
  <input type="hidden" name="q" value="${question}"><input type="hidden" name="intent" value="${intent || ""}"><input type="hidden" name="route" value="${route || ""}">
  <span class="muted ui-small">${L(lang, "الإجابة مش كويسة؟", "Not a good answer?")}</span>
  ${Kit.button({ label: L(lang, "الإجابة غلط", "Wrong answer"), name: "reason", value: "wrong", variant: "quiet", size: "sm" })}
  ${Kit.button({ label: L(lang, "مش ده اللي سألت عنه", "Not what I asked"), name: "reason", value: "not_asked", variant: "quiet", size: "sm" })}</form>`;
}

/** "Send on WhatsApp" and "Copy" under an answer taken from project data. */
function shareButtons(answer, lang) {
  return html`<p class="row wrap">${Kit.button({ label: L(lang, "ابعته على واتساب", "Send on WhatsApp"), icon: "send", href: `https://wa.me/?text=${encodeURIComponent(answer)}`, attrs: { target: "_blank", rel: "noopener noreferrer" }, data: { "send-whatsapp": true } })} ${Kit.button({ label: L(lang, "انسخ الرسالة", "Copy message"), type: "button", variant: "quiet", size: "sm", data: { copy: "self", "copy-fail": L(lang, "مقدرتش أنسخ. حدد الكلام وانسخه بإيدك.", "Couldn't copy. Select the text and copy it yourself.") } })}</p>`;
}

const ratioOfMeter = (m) => (!m ? 0 : m.limit === null ? 1 : m.limit && m.remaining !== null ? Math.max(0, Math.min(1, m.remaining / m.limit)) : 0);
const levelOfRatio = (r) => (r <= 0.15 ? "low" : r <= 0.4 ? "warn" : "ok");
const polarPt = (cx, cy, r, deg) => { const rad = (deg * Math.PI) / 180; return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)]; };

/** Luminous Glass Halo + Dial ring around the Ask button (left-start single ring, seamless at 100%, split for managers). */
function creditRingSvg({ personal, agency, split, lang }) {
  const size = 76;
  const c = size / 2;
  const sw = 5.5;
  const r = 32;
  const circ = 2 * Math.PI * r;
  const seam = 8;
  const pRatio = ratioOfMeter(personal);
  const aRatio = ratioOfMeter(agency);
  const pLvl = levelOfRatio(pRatio);
  const aLvl = levelOfRatio(aRatio);
  const closed = !split && pRatio >= 1;
  const fullLen = closed ? circ : circ - seam;
  const halfLen = circ / 2 - seam;
  const ticks = Array.from({ length: 24 }, (_, i) => {
    const deg = 180 + (360 / 24) * i;
    const major = i % 6 === 0;
    const [x1, y1] = polarPt(c, c, r - sw / 2 - (major ? 2.6 : 2.1), deg);
    const [x2, y2] = polarPt(c, c, r - sw / 2 - 0.6, deg);
    return `<line x1="${x1.toFixed(2)}" y1="${y1.toFixed(2)}" x2="${x2.toFixed(2)}" y2="${y2.toFixed(2)}" stroke-width="${major ? 1.2 : 0.75}" stroke-linecap="round"/>`;
  }).join("");
  const label = !personal
    ? L(lang, "رصيد البحث غير متاح", "Credits unavailable")
    : personal.limit === null
      ? L(lang, "رصيد بحث غير محدود", "Unlimited search credits")
      : L(lang, `رصيدك: ${personal.remaining ?? 0} من ${personal.limit}`, `Your credits: ${personal.remaining ?? 0} of ${personal.limit}`) +
        (split && agency?.limit != null ? L(lang, ` · الشركة: ${agency.remaining ?? 0} من ${agency.limit}`, ` · Agency: ${agency.remaining ?? 0} of ${agency.limit}`) : "");
  const pFill = (split ? halfLen : fullLen) * pRatio;
  const aFill = halfLen * aRatio;
  const pStart = split ? circ / 2 + seam / 2 : 0;
  const aStart = seam / 2;
  const aFrom = aStart + halfLen - aFill;
  const pDash = closed ? `${(circ + 0.5).toFixed(2)} ${circ.toFixed(2)}` : `${pFill.toFixed(2)} ${circ.toFixed(2)}`;
  const trkDash = closed ? `${circ.toFixed(2)} 0` : `${fullLen.toFixed(2)} ${circ.toFixed(2)}`;
  const svgInner = split
    ? `<circle class="cr-track" cx="${c}" cy="${c}" r="${r}" stroke-dasharray="${halfLen.toFixed(2)} ${circ.toFixed(2)}" stroke-dashoffset="${(-pStart).toFixed(2)}"/>
      <circle class="cr-track" cx="${c}" cy="${c}" r="${r}" stroke-dasharray="${halfLen.toFixed(2)} ${circ.toFixed(2)}" stroke-dashoffset="${(-aStart).toFixed(2)}"/>
      <circle class="cr-halo is-${pLvl}" cx="${c}" cy="${c}" r="${r}" stroke-dasharray="${pFill.toFixed(2)} ${circ.toFixed(2)}" stroke-dashoffset="${(-pStart).toFixed(2)}"/>
      <circle class="cr-halo is-${aLvl}" cx="${c}" cy="${c}" r="${r}" stroke-dasharray="${aFill.toFixed(2)} ${circ.toFixed(2)}" stroke-dashoffset="${(-aFrom).toFixed(2)}"/>
      <circle class="cr-arc is-${pLvl}" cx="${c}" cy="${c}" r="${r}" style="--cr-to:${pFill.toFixed(2)} ${circ.toFixed(2)}" stroke-dasharray="${pFill.toFixed(2)} ${circ.toFixed(2)}" stroke-dashoffset="${(-pStart).toFixed(2)}"/>
      <circle class="cr-arc is-${aLvl}" cx="${c}" cy="${c}" r="${r}" style="--cr-to:${aFill.toFixed(2)} ${circ.toFixed(2)}" stroke-dasharray="${aFill.toFixed(2)} ${circ.toFixed(2)}" stroke-dashoffset="${(-aFrom).toFixed(2)}"/>
      <circle class="cr-hi" cx="${c}" cy="${c}" r="${r - 1.1}" stroke-dasharray="${Math.max(0, pFill * 0.92).toFixed(2)} ${circ.toFixed(2)}" stroke-dashoffset="${(-(pStart + 1.5)).toFixed(2)}"/>`
    : `<g transform="rotate(180 ${c} ${c})">
      <circle class="cr-track" cx="${c}" cy="${c}" r="${r}" stroke-dasharray="${trkDash}"/>
      <circle class="cr-halo is-${pLvl}" cx="${c}" cy="${c}" r="${r}" stroke-dasharray="${pDash}"/>
      <circle class="cr-arc is-${pLvl}" cx="${c}" cy="${c}" r="${r}" style="--cr-to:${pDash}" stroke-dasharray="${pDash}"/>
      <circle class="cr-hi" cx="${c}" cy="${c}" r="${r - 1.1}" stroke-dasharray="${closed ? (circ + 0.5).toFixed(2) : Math.max(0, pFill - 3).toFixed(2)} ${circ.toFixed(2)}" stroke-dashoffset="${closed ? "0" : "-1.5"}"/>
    </g>`;
  return html`<span class="wh-credit-ring" data-credit-ring role="img" aria-label="${label}"><svg viewBox="0 0 ${size} ${size}" aria-hidden="true">
    <defs>
      <linearGradient id="whCrOk" x1="0%" y1="50%" x2="100%" y2="50%"><stop offset="0%" class="cr-s-ok-1"/><stop offset="50%" class="cr-s-ok-2"/><stop offset="100%" class="cr-s-ok-3"/></linearGradient>
      <linearGradient id="whCrWarn" x1="0%" y1="50%" x2="100%" y2="50%"><stop offset="0%" class="cr-s-warn-1"/><stop offset="100%" class="cr-s-warn-2"/></linearGradient>
      <linearGradient id="whCrLow" x1="0%" y1="50%" x2="100%" y2="50%"><stop offset="0%" class="cr-s-low-1"/><stop offset="100%" class="cr-s-low-2"/></linearGradient>
      <linearGradient id="whCrSheen" x1="0%" y1="0%" x2="100%" y2="0%"><stop offset="0%" stop-color="currentColor" stop-opacity="0"/><stop offset="50%" stop-color="currentColor" stop-opacity="0.9"/><stop offset="100%" stop-color="currentColor" stop-opacity="0"/></linearGradient>
      <mask id="whCrMask"><rect width="${size}" height="${size}" fill="black"/>${raw(split
        ? `<circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="white" stroke-width="${sw}" stroke-linecap="round" stroke-dasharray="${pFill.toFixed(2)} ${circ.toFixed(2)}" stroke-dashoffset="${(-pStart).toFixed(2)}"/><circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="white" stroke-width="${sw}" stroke-linecap="round" stroke-dasharray="${aFill.toFixed(2)} ${circ.toFixed(2)}" stroke-dashoffset="${(-aFrom).toFixed(2)}"/>`
        : `<g transform="rotate(180 ${c} ${c})"><circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="white" stroke-width="${sw}" stroke-linecap="round" stroke-dasharray="${pDash}"/></g>`)}</mask>
    </defs>
    <circle class="cr-rim" cx="${c}" cy="${c}" r="${r + sw / 2 + 0.8}"/>
    <g class="cr-ticks">${raw(ticks)}</g>
    ${raw(svgInner)}
    <g mask="url(#whCrMask)"><g class="cr-sheen"><circle cx="${c}" cy="${c}" r="${r}" stroke="url(#whCrSheen)" stroke-width="${sw + 1}" stroke-dasharray="26 ${circ.toFixed(2)}"/></g></g>
  </svg></span>`;
}

function register(web, { pool, page, assets }) {
  const show = async (req, res, { question = "", error = null, saved = null, results = null, report = null, mode = "" } = {}, status = 200) => {
    const lang = langOf(req);
    const broker = req.session.broker;
    const modeChoices = (report?.actions || []).filter((item) => item.kind === "pivot_mode" && MODES.includes(item.mode));
    const followUps = (report?.suggestions || []).filter((item) => item.q);
    const canSeeAgency = isManager(broker);
    const [missed, shortcuts, standing, allowance] = await Promise.all([
      canSeeAgency ? Assistant.unanswered(pool, broker) : null,
      SearchShortcuts.forActor(pool, broker, { lang, scope: Today.homeScope(broker, req.query.scope) === "me" ? "me" : undefined }),
      AiUserLimits.standing(pool, broker.agency_id, broker.id).catch(() => null),
      canSeeAgency ? Billing.allowance(pool, broker.agency_id).catch(() => null) : null
    ]);
    const projects = missed?.length ? (await pool.query("SELECT id, name FROM projects WHERE agency_id = $1 AND archived_at IS NULL ORDER BY name LIMIT 200", [broker.agency_id])).rows : [];
    // Me or the whole agency/team, as on Home and in the app.
    const scopes = Today.homeScopes(broker);
    const scope = Today.homeScope(broker, req.query.scope);
    const personalMeter = standing ? { used: standing.used, limit: standing.allowance, remaining: standing.remaining } : null;
    const agencyCredits = allowance?.credits;
    const agencyMeter = agencyCredits ? { used: agencyCredits.used, limit: agencyCredits.limit, remaining: Math.max(0, agencyCredits.limit - agencyCredits.used) } : null;
    const splitRing = Boolean(personalMeter && agencyMeter && canSeeAgency);
    return page(req, res, {
      title: L(lang, "اسأل", "Ask"),
      nav: "ask",
      body: html`${coachTip("mic", broker, lang)}<div class="assistant-workspace">${Kit.pageHeading({
  title: L(lang, "اسأل المساعد", "Ask the assistant"), glyph: "chat",
  description: L(lang, "اسأل عن المشاريع والأسعار والوحدات وليدزك ومتابعاتك. المساعد بيرد من بيانات الشركة وبيوضح تاريخها.", "Ask about projects, prices, units, clients, or follow-ups. Answers use your agency’s data and show its date.")
})}
${saved ? Kit.notice({ tone: "ok", data: { "info-saved": true }, text: L(lang, `اتضافت المعلومة على ${saved.kind === "unit" ? "الوحدة" : "المشروع"} ${saved.name}. المساعد هيستخدمها من دلوقتي.`, `Added to ${saved.kind === "unit" ? "unit" : "project"} ${saved.name}. The assistant will use it from now on.`) }) : ""}
${error ? Kit.notice({ tone: "bad", data: { "assistant-error": error }, text: AiBlock.BLOCKS.includes(error) ? AiBlock.text(error, lang, { owner: isAgencyOwner(req.session.broker) }) : (ERRORS[error] || ERRORS.ai)[lang === "en" ? 1 : 0] }) : ""}
<form method="post" action="/app/ask" class="ui-card stack assistant-compose" data-search-form>
  ${report?.nextContext ? html`<input type="hidden" name="context" value="${JSON.stringify(report.nextContext)}">` : ""}
  <label>${L(lang, "سؤالك", "Your question")}
  <textarea name="q" rows="3" maxlength="${A.MAX_QUESTION}" data-warn-limit required placeholder="${L(lang, "مثلا: امتى استلام بادية؟ مين من الليدز عايز 3 أوض في زايد؟ ورايا إيه النهارده؟", "e.g. When is Badya's delivery? Which of my clients want 3 bedrooms in Zayed? What's due today?")}">${question}</textarea></label>
  <div class="row wrap between assistant-compose-bar">
    <label class="row assistant-mode-pick">${L(lang, "الوضع", "Mode")}
      <select name="mode">${MODES.map((value) => html`<option value="${value}"${value === (mode || "auto") ? html` selected` : ""}>${L(lang, ...MODE_LABELS[value])}</option>`)}</select>
    </label>
    <span class="wh-credit-ring-host">
      ${creditRingSvg({ personal: personalMeter, agency: agencyMeter, split: splitRing, lang })}
      ${Kit.button({ label: html`${L(lang, "اسأل", "Ask")}<span class="spin" aria-hidden="true"></span>`, cls: "wh-credit-ring-btn", data: { ai: "ask", "no-tg-main": true } })}
    </span>
  </div>
  <p class="muted ui-note">${L(lang, `تلقائي بيبدأ ببلاش، ولو احتاج ذكاء اصطناعي بيحسب ${Credits.costOf("assistant")} رصيد.`, `Auto starts free and only uses ${Credits.costOf("assistant")} credits if AI is needed.`)}</p>
</form>
${scopes.length > 1 ? seg(L(lang, "النطاق", "Scope"), scopes.map((s) => [`/app/ask?scope=${s}`, Today.scopeName(s, lang === "en")]), `/app/ask?scope=${scope}`) : ""}
${quickSearch(shortcuts, lang)}
${report ? html`<section class="ui-card stack" data-assistant-report aria-live="polite"><p class="muted">${question}</p><h2>${report.headline}</h2>
  ${feedbackForm({ question, intent: report.intent, route: report.modeUsed, lang })}
  ${report.windowLabel ? html`<p class="muted">${report.windowLabel}</p>` : ""}
  ${(report.cards || []).map((card) => html`<article class="assistant-answer-part" data-copy-scope>${card.title ? html`<h3>${card.title}</h3>` : ""}
    ${card.answer ? html`<p class="pre" data-copy-src>${card.answer}</p>` : ""}
    ${card.dataDates ? html`<p class="muted">${card.dataDates}</p>` : ""}
    ${card.summary ? html`<p>${card.summary}</p>` : ""}
    ${report.intent === "primary" && card.found && card.answer && (card.dataDates || report.projects) ? shareButtons(card.answer, lang) : ""}
    ${card.items?.length ? html`<ul>${card.items.map((item) => {
      const label = item.label || item.name || item.ref || "";
      const lead = /^L-\d+$/.test(item.ref || "") ? html`<a href="/app/leads/${item.ref}">${label}</a>` : label;
      return html`<li>${lead}${item.value != null ? html` · ${item.value}` : ""}</li>`;
    })}</ul>` : ""}</article>`)}
  ${(report.links || []).some((l) => l.url) ? html`<p class="row wrap">${report.links.filter((l) => l.url).map((l) => html`${Kit.button({ href: l.url, label: l.label, variant: "quiet", size: "sm" })}`)}</p>` : ""}
  ${report.units ? notApplied(report.units, question, lang) : ""}
  ${report.units?.items?.length ? html`<ul class="rows">${report.units.items.map((unit) => html`<li><a class="listrow" href="/app/units/${encodeURIComponent(unit.code)}">${unit.title || unit.code}</a></li>`)}</ul>` : ""}
  ${report.units?.status === "results" && report.units.f ? html`${Kit.button({ href: `/app/search?f=${encodeURIComponent(report.units.f)}`, label: L(lang, "كل النتائج", "All results"), variant: "quiet" })}` : ""}
  ${report.projects ? resultsView(lang, report.projects, { q: question, sort: report.projects.sort, base: "/app/ask/results", trackSrc: assets.url("askTrack.js") }) : ""}
  ${modeChoices.length ? html`<form method="post" action="/app/ask" class="row wrap" data-search-form aria-label="${L(lang, "اختيار وضع البحث", "Choose an assistant mode")}">
    <input type="hidden" name="q" value="${question}">
    ${modeChoices.map((item) => html`${Kit.button({ label: item.label, name: "mode", value: item.mode, variant: "quiet", size: "sm" })}`)}
  </form>` : ""}
  ${followUps.length ? html`<form method="post" action="/app/ask" class="row wrap" aria-label="${L(lang, "أسئلة متابعة", "Follow-up questions")}">
    <input type="hidden" name="mode" value="${mode || "auto"}">
    ${report.nextContext ? html`<input type="hidden" name="context" value="${JSON.stringify(report.nextContext)}">` : ""}
    ${followUps.map((item) => html`${Kit.button({ label: item.label, name: "q", value: item.q, variant: "quiet", size: "sm" })}`)}
  </form>` : ""}
</section>` : ""}
${results || ""}
${missed
  ? html`<section class="ui-card stack" data-unanswered><h2>${L(lang, "أسئلة ملقيناش ردها في بياناتنا", "Questions our data could not answer")}</h2>
  <p class="muted">${L(lang, "ضيف المعلومة دي للمشروع أو الوحدة عشان المساعد يرد عليها المرة الجاية.", "Add this information to the project or unit so the assistant can answer next time.")}</p>
  ${missed.length
    ? html`<ul class="assistant-missed">${missed.map(
        (m) => html`<li data-question="${m.id}">${day(m.created_at)} · ${m.broker_name || "—"}: ${m.question}
    <details><summary>${icon("plus", 15)} ${L(lang, "ضيف الإجابة", "Add the answer")}</summary>
      <form method="post" action="/app/ask/info" class="stack">
        <input type="hidden" name="question" value="${m.id}">
        <label>${L(lang, "المشروع", "Project")} <select name="project"><option value="">—</option>${projects.map((p) => html`<option value="${p.id}">${p.name}</option>`)}</select></label>
        <label>${L(lang, "أو كود الوحدة", "Or unit code")} <input name="unit" dir="ltr" maxlength="40" placeholder="NH-V12"></label>
        <label>${L(lang, "المعلومة", "The information")} <textarea name="text" rows="2" maxlength="500" required></textarea></label>
        ${Kit.button({ label: L(lang, "احفظ", "Save"), variant: "quiet" })}
      </form>
    </details></li>`
      )}</ul>`
    : html`<p class="muted">${L(lang, "مفيش.", "None.")}</p>`}
</section>`
  : ""}</div>`
    }, status);
  };

  web.get("/ask", (req, res) => show(req, res, {
    question: String(req.query.q || "").trim().slice(0, A.MAX_QUESTION),
    mode: MODES.includes(req.query.mode) ? req.query.mode : ""
  }));

  // "Wrong results?" on the grouped list: the same report as unit search's "Wrong search" (both readings are in the log row; the owner reviews it).
  web.post("/ask/report", async (req, res) => {
    const SearchLog = require("../../services/searchLog");
    const r = await SearchLog.report(pool, req.session.broker, String(req.body.sl || ""), req.body.note);
    if (r.ok) await SearchLog.action(pool, req.session.broker, String(req.body.sl), "report");
    const back = String(req.get("Referer") || "");
    const m = back.match(/^https?:\/\/[^/]+(\/app\/ask.*)$/);
    return res.redirect(303, m ? m[1] : "/app/ask");
  });
  // What the broker did after the results (a click on a sort, a chip, a page, a project): sent by script (navigator.sendBeacon), nothing else waits on it.
  web.post("/ask/action", async (req, res) => {
    const r = await require("../../services/searchLog").action(pool, req.session.broker, String(req.body.sl || ""), String(req.body.action || ""), req.body.detail);
    return res.status(r.ok ? 204 : 404).end();
  });

  // Same store as the app's POST /assistant/feedback (api/assistant.js saveMiss): verdict "down", reason wrong | not_asked.
  web.post("/ask/feedback", async (req, res) => {
    const broker = req.session.broker;
    const lang = langOf(req);
    const q = String(req.body.q || "").trim();
    const reason = ApiAssistant.REASONS.includes(req.body.reason) ? req.body.reason : null;
    if (!q || q.length > 1000 || !reason) return res.status(422).type("text/plain").send(L(lang, "مش مظبوط.", "Not valid."));
    const gate = await RateLimit.hit(pool, `search:broker:${broker.id}`, RateLimit.LIMITS.searchBroker);
    if (!gate.allowed) return res.status(429).type("text/plain").send(ERRORS.rate[lang === "en" ? 1 : 0]);
    await ApiAssistant.saveMiss(pool, broker, { q, lang, intent: req.body.intent, route: req.body.route || null, verdict: "down", reason });
    return res.type("html").send(String(html`<p class="muted ui-small" role="status" data-feedback-thanks>${icon("check", 15)} ${L(lang, "شكرًا، هنحسّنها", "Thanks, we will improve it")}</p>`));
  });

  web.post("/ask/info", async (req, res) => {
    const lang = langOf(req);
    const r = await Assistant.addInfo(pool, req.session.broker, { questionId: req.body.question, project: req.body.project, unit: req.body.unit, text: req.body.text });
    if (r.error === "forbidden") return res.status(403).type("text/plain").send(L(lang, "للمديرين بس", "Managers only"));
    if (r.error) return show(req, res, { error: r.error === "empty" ? "empty" : r.error === "notes_full" ? "notes_full" : "info" }, 400);
    return show(req, res, { saved: r.target });
  });

  web.post("/ask", async (req, res) => {
    const question = String(req.body.q || "").trim().slice(0, A.MAX_QUESTION);
    if (!question) return show(req, res, { error: "empty" }, 400);
    const broker = req.session.broker;
    const lang = langOf(req);
    const mode = MODES.includes(req.body.mode) ? req.body.mode : "auto";
    const gate = await RateLimit.hit(pool, `search:broker:${broker.id}`, RateLimit.LIMITS.searchBroker);
    if (!gate.allowed) return show(req, res, { question, mode, error: "rate" }, 429);
    if (COMMAND_RE.test(question)) return show(req, res, { question, mode, error: "command" });
    let previousContext = null;
    if (typeof req.body.context === "string" && req.body.context.length <= 8192) {
      try {
        const context = JSON.parse(req.body.context);
        if (context && typeof context === "object" && !Array.isArray(context)) previousContext = context;
      } catch {
        // A missing or stale browser form can start a fresh report.
      }
    }
    const report = await AssistantQuery.query(pool, { AI, actor: broker, agency: req.session.agency, text: question, mode, previousContext, lang });
    return show(req, res, { question, mode, report: report.error ? null : report, error: report.error });
  });

  // The grouped results alone: pages, sort and removable filter chips (links, so no script is needed).
  web.get("/ask/results", async (req, res) => {
    const question = String(req.query.q || "").trim().slice(0, A.MAX_QUESTION);
    if (!question) return show(req, res, { error: "empty" }, 400);
    const block = await resultsBlock(pool, req.session.broker, { ...req.query, q: question }, langOf(req), assets);
    return show(req, res, { question, results: block.view });
  });
}

module.exports = { register };
