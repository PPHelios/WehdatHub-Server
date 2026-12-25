// services/assistantQuery/common.js — part of services/assistantQuery.js (moved unchanged; use services/assistantQuery.js from outside).
"use strict";

const Router = require("../../domain/assistantRouter");
const { cairoDay, cairoMidnight, stageLabel, toCairoLocal } = require("../../domain/leadStages");
const Segments = require("../../domain/segments");
const Leads = require("../leads");
const Charts = require("../../domain/assistantCharts");
const SearchQuestions = require("../../domain/searchQuestions");
const Places = require("../../domain/places");
const { DAY_MS } = require("./shared");

function allowsFeature(actor, feature) {
  return !actor?.workspace || Segments.allows(actor.workspace, feature);
}

function hasMultiBrokerScope(actor) {
  return allowsFeature(actor, "seeAll");
}

function unitDto(r, brokerId, photoOf, thumbOf) {
  const { unitView } = require("../../api/units");
  return {
    ...unitView(r),
    mine: r.broker_id === brokerId,
    photo: photoOf.get(r.id) || null,
    thumb: thumbOf.get(r.id) || null
  };
}

function resolveRange(windowInfo, now, defaultDays = 30) {
  const start = windowInfo?.from || windowInfo?.since;
  const end = windowInfo?.to || windowInfo?.until;
  if (start && end) {
    const s = new Date(start);
    const e = new Date(end);
    return {
      since: s,
      until: e,
      from: s,
      to: e,
      labelEn: windowInfo.labelEn,
      labelAr: windowInfo.labelAr,
      daysSpan: Math.max(1, Math.round((e.getTime() - s.getTime()) / DAY_MS))
    };
  }
  const interval = Router.resolveInterval({ days: defaultDays, now });
  return {
    since: interval.from,
    until: interval.to,
    from: interval.from,
    to: interval.to,
    labelEn: `Last ${defaultDays} days`,
    labelAr: `آخر ${defaultDays} يوم`,
    daysSpan: defaultDays
  };
}

function buildUnitAppliedFilters(filters, marketLock, en) {
  const out = [];
  const f = filters || {};
  const mkt = f.market || marketLock;
  if (mkt === "resale") out.push(en ? "Market: Resale" : "السوق: ريسيل");
  else if (mkt === "primary") out.push(en ? "Market: Primary" : "السوق: برايمري");
  if (f.listing_type === "sale") out.push(en ? "Type: Sale" : "الغرض: بيع");
  else if (f.listing_type === "rent") out.push(en ? "Type: Rent" : "الغرض: إيجار");
  if (Array.isArray(f.property_types) && f.property_types.length) out.push(f.property_types.join("/"));
  if (Array.isArray(f.places) && f.places.length) out.push(f.places.map((p) => p.key).join(", "));
  else if (f.area_scope?.names?.length || (Array.isArray(f.place_terms) && f.place_terms.length)) out.push([...(f.area_scope?.names || []), ...(f.place_terms || [])].join(", "));
  if (f.price_max != null) out.push(en ? `Price <= ${f.price_max}` : `السعر <= ${f.price_max}`);
  if (f.price_min != null) out.push(en ? `Price >= ${f.price_min}` : `السعر >= ${f.price_min}`);
  if (f.bedrooms_min != null) out.push(en ? `${f.bedrooms_min}+ beds` : `${f.bedrooms_min}+ غرف`);
  if (f.sort) out.push(en ? `Sort: ${f.sort}` : `الترتيب: ${f.sort}`);
  return out;
}

/** The understood filters as data (the app's "why it matches" chips); null = not asked. */
function structuredUnitFilters(filters) {
  const f = filters || {};
  const n = (v) => (v == null ? null : v);
  return {
    bedrooms: { min: n(f.bedrooms_min), max: n(f.bedrooms_max) },
    propertyTypes: Array.isArray(f.property_types) ? f.property_types : [],
    finishing: Array.isArray(f.finishing) ? f.finishing : [],
    places: Array.isArray(f.places) && f.places.length ? f.places.map((p) => p.key) : Array.isArray(f.place_terms) ? f.place_terms : [],
    price: { min: n(f.price_min), max: n(f.price_max) },
    delivery: { ready: typeof f.delivery_ready === "boolean" ? f.delivery_ready : null, byYear: n(f.delivery_by_year) }
  };
}

function flexBrokerRegex(rawBroker) {
  const clean = String(rawBroker || "").replace(/[\u0640\u064b-\u065f]/g, "").trim();
  if (!clean) return null;
  const body = [...clean].map((ch) => {
    if (/[اأإآ]/.test(ch)) return "[اأإآ]";
    if (/[هة]/.test(ch)) return "[هة]";
    if (/[يى]/.test(ch)) return "[يى]";
    return ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }).join("");
  return new RegExp(body, "i");
}

function buildDisambiguateResponse({ queryText, rawBroker, matches, en, sameAction = false }) {
  const re = flexBrokerRegex(rawBroker);
  const replaceBroker = (fullName) => (re && re.test(queryText) ? queryText.replace(re, fullName) : `${queryText} ${fullName}`.trim());
  return {
    intent: "disambiguate",
    ...(sameAction ? {
      awaitingSelection: true,
      choices: matches.slice(0, 6).map((b) => ({ id: `broker:${b.id}`, label: b.name }))
    } : {}),
    headline: en ? `Which "${rawBroker}" did you mean?` : `تقصد أنهي "${rawBroker}"؟`,
    windowLabel: en ? "Choose team member" : "اختر البروكر",
    cards: [
      {
        kind: "disambiguate",
        prompt: rawBroker,
        options: matches.slice(0, 6).map((b) => ({
          id: b.id,
          label: b.name,
          query: replaceBroker(b.name)
        }))
      }
    ],
    actions: [],
    links: [],
    aiUsed: false
  };
}

/** A name nobody has: buttons for the closest real names among the people the asker may name, or null. */
function didYouMean({ people, raw, queryText, en, sameAction }) {
  const near = Router.closestNames(people, raw);
  return near.length ? {
    ...buildDisambiguateResponse({ queryText, rawBroker: raw, matches: near, en, sameAction }),
    headline: en ? `No one called "${raw}". Did you mean?` : `مفيش حد بالاسم "${raw}". تقصد مين؟`
  } : null;
}

/** The window right before `range`, for metric deltas: whole calendar months before whole months, else equal length. */
function prevRange(range) {
  const [first, next] = [range.since, range.until].map((date) => toCairoLocal(date).match(/^(\d{4})-(\d{2})-01T00:00$/));
  if (first && next) {
    const months = (next[1] - first[1]) * 12 + (next[2] - first[2]);
    const since = cairoMidnight(new Date(Date.UTC(first[1], first[2] - 1 - months)).toISOString().slice(0, 10));
    return { since, until: range.since };
  }
  const span = range.until.getTime() - range.since.getTime();
  return { since: new Date(range.since.getTime() - span), until: new Date(range.since.getTime()) };
}

// Days as people say them: "1 – 30 نوفمبر", with the year only when it is not this one.
function dayRange(since, lastInstant, en) {
  const parts = (date) => Object.fromEntries(new Intl.DateTimeFormat(en ? "en-GB" : "ar-EG-u-nu-latn", { timeZone: "Africa/Cairo", day: "numeric", month: "long", year: "numeric" })
    .formatToParts(date).map((p) => [p.type, p.value]));
  const thisYear = parts(new Date()).year;
  const [a, b] = [parts(since), parts(lastInstant)];
  const monthYear = (p) => (p.year === thisYear ? p.month : `${p.month} ${p.year}`);
  if (a.month === b.month && a.year === b.year) return `${a.day === b.day ? a.day : `${a.day} – ${b.day}`} ${monthYear(b)}`;
  return `${a.day} ${monthYear(a)} – ${b.day} ${monthYear(b)}`;
}

function answerDates(period, en) {
  const from = toCairoLocal(period.since);
  const to = toCairoLocal(period.until);
  // A window that starts or ends on a day boundary is read in days; only a few-hours window needs the clock.
  return from.endsWith("T00:00") || to.endsWith("T00:00")
    // One day is written once, not as a range from itself to itself.
    ? dayRange(period.since, new Date(period.until.getTime() - 1), en)
    : `${from.replace("T", " ")} – ${to.replace("T", " ")}`;
}

function comparisonDates(period, en) {
  return `${en ? "Compared with" : "مقارنة بـ"} ${answerDates(period, en)}`;
}

/** Adds `delta` (now - before) and `deltaGood` (false when it moved the wrong way; `lowerBetter` flips it). */
function withDelta(item, now, before, lowerBetter = false) {
  if (typeof now !== "number" || typeof before !== "number") return item;
  const delta = now - before;
  return { ...item, delta, deltaGood: lowerBetter ? delta <= 0 : delta >= 0 };
}

/** Every bar_breakdown gets a text summary (accessibility + share). */
function withSummaries(r, en) {
  if (!r?.cards) return r;
  return { ...r, cards: r.cards.map((c) => (c.kind === "bar_breakdown" && !c.summary ? { ...c, summary: Charts.barSummary(c.title, c.rows, en) } : c)) };
}

/** Which money question this is (normalized text): what I was paid, what was collected, what the company or the brokers got, cash not handed over. */
function readMoneyQuestion(text) {
  const t = text.replace(/[؟?]+$/, "").trim().replace(/\s+(?:الشهر ده|this month)$/, "");
  if (/^(?:(?:كام |فيه كام )?فلوس (?:لسه )?مع (?:ال)?(?:وسطا|وسطاء|بروكرز|سيلز)|(?:how much )?(?:client )?cash (?:is )?(?:still )?with (?:the )?brokers)$/.test(t)) return "cash";
  if (/^(?:(?:ال)?(?:بروكرز|بروكر|وسطاء|فريق|تيم|موظفين|سيلز) (?:اخدوا|اخدو|اخدت|اخد|قبضوا|قبضو|قبض) كام|how much (?:did|have) (?:the )?(?:brokers|team|staff|employees) (?:get|got|been paid|receive|received)|how much (?:was|were) (?:the )?(?:brokers|team|staff|employees) paid)$/.test(t)) return "brokers";
  if (/^(?:(?:ال)?(?:شركه|مكتب) (?:اخدت|اخد|حصلت|دخلها) كام|how much (?:did|has) (?:the )?(?:company|agency) (?:get|got|receive|received))$/.test(t)) return "company";
  if (/^(?:how much was i paid|اتدفع ?لي كام)$/.test(t)) return "me";
  if (/^(?:how much did (?:i|we) collect|حصلنا كام)$/.test(t)) return "collected";
  return null;
}

/**
 * "Which clients want X" (crm_client_matches): the open leads' saved requests (the Requests screen's data), scoped like the lead list.
 * With a unit code: the clients whose request fits that unit. Otherwise a request counts when it names every kind / place / sale-or-rent
 * the question names (bedroom and price ranges must overlap; an empty request range matches). Never returns phones.
 */
function brokerBars(items, en) {
  const held = new Map();
  for (const i of items) held.set(i.brokerName || (en ? "Unassigned" : "من غير بروكر"), (held.get(i.brokerName || (en ? "Unassigned" : "من غير بروكر")) || 0) + 1);
  return held.size < 2 ? [] : [{ kind: "bar_breakdown", title: en ? "By broker" : "حسب البروكر", rows: [...held].sort((a, b) => b[1] - a[1]).map(([label, count]) => ({ key: label, label, count })) }];
}

/** Another wording of a guide question, as that question. A named person, client or area must be real, so that
 * "show leads" or "resale deals" are never read as someone called "show" or a place called "resale". */
async function guideWording(pool, actor, text) {
  for (const { question, slots } of SearchQuestions.readings(text)) {
    if (slots.area) {
      const found = Places.findPlaces(slots.area); // the whole slot must be a place
      if (!found.places.length || found.rest) continue;
    }
    if (slots.name) {
      const { rows } = await pool.query("SELECT id, name FROM brokers WHERE agency_id = $1 AND is_active", [actor.agency_id]);
      if (!Router.findMatchingBrokers(rows, slots.name).length) continue;
    }
    if (slots.client && !(await Leads.findByName(pool, actor, slots.client)).length) continue;
    return question;
  }
  return text;
}

module.exports = { allowsFeature, hasMultiBrokerScope, unitDto, resolveRange, buildUnitAppliedFilters, structuredUnitFilters, buildDisambiguateResponse, didYouMean, prevRange, dayRange, answerDates, comparisonDates, withDelta, withSummaries, readMoneyQuestion, brokerBars, guideWording };
