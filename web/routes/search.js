// web/routes/search.js — Web search on services/search.js (same filters, same SQL, same order as WhatsApp),
// "refine and see all" (?f=<filters token> from WhatsApp links) and saved searches.
"use strict";

const Kit = require("../views/kit");
const UI = require("../views/ui");

const Switches = require("../../services/aiSwitches");
const Shadow = require("../../services/searchShadow");
const Search = require("../../services/search");
const Saved = require("../../services/savedSearches");
const SearchLog = require("../../services/searchLog");
const Charge = require("../../services/aiCharge");
const Credits = require("../../services/credits");
const Billing = require("../../services/billing");
const AiUserLimits = require("../../services/aiUserLimits");
const AI = require("../../lib/ai");
const Store = require("../../lib/listingStore");
const RateLimit = require("../../lib/rateLimit");
const { logOperation } = require("../../lib/db");
const { formatInterpretation } = require("../../lib/search");
const Q = require("../../domain/searchQuery");
const SearchLink = require("../../domain/searchLink");
const { uploads, VOICE } = require("../uploads");
const AiBlock = require("../../lib/aiBlock");
const { isAgencyOwner, isDataEntry, isManager, canEdit } = require("../../lib/authz");
const Vis = require("../../lib/visibility");
const { html, raw } = require("../html");
const { icon } = require("../icons");
const { resultItem, shortlistBar } = require("../views/units");
const Privacy = require("../../services/unitPrivacy");
const { refineForm } = require("../views/searchForm");
const { searchBar } = require("../views/searchBar");

const WEB_PAGE_SIZE = 20;
const MAX_SAVED = Saved.MAX_SAVED;
const MAX_SPOKEN_SEARCH = 200;
const FORM_KEYS = ["code", "listing_type", "market", "type", "place", "price_min", "price_max", "area_min", "area_max", "bedrooms_min", "bedrooms_max", "bathrooms_min", "floor_min", "floor_max", "finishing", "furnishing", "ready", "by_year", "cash", "installments", "max_down_payment", "max_installment", "feature", "other"];

const { L } = require("../../lib/copy");
const { arUnitsMatch } = require("../../domain/describe");
const langOf = (req) => (req.session.broker.preferred_lang === "en" ? "en" : "ar");
const stripStars = (s) => String(s || "").replace(/\*/g, "");

/** Runs canonical filters for the agency: strict, then relaxed; the page comes from the id snapshot. */
async function runFilters(pool, agencyId, filters, page, { ask = false, status = "active" } = {}) {
  const res = await Search.runSearch(pool, agencyId, { filters }, { pageSize: WEB_PAGE_SIZE, ask, status });
  const offset = (page - 1) * WEB_PAGE_SIZE;
  const rows = offset === 0 ? res.rows : await Search.pageByIds(pool, agencyId, res.ids, offset, WEB_PAGE_SIZE, { status });
  return { ...res, rows, offset };
}

const STATUS_LABEL = { active: ["متاحة", "Available"], sold: ["مباعة", "Sold"], archived: ["مؤرشفة", "Archived"] };

/** Available · Sold · Archived for the same search, each with how many units fit. The current one is not a link. */
function statusSwitch({ token, st, counts, lang, sl = null }) {
  const href = (s) => `/app/search?f=${token}${s === "active" ? "" : `&st=${s}`}${sl ? `&sl=${sl}` : ""}`;
  return UI.seg(L(lang, "الحالة", "Status"), ["active", "sold", "archived"].map((s) => [href(s), `${L(lang, STATUS_LABEL[s][0], STATUS_LABEL[s][1])} (${counts[s]})`, s === st, { status: s }]), "", { data: { "status-switch": "" } });
}

function searchBox(q, lang, { voice = false, market = "", creditHint = "" } = {}) {
  const scopes = [["resale", "ريسيل", "Resale"], ["primary", "وحدات برايمري", "Primary units"]];
  return html`<label class="row" data-search-scope>${L(lang, "نوع البحث", "Search scope")}
  <select name="market" form="inventory-search">${scopes.map(([value, ar, en]) => html`<option value="${value}"${value === (market || "resale") ? html` selected` : ""}>${L(lang, ar, en)}</option>`)}</select>
</label>
${searchBar({ lang, q, id: "inventory-search", float: true, voiceStart: voice, label: L(lang, "اكتب طلبك بكلامك", "Type your request in your own words"), placeholder: L(lang, "شقة 3 غرف في التجمع تحت 9 مليون", "3-bedroom apartment in New Cairo under 9M") })}
<p class="row between ui-small"><span class="muted">${L(lang, "اكتب أو اتكلم بكلامك العادي.", "Type or speak in your own words.")}</span><a href="/app/searches">${icon("star", 16)} ${L(lang, "البحث المحفوظ", "Saved searches")}</a></p>
${creditHint ? html`<p class="ui-small muted" data-search-credits>${creditHint}</p>` : ""}
`;
}

function pager(token, page, total, lang, sl = null, st = "active") {
  const pages = Math.ceil(Math.min(total, Search.SNAPSHOT_MAX) / WEB_PAGE_SIZE);
  if (pages <= 1) return "";
  const link = (p) => `/app/search?f=${token}&page=${p}${st !== "active" ? `&st=${st}` : ""}${sl ? `&sl=${sl}` : ""}`;
  return html`<nav class="row" aria-label="pages">
  ${page > 1 ? html`${Kit.button({ href: `${link(page - 1)}`, label: L(lang, "السابق", "Previous"), variant: "quiet" })}` : ""}
  <span class="muted">${page} / ${pages}</span>
  ${page < pages ? html`${Kit.button({ href: `${link(page + 1)}`, label: L(lang, "التالي", "Next"), variant: "quiet" })}` : ""}
</nav>`;
}

const SOURCE_NOTE = {
  parser: ["قراءة سريعة، من غير ذكاء اصطناعي", "Read by the quick reader, no AI used"],
  ai: ["قرأها الذكاء الاصطناعي", "Read by the AI"],
  fallback: ["القراءة السريعة (الذكاء الاصطناعي مش متاح دلوقتي)", "Quick reader (the AI is not available right now)"]
};

/**
 * What was understood, always above the results: the reading in words, who read it, what could not be applied, and the
 * two buttons (report a wrong search, search again with the AI) when the search is in the log.
 */
function understoodBlock({ meta = {}, source = null, filters, logId = null, q = "", lang, canAsk = false, ignored = [] }) {
  const interp = stripStars(formatInterpretation({ filters }, lang));
  const note = SOURCE_NOTE[source];
  const unapplied = meta.unapplied || [];
  const termWords = (filters.places || []).length ? "" : (filters.place_terms || []).join("، ");
  const guesses = meta.guesses || [];
  return html`<div class="ui-card understood" data-understood>
  <p><strong>${icon("search", 15)} ${L(lang, "فهمت إنك بتدور على", "I understood")}:</strong> ${interp || L(lang, "(مفيش فلتر)", "(no filter)")}</p>
  ${note ? html`<p class="muted ui-small">${L(lang, note[0], note[1])}</p>` : ""}
  ${unapplied.length ? html`<p class="ui-small" data-unapplied>${icon("bell", 14)} ${L(lang, "ما اتطبقش (الفلاتر مش بتدعمه):", "Not applied (filters cannot say it):")} <strong>${unapplied.join("، ")}</strong></p>` : ""}
  ${guesses.length ? html`<p class="muted ui-small" data-guesses>${guesses.map((g) => L(lang, `ملقيتش «${g.typed}». دي نتايج «${g.as}»، لو مش قصدك صحّح الكلمة.`, `Couldn't find «${g.typed}». Showing «${g.as}». Is that what you meant? If not, fix the word.`)).join(" ")}</p>` : ""}
  ${ignored.length ? html`<p class="ui-small" data-ignored>${icon("help", 14)} ${L(lang, "مفيش عندي", "I could not match")} <strong>${ignored.join("، ")}</strong> ${L(lang, "في المخزون، فدورت من غيرها.", "in your inventory, so I searched without it.")}</p>` : ""}
  ${termWords ? html`<p class="muted ui-small">${L(lang, "كلمات اتدور بيها كاسم مكان:", "Words searched as a place name:")} ${termWords}</p>` : ""}
  ${logId
    ? html`<div class="row">
    <form method="post" action="/app/search/report" class="row"><input type="hidden" name="sl" value="${logId}">${Kit.button({ label: L(lang, "البحث ده غلط؟", "Wrong search?"), variant: "quiet", size: "sm", data: { report: true } })}</form>
    ${canAsk && q ? Kit.button({ href: `/app/search?q=${encodeURIComponent(q)}&ai=1&sl=${logId}${filters.market ? `&market=${encodeURIComponent(filters.market)}` : ""}`, label: L(lang, "ابحث تاني بالذكاء الاصطناعي", "Search again with AI"), icon: "spark", variant: "quiet", size: "sm", data: { "ask-ai": true, ai: "search_ai" } }) : ""}
  </div>`
    : ""}
</div>`;
}

/** Words or numbers the search could not place: say so, show how many units fit without them, and offer to go on. */
function askCard({ ask, filters, q, lang, understood, logId }) {
  const interp = stripStars(formatInterpretation({ filters }, lang));
  const words = (ask.terms || []).map((w) => `«${w}»`).join("، ");
  const nums = (ask.numbers || []).map((w) => `«${w}»`).join("، ");
  const go = `/app/search?q=${encodeURIComponent(q)}&drop=1${filters.market ? `&market=${encodeURIComponent(filters.market)}` : ""}${logId ? `&sl=${logId}` : ""}`;
  return html`${understood}<div class="ui-card ui-notice warn" data-ask-unknown>
  ${words ? html`<p>${icon("help", 15)} ${L(lang, "مش عارف", "I do not know")} <strong>${words}</strong>.</p>` : ""}
  ${nums ? html`<p>${icon("help", 15)} ${L(lang, "الذكاء الاصطناعي مش متاح دلوقتي ومقدرتش أعرف الرقم", "The AI is not available right now and I could not tell what")} <strong>${nums}</strong> ${L(lang, "ده إيه (سعر؟ قسط؟).", "is (price? installment?).")}</p>` : ""}
  <p>${L(lang, `فيه ${ask.withoutTotal} وحدة من غيرها. أبحث من غيرها ولا تكتبها تاني بالشكل الصح؟`, `${ask.withoutTotal} unit(s) fit without it. Search without it, or retype with the spelling you mean.`)}</p>
  <p>${Kit.button({ href: go, label: L(lang, "ابحث من غيرها", "Search without it"), data: { "search-without": true } })}</p>
</div>`;
}

/** Honest zero-result alternatives counted from actual inventory (never auto-applied; broker clicks to choose). */
async function zeroAlternatives(pool, agencyId, filters, { st, fx, lang }) {
  if (filters.code || st !== "active") return [];
  const fmt = (n) => {
    const cur = filters.currency || "EGP";
    const millions = n / 1e6;
    if (cur === "EGP" && millions >= 1) {
      const s = Number.isInteger(millions) ? String(millions) : millions.toFixed(1).replace(/\.0$/, "");
      return lang === "en" ? `${s}M EGP` : `${s} مليون`;
    }
    return `${Math.round(n).toLocaleString("en-US")} ${cur}`;
  };
  const candidates = [];
  if (filters.price_max > 0) {
    const nextMax = Math.round(filters.price_max * 1.2);
    candidates.push({
      key: "budget",
      filters: { ...filters, price_max: nextMax },
      label: (n) => L(lang, `${arUnitsMatch(n)} لو زودت الميزانية لـ ${fmt(nextMax)}`, `${n} unit(s) with budget up to ${fmt(nextMax)}`)
    });
  }
  if (filters.delivery_ready === true) {
    candidates.push({
      key: "ready",
      filters: { ...filters, delivery_ready: null },
      label: (n) => L(lang, `${arUnitsMatch(n)} لو شيلت شرط الاستلام الفوري`, `${n} unit(s) without ready-to-move`)
    });
  }
  if ((filters.places && filters.places.length) || (filters.place_terms && filters.place_terms.length)) {
    candidates.push({
      key: "place",
      filters: { ...filters, places: [], place_terms: [] },
      label: (n) => L(lang, `${arUnitsMatch(n)} في مناطق تانية`, `${n} unit(s) in other areas`)
    });
  }
  if (filters.bedrooms_min != null || filters.bedrooms_max != null) {
    candidates.push({
      key: "beds",
      filters: { ...filters, bedrooms_min: null, bedrooms_max: null },
      label: (n) => L(lang, `${arUnitsMatch(n)} بأي عدد غرف`, `${n} unit(s) with any bedroom count`)
    });
  }
  const usable = candidates.filter((c) => Q.hasAnyFilter({ filters: c.filters }));
  if (!usable.length) return [];
  const counts = await Promise.all(usable.map((c) => Search.countByStatus(pool, agencyId, { filters: c.filters }, st, fx)));
  return usable
    .map((c, i) => ({ key: c.key, count: counts[i], href: `/app/search?f=${SearchLink.encodeFilters(c.filters)}`, text: c.label(counts[i]) }))
    .filter((a) => a.count > 0)
    .slice(0, 3);
}

function resultsSection({ brokerId, covers = new Map(), res, filters, token, page, lang, savedId = null, asks = new Map(), understood = "", sl = null, st = "active", switcher = "", restorable = new Set(), alternatives = [] }) {
  const interp = stripStars(formatInterpretation({ filters }, lang));
  const total = Math.min(res.total, Search.SNAPSHOT_MAX);
  if (!res.rows.length) {
    return html`${understood}${switcher}<div class="ui-card ui-notice"><p>${icon("search", 15)} ${L(lang, "مفيش وحدات مطابقة لـ", "No units match")} <strong>${interp}</strong>.${alternatives.length ? "" : html` ${L(lang, "جرب ميزانية أوسع أو منطقة قريبة.", "Try a wider budget or a nearby area.")}`}</p>
${alternatives.length ? html`<ul class="stack ui-note" data-zero-alternatives>${alternatives.map((a) => html`<li><a href="${a.href}" data-alt="${a.key}">${a.text}</a></li>`)}</ul>` : ""}
${filters.code || st !== "active" || isDataEntry(Vis.viewer()) ? "" : html`<p>${Kit.button({ href: `/app/leads/new?request=${token}`, label: L(lang, "احفظه طلب ليد", "Save as a client's request"), icon: "bell", variant: "quiet", data: { "save-request": true } })} <span class="muted">${L(lang, "وهتتبلغ أول ما تنزل وحدة تناسبه.", "You'll hear when a unit fits.")}</span></p>`}</div>`;
  }
  return html`<section id="results">
  ${understood}
  ${switcher}
  ${res.relaxed ? Kit.notice({ tone: "warn", text: html`${L(lang, "ما لقيناش وحدات بكل المواصفات دي. دي أقرب اختيارات لـ", "No exact match — closest units for")} <strong>${interp}</strong>` }) : ""}
  ${res.rateMissing?.length ? Kit.notice({ tone: "warn", text: L(lang, "سعر الدولار/اليورو مش متسجل: حدده من «الاستخدام» عشان أسعار الوحدات بالعملة دي تتطابق.", "The dollar/euro rate is not set: set it under Usage so those prices match.") }) : ""}
  <div class="row between"><p class="muted">${L(lang, arUnitsMatch(res.total), `${res.total} matching unit(s)`)}${res.total > total ? L(lang, ` (أول ${total})`, ` (first ${total})`) : ""}</p>
  ${savedId || isDataEntry(Vis.viewer())
    ? ""
    : Kit.toggle({ label: L(lang, "احفظ البحث", "Save search"), glyph: "star", cls: "savebox", body: html`
    <form method="post" action="/app/searches" class="row">
    <input type="hidden" name="f" value="${token}">
    <label>${L(lang, "اسم البحث", "Name")}<input name="name" required maxlength="80" value="${interp.slice(0, 80)}"></label>
    <label class="check"><input type="checkbox" name="alerts" value="1" data-alerts> ${L(lang, "نبهني لما وحدة جديدة تناسب (طلب ليد، بحد أقصى 30)", "Alert me when a new unit fits (a client request, 30 at most)")}</label>
    ${Kit.button({ label: L(lang, "حفظ", "Save"), data: { "no-tg-main": true } })}
  </form>` })}</div>
  <ol class="results" start="${res.offset + 1}">${res.rows.map((r) => resultItem(r, lang, { selectable: st === "active" && !isDataEntry(Vis.viewer()), pickForm: "shortlist", thumb: covers.get(r.id), mine: Boolean(brokerId && r.broker_id === brokerId), ask: asks.get(r.id) || null, restore: restorable.has(r.code), badge: st === "active" ? "" : L(lang, STATUS_LABEL[st][0], STATUS_LABEL[st][1]), back: `/app/search?f=${token}${st !== "active" ? `&st=${st}` : ""}${page > 1 ? `&page=${page}` : ""}${sl ? `&sl=${sl}` : ""}` }))}</ol>
  ${pager(token, page, res.total, lang, sl, st)}
  ${st === "active" && !isDataEntry(Vis.viewer()) ? shortlistBar(lang) : ""}
</section>`;
}

function register(web, { pool, page }) {
  // Whether the AI may read this agency's searches (the owner's switch, services/aiSwitches.js).
  const aiAllowed = (req) => Switches.isOn(pool, req.session.broker.agency_id, "search_ai");
  const searchCtx = (req) => ({ pool, AI, broker: req.session.broker, agency: req.session.agency, lang: langOf(req) });

  web.get("/search", async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const q = String(req.query.q || "").trim().slice(0, 500);
    const market = ["resale", "primary"].includes(req.query.market) ? req.query.market : "";
    const pageNo = Math.max(1, Math.min(50, parseInt(req.query.page, 10) || 1));
    let filters = null;
    let message = null;
    let addUnit = false;
    let source = "form";
    let parse = null; // the reading of a typed or spoken request
    let logRow = null; // the earlier search a link or a retry belongs to
    const forceAi = req.query.ai === "1";
    const t0 = Date.now();

    // A search link (?f=) is the result of an earlier search: Back and reloads use it without asking the AI again.
    if (q && !req.query.f) {
      const gate = await RateLimit.hit(pool, `search:broker:${broker.id}`, RateLimit.LIMITS.searchBroker);
      if (!gate.allowed) return page(req, res, { title: L(lang, "بحث", "Search"), nav: "search", body: html`${searchBox(q, lang, { market })}${Kit.notice({ tone: "bad", text: html`${L(lang, "بحث كتير في دقيقة. استنى شوية.", "Too many searches in a minute. Wait a moment.")}` })}` }, 429);
      const parsed = await Search.parseRequest(AI, { text: q, ctx: { ...searchCtx(req), voicePaid: Charge.voicePaid(req.query.vt, broker.id, q) }, forceAi, aiAllowed: await aiAllowed(req) });
      parse = parsed;
      source = parsed.source;
      const intent = Q.classifyIntent(parsed.parsed);
      // One market per search: the words win over the picker, the picker over the Resale default. A unit code finds either.
      if (intent === "search") {
        const read = parsed.parsed.filters;
        filters = read.code ? read : { ...read, market: read.market || market || "resale" };
      }
      else {
        addUnit = intent === "listing";
        message =
          intent === "listing"
            ? L(lang, "شكلها وحدة عايز تضيفها.", "Looks like a unit to add.") + " "
            : L(lang, "اكتب مواصفات اللي بتدور عليه (مثال: شقة 3 غرف في التجمع تحت 8 مليون).", "Type what you are looking for (e.g. 3-bedroom apartment in New Cairo under 8M).");
      }
    } else if (req.query.f) {
      filters = SearchLink.decodeFilters(String(req.query.f));
      if (req.query.sl) logRow = await SearchLog.mine(pool, broker, String(req.query.sl));
      if (!filters) message = L(lang, "لينك البحث ده مش صحيح. ابحث من جديد.", "This search link is not valid. Search again.");
    } else if (FORM_KEYS.some((k) => req.query[k] !== undefined && req.query[k] !== "")) {
      filters = SearchLink.filtersFromForm(req.query);
      if (filters?.code) delete filters.market;
    }
    if (filters && !Q.hasAnyFilter({ filters })) {
      filters = null;
      message = L(lang, "اختار فلتر واحد على الأقل.", "Choose at least one filter.");
    }

    let results = "";
    let searchUrl = null;
    if (filters) {
      const token = SearchLink.encodeFilters(filters);
      const noDrop = Boolean(parse) && !req.query.drop;
      // Available is the default; Sold and Archived are the same search for those units (?st=).
      const st = ["sold", "archived"].includes(req.query.st) ? req.query.st : "active";
      const out = await runFilters(pool, broker.agency_id, filters, pageNo, { ask: noDrop, status: st });
      // The AI could not answer and a number was left unplaced: ask first, never search as if it were not there.
      const numbers = noDrop && parse.source === "fallback" ? parse.local?.meta?.leftover_numbers || [] : [];
      if (numbers.length) out.ask = { terms: out.ask?.terms || [], numbers, aiDown: true, withoutTotal: out.ask ? out.ask.withoutTotal : out.total };
      // A new search is logged; a link back to one (Back, a page, a reload) shows the earlier log row's reading.
      let logId = logRow?.id || null;
      if (!req.query.f) {
        logId = await SearchLog.record(pool, {
          broker,
          channel: req.query.voice === "1" ? "voice" : "web",
          text: q,
          parse: parse ? { ...parse, ask: out.ask, timings: { parseMs: parse.ms, dbMs: out.dbMs } } : { source: "form", timings: { dbMs: out.dbMs } },
          startedAt: t0,
          used: filters,
          total: out.ask ? 0 : out.total,
          ids: out.ids,
          relaxed: out.relaxed,
          rerunOf: forceAi ? req.query.sl : null
        });
        if (parse) Shadow.schedule(pool, AI, { logId, text: q, parse });
      }
      const understood = understoodBlock({
        meta: parse ? parse.parsed.meta : { unapplied: logRow?.unapplied || [] },
        source: parse ? parse.source : logRow?.source || null,
        filters,
        logId,
        q: parse ? q : "",
        lang,
        canAsk: Boolean(parse) && parse.source !== "ai",
        ignored: out.ignoredTerms || []
      });
      let switcher = "";
      if (!out.ask) {
        const counts = { active: 0, sold: 0, archived: 0, [st]: out.total };
        const others = Search.SEARCH_STATUSES.filter((s) => s !== st);
        (await Promise.all(others.map((other) => Search.countByStatus(pool, broker.agency_id, { filters }, other, out.fx)))).forEach((n, i) => (counts[others[i]] = n));
        switcher = statusSwitch({ token, st, counts, lang, sl: logId });
      }
      const [covers, asks, alternatives] = out.ask
        ? []
        : await Promise.all([
            Store.coverImages(pool, broker.agency_id, out.rows),
            Privacy.askStates(pool, broker, out.rows),
            out.rows.length ? [] : zeroAlternatives(pool, broker.agency_id, filters, { st, fx: out.fx, lang })
          ]);
      results = out.ask
        ? askCard({ ask: out.ask, filters, q, lang, understood, logId })
        : resultsSection({ brokerId: broker.id, covers, res: out, filters, token, page: pageNo, lang, asks, understood, sl: logId, st, switcher, restorable: new Set(st === "active" ? [] : out.rows.filter((r) => canEdit(broker, r)).map((r) => r.code)), alternatives });
      searchUrl = `/app/search?f=${token}${st !== "active" ? `&st=${st}` : ""}${pageNo > 1 ? `&page=${pageNo}` : ""}${q ? `&q=${encodeURIComponent(q)}` : ""}${logId ? `&sl=${logId}` : ""}`;
      logOperation(pool, {
        agency_id: broker.agency_id,
        broker_id: broker.id,
        operation_type: "search_query",
        status: out.rows.length ? "success" : "zero_matches",
        total_duration_ms: Date.now() - t0,
        db_ms: out.dbMs,
        metadata: { channel: "web", source, filters, total_count: out.total, relaxed: out.relaxed, page: pageNo }
      });
    }

    const [standing, allowance] = await Promise.all([
      AiUserLimits.standing(pool, broker.agency_id, broker.id).catch(() => null),
      isManager(broker) ? Billing.allowance(pool, broker.agency_id).catch(() => null) : null
    ]);
    const textCost = Credits.costOf("text");
    const voiceCost = Credits.costOf("voice");
    const remaining = standing?.remaining != null
      ? standing.remaining
      : allowance?.credits
        ? Math.max(0, allowance.credits.limit - allowance.credits.used)
        : null;
    const creditHint = L(
      lang,
      `نص: ${textCost} رصيد · فويس: ${voiceCost} رصيد${remaining != null ? ` · فاضل ${remaining} رصيد` : ""}`,
      `Typed: ${textCost} ${textCost === 1 ? "credit" : "credits"} · Voice: ${voiceCost} ${voiceCost === 1 ? "credit" : "credits"}${remaining != null ? ` · ${remaining} left` : ""}`
    );

    return page(req, res, {
      title: L(lang, "بحث", "Search"),
      nav: "search",
      body: html`${searchUrl ? html`<span data-search-url="${searchUrl}" hidden></span>` : ""}${searchBox(q, lang, { voice: req.query.voice === "1", market: filters?.market || market, creditHint })}
${!q && !req.query.f && !filters && !message && !market && !req.query.voice ? await require("../todayCards").priorities(pool, broker, new Date(), req.query.scope, lang === "en", true) : ""}
${refineForm(filters || {}, lang)}
${message ? Kit.notice({ tone: "info", text: message, action: addUnit ? Kit.button({ href: "/app/units/new", label: L(lang, "إضافة وحدة", "Add a unit"), size: "sm" }) : "" }) : ""}
${results}`
    });
  });

  // "Wrong search?": one tap keeps the sentence, both readings and the result count for review.
  web.post("/search/report", async (req, res) => {
    const lang = langOf(req);
    const r = await SearchLog.report(pool, req.session.broker, String(req.body.sl || ""), req.body.note);
    const ok = r.ok || r.error === "again";
    return page(req, res, {
      title: L(lang, "بحث", "Search"),
      nav: "search",
      body: html`${Kit.notice({ tone: ok ? "ok" : "bad", text: ok ? L(lang, "اتسجل. شكرا، هنراجعه.", "Reported. Thank you, we will review it.") : L(lang, "مش لاقي البحث ده.", "That search was not found.") })}
<p>${Kit.button({ href: "/app/search", label: L(lang, "بحث جديد", "New search"), variant: "quiet" })}</p>`
    }, ok ? 200 : 404);
  });

  // Voice search: the browser sends a note; the AI writes it down (counted against the agency's voice allowance), then
  // the page searches that text as if it were typed. The phone's own speech is the fallback on the page.
  web.post("/search/voice", uploads([VOICE], { pool: "ai" }), async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const voice = req.files && req.files.voice && req.files.voice[0];
    if (!voice) return res.status(400).json({ error: L(lang, "سجّل الأول.", "Record first.") });
    const gate = await RateLimit.hit(pool, `search:broker:${broker.id}`, RateLimit.LIMITS.searchBroker);
    if (!gate.allowed) return res.status(429).json({ error: L(lang, "بحث كتير في دقيقة. استنى شوية.", "Too many searches in a minute. Wait a moment.") });
    try {
      const heard = String(await AI.transcribeAudio(voice.buffer, voice.mimetype.split(";")[0], { ...searchCtx(req), maxHeard: MAX_SPOKEN_SEARCH }) || "").trim();
      // A search is a few words. A long transcript from silence is the model making up speech, so it is not used.
      const text = heard.length > MAX_SPOKEN_SEARCH ? "" : heard.slice(0, 500);
      if (!text) return res.status(422).json({ error: L(lang, "مسمعناش كويس. جرب تاني.", "Couldn't hear you. Try again.") });
      return res.json({ q: text, voiceToken: Charge.voiceToken(broker.id, text) });
    } catch (err) {
      const why = AiBlock.kindOf(err);
      if (why !== "ai") return res.status(402).json({ error: `${AiBlock.text(why, lang, { owner: isAgencyOwner(broker) })} ${L(lang, "دوس على المايك تاني عشان صوت التليفون.", "Tap the mic again to use the phone's voice.")}`, fallback: true });
      return res.status(503).json({ error: L(lang, "الذكاء الاصطناعي مش متاح دلوقتي.", "The AI is unavailable right now."), fallback: true });
    }
  });

  /* Saved searches (per broker, agency-scoped). */

  web.post("/searches", async (req, res) => {
    const out = await Saved.save(pool, req.session.broker, { token: req.body.f, name: req.body.name, alerts: req.body.alerts });
    if (out.error === "invalid") return res.status(400).send(L(langOf(req), "لازم تكتب اسم وبحث صحيح.", "A name and a valid search are required"));
    if (out.error === "limit") return res.status(409).send(L(langOf(req), `الحد الأقصى ${MAX_SAVED} بحث محفوظ.`, `At most ${MAX_SAVED} saved searches`));
    if (out.error === "limit_alerts") return res.status(409).send(L(langOf(req), "وصلت للحد الأقصى: 30 طلب مفتوح. امسح طلب قديم الأول.", "You have 30 open requests, the maximum. Remove an old one first."));
    return res.redirect(303, out.alertsBlocked ? "/app/searches?alertsOff=1" : "/app/searches");
  });

  web.get("/searches", async (req, res) => {
    const lang = langOf(req);
    const { broker } = req.session;
    const items = (await Saved.list(pool, broker)).map((x) => ({ s: x, filters: x.filters, total: x.total, fresh: x.fresh }));
    return page(req, res, {
      title: L(lang, "البحث المحفوظ", "Saved searches"),
      nav: "search",
      body: html`${Kit.pageHeading({ title: L(lang, "البحث المحفوظ", "Saved searches"), glyph: "star" })}
${req.query.alertsOff ? Kit.notice({ tone: "warn", text: L(lang, ...Saved.ALERTS_OFF) }) : ""}
${items.length
  ? html`<ul class="results">${items.map(
      ({ s, filters, total, fresh }) => html`<li class="ui-card tracking-record" data-saved="${s.id}">
  <a class="tracking-title" href="/app/searches/${s.id}">${icon(s.alerts ? "bell" : "star", 17)}<strong>${s.name}</strong></a>
  <span class="muted">${stripStars(formatInterpretation({ filters }, lang))}</span>
  <div class="tracking-footer"><div class="tracking-counts">${Kit.tag({ text: L(lang, `${total} وحدة`, `${total} unit(s)`) })}
  ${fresh ? html`<span class="ok" data-new="${fresh}">${Kit.tag({ tone: "ok", text: L(lang, `${fresh} جديد`, `${fresh} new`) })}</span>` : ""}
  </div>
  <div class="row wrap">${Kit.toggle({ label: L(lang, "تغيير الاسم", "Rename"), glyph: "edit", body: html`<form method="post" action="/app/searches/${s.id}/rename" class="row wrap"><input type="hidden" name="_csrf" value="${req.session.csrf}"><input type="text" name="name" value="${s.name}" maxlength="80" required aria-label="${L(lang, "اسم البحث", "Search name")}">${Kit.button({ label: L(lang, "حفظ", "Save"), size: "sm" })}</form>` })}
  <form method="post" action="/app/searches/${s.id}/delete" data-confirm="${L(lang, `تمسح البحث «${s.name}»؟ مش هينفع ترجع.`, `Delete the saved search “${s.name}”? This can't be undone.`)}">${Kit.button({ label: L(lang, "حذف", "Delete"), variant: "quiet", icon: "trash", cls: "tracking-danger" })}</form></div></div>
</li>`
    )}</ul>`
  : Kit.emptyState({ lang, text: L(lang, "مفيش بحث محفوظ لسه. ابحث ودوس «احفظ البحث».", "No saved searches yet. Run a search, then choose Save search."), retry: false, action: Kit.button({ href: "/app/search", label: L(lang, "ابدأ بحث", "Start a search"), variant: "quiet" }) })}`
    });
  });

  web.get("/searches/:id", async (req, res, next) => {
    const lang = langOf(req);
    const { broker } = req.session;
    if (!/^[0-9a-f-]{36}$/.test(req.params.id)) return next();
    const saved = await Saved.get(pool, broker, req.params.id);
    if (!saved) return next();
    const rows = [saved];
    const filters = saved.filters;
    const out = await runFilters(pool, broker.agency_id, filters, 1);
    const [covers] = await Promise.all([Store.coverImages(pool, broker.agency_id, out.rows || []), Saved.markSeen(pool, saved.id, out.ids)]);
    const token = SearchLink.encodeFilters(filters);
    return page(req, res, {
      title: rows[0].name,
      nav: "search",
      body: html`<header class="row between tracking-header">${Kit.pageHeading({ title: rows[0].name, glyph: "star" })}${Kit.button({ href: "/app/searches", label: L(lang, "البحث المحفوظ", "Saved searches"), variant: "quiet", size: "sm" })}</header>${resultsSection({ brokerId: broker.id, covers, res: out, filters, token, page: 1, lang, savedId: rows[0].id })}${refineForm(filters, lang)}`
    });
  });

  web.post("/searches/:id/rename", async (req, res) => {
    const out = await Saved.rename(pool, req.session.broker, req.params.id, req.body.name);
    if (out.error === "invalid") return res.status(400).send(L(langOf(req), "اكتب اسم صحيح للبحث.", "Enter a valid search name."));
    if (out.error === "not_found") return res.status(404).send(L(langOf(req), "البحث ده مش موجود.", "Saved search not found."));
    return res.redirect(303, "/app/searches");
  });

  web.post("/searches/:id/delete", async (req, res) => {
    await Saved.remove(pool, req.session.broker, req.params.id);
    return res.redirect(303, "/app/searches");
  });
}

module.exports = { WEB_PAGE_SIZE, MAX_SAVED, register };
