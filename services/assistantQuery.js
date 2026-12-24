// services/assistantQuery.js — Orchestrates POST /api/v1/assistant/query: deterministic zero-credit CRM/Resale
// execution first, falling back to Gemini Primary/Q&A only when needed, strictly scoped by agency_id, role & workspace.
"use strict";

const Router = require("../domain/assistantRouter");
const HelperQuestions = require("../domain/helperQuestions");
const HelperAnswers = require("./helperAnswers");
const Viewings = require("./viewings");
const { cairoDay, cairoMidnight, stageLabel, toCairoLocal } = require("../domain/leadStages");
const Stages = require("../domain/leadStages");
const Card = require("../domain/leadCard");
const Authz = require("../lib/authz");
const Segments = require("../domain/segments");
const Vis = require("../lib/visibility");
const Dash = require("./dashboards");
const Deals = require("./deals");
const DealCounted = require("../lib/dealCounted");
const Evidence = require("./assistantEvidence");
const Leads = require("./leads");
const LeadRules = require("./leadRules");
const Commissions = require("./commissions");
const LeadSources = require("./leadSources");
const WinLoss = require("./winLoss");
const Intake = require("./leadIntake");
const Leases = require("./leases");
const Search = require("./search");
const Assistant = require("./assistant");
const ProjectSearch = require("./projectSearch");
const AnswerLine = require("../domain/projectAnswerLine");
const Storage = require("../lib/supabase");
const SearchLink = require("../domain/searchLink");
const ViewGuard = require("../lib/viewGuard");
const { formatInterpretation } = require("../lib/search");

const Suggest = require("../domain/assistantSuggestions");
const Charts = require("../domain/assistantCharts");
const Q = require("../domain/searchQuery");
const Franco = require("../domain/franco");
const SearchQuestions = require("../domain/searchQuestions");
const Places = require("../domain/places");
const isManagerOrOwner = (b) => Authz.isManager(b);
const isTeamLead = (b) => Authz.isTeamLead(b);
const langOf = (b) => (b?.preferred_lang === "en" ? "en" : "ar");

function allowsFeature(actor, feature) {
  return !actor?.workspace || Segments.allows(actor.workspace, feature);
}

function hasMultiBrokerScope(actor) {
  return allowsFeature(actor, "seeAll");
}

function unitDto(r, brokerId, photoOf, thumbOf) {
  const { unitView } = require("../api/units");
  return {
    ...unitView(r),
    mine: r.broker_id === brokerId,
    photo: photoOf.get(r.id) || null,
    thumb: thumbOf.get(r.id) || null
  };
}

async function recommendedForAgency(pool, actor, excludeIds = new Set()) {
  const { brokers } = await LeadRules.routingList(pool, actor.agency_id);
  const nowMs = Date.now();
  const teamScoped = isTeamLead(actor) && !isManagerOrOwner(actor)
    ? brokers.filter((b) => b.id === actor.id || b.team_lead_id === actor.id)
    : brokers;
  const available = teamScoped.filter((b) => !b.away_until || new Date(b.away_until).getTime() <= nowMs);
  const fresh = excludeIds.size ? available.filter((b) => !excludeIds.has(b.id)) : available;
  return (fresh.length ? fresh : available)
    .sort((a, b) => Number(a.open_leads || 0) - Number(b.open_leads || 0) || a.name.localeCompare(b.name))
    .slice(0, 5)
    .map((b) => ({ id: b.id, name: b.name, open: Number(b.open_leads || 0) }));
}

/** Last automatic Telegram reminder/nudge sent to the broker about this lead: the newest of the stamps the reminder jobs leave on the lead. */
function lastAutoReminderAt(r) {
  const t = [r.follow_up_reminded_at, r.nudged_at, r.interest_nudged_at, r.post_viewing_nudged_at, r.link_silence_nudged_at, r.sla_warning_sent_at]
    .filter(Boolean)
    .map((d) => new Date(d).getTime());
  return t.length ? new Date(Math.max(...t)).toISOString() : null;
}

/** Discipline rows with the id and whether this viewer may nudge that broker (POST /brokers/:id/nudge: managers any, a team lead their team). */
async function withNudgeFlags(pool, actor, rows) {
  const mgr = isManagerOrOwner(actor);
  const lead = !mgr && isTeamLead(actor);
  const mine = lead
    ? new Set((await pool.query("SELECT id FROM brokers WHERE agency_id = $1 AND team_lead_id = $2", [actor.agency_id, actor.id])).rows.map((r) => r.id))
    : new Set();
  return rows.map((b) => ({ ...b, brokerId: b.id, canNudgeBroker: b.id !== actor.id && (mgr || mine.has(b.id)) }));
}

async function runCrmLeads(pool, actor, queueHint, en, urgencyNow = null, ownOnly = false) {
  const queue = queueHint || "waiting-over-1h";
  const { rows, total } = await Leads.listLeads(pool, actor, { queue, ...(ownOnly ? { brokerId: actor.id } : {}), limit: 5, oldestFirst: Boolean(urgencyNow) }, urgencyNow ? { now: urgencyNow } : undefined);
  const canAssign = !ownOnly && (isManagerOrOwner(actor) || isTeamLead(actor)) && allowsFeature(actor, "assignLeads");
  const canNudge = !ownOnly && (isManagerOrOwner(actor) || isTeamLead(actor)) && hasMultiBrokerScope(actor);
  const stuckHolders = new Set(rows.map((r) => r.assigned_broker_id).filter(Boolean));
  // Who holds the queue: a bar per broker when a manager or team lead sees more than one.
  const split = canNudge && queue !== "unassigned" ? await Leads.queueByBroker(pool, actor, { queue }, urgencyNow ? { now: urgencyNow } : undefined) : null;
  // Reassign chips only fit leads nobody owns; assigned queues get "ask for update" / "open lead".
  const recommendedBrokers = canAssign && queue === "unassigned" ? await recommendedForAgency(pool, actor, stuckHolders) : [];
  const labelMap = {
    "waiting-over-1h": en ? "Leads waiting > 1h" : "ليدز مستنيين أكتر من ساعة",
    unassigned: en ? "Unassigned leads" : "ليدز من غير بروكر",
    overdue: en ? "Overdue follow-ups" : "متابعات متأخرة",
    "delayed-first-contact": en ? "Waiting over 24h for first contact" : "مفيش تواصل من أكتر من ٢٤ ساعة",
    uncontacted: en ? "Uncontacted leads" : "ليدز من غير تواصل"
  };
  return {
    intent: "crm_leads",
    headline: `${labelMap[queue] || labelMap["waiting-over-1h"]} · ${total}`,
    windowLabel: en ? "Live queue" : "القائمة الحالية",
    cards: [
      {
        kind: "stuck_leads",
        ...(urgencyNow ? { title: labelMap[queue] } : {}),
        queue,
        total,
        recommendedBrokers,
        canAssign,
        canNudge,
        items: rows.map((l) => ({
          ref: `L-${String(l.ref).padStart(4, "0")}`,
          name: l.name || null,
          stage: l.stage,
          version: Number(l.version || 1),
          assignee: l.assignee_name || null,
          assigneeId: l.assigned_broker_id || null,
          createdAt: l.created_at ? new Date(l.created_at).toISOString() : null,
          // How long they have waited, shown on the row.
          attentionSince: queue === "overdue" ? l.next_follow_up_at : l.created_at,
          lastAutoReminderAt: lastAutoReminderAt(l)
        }))
      },
      ...(split && split.byBroker.length > 1
        ? [{ kind: "bar_breakdown", title: en ? "By broker" : "حسب البروكر", rows: split.byBroker.slice(0, 8).map((b) => ({ key: String(b.id), label: b.name, count: b.count, link: { screen: "LeadsList", params: { queue, broker: String(b.id), label: `${labelMap[queue] || queue} · ${b.name}` } } })) }]
        : [])
    ],
    actions: [],
    links: total > 0 ? [{ label: en ? "View all leads" : "عرض كل الليدز", screen: "LeadsList", params: { queue, ...(ownOnly ? { broker: actor.id } : {}), label: labelMap[queue] || queue } }] : [],
    aiUsed: false
  };
}

const DAY_MS = 24 * 3600 * 1000;

/** Link params that keep an answer's dates on the screen it opens. */
const dates = (range) => ({ from: range.since.toISOString(), to: range.until.toISOString() });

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
  else if (Array.isArray(f.place_terms) && f.place_terms.length) out.push(f.place_terms.join(", "));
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
// A number after a Latin name reads backwards in Arabic ("Referral · 1" shows as "1 · Referral"); the mark keeps the order.
const rtlSafe = (text) => String(text).replace(/([A-Za-z][A-Za-z .'-]*)(?= · \d)/g, "$1\u200F");
// Lead sources are stored in English; Arabic answers name them as the Sources screen does.
const sourceName = (source, en) => (!en && require("../domain/leadStages").SOURCES.find(([key]) => key === source)?.[1]) || source;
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

const PRICE_TYPE_RES = [
  ["apartment", /\bapartments?\b|شقه|شقة|شقق/i],
  ["i_villa", /\bi[\s-]?villas?\b|(?:اي|آي)\s*فيلا/i],
  ["twin_villa", /\btwin\s*(?:houses?|villas?)\b|توين\s*(?:هاوس|فيلا)/i],
  ["villa", /\bvillas?\b|فيلا|فيلات/i],
  ["duplex", /\bduplex(?:es)?\b|دوبلكس/i],
  ["penthouse", /\bpenthouses?\b|بنتهاوس/i],
  ["townhouse", /\btownhouses?\b|تاون\s*هاوس/i],
  ["chalet", /\bchalets?\b|شاليه|شاليهات/i],
  ["studio", /\bstudios?\b|استوديو|ستوديو/i],
  ["office", /\boffices?\b|مكتب|مكاتب/i],
  ["shop", /\bshops?\b|محل|محلات/i],
  ["clinic", /\bclinics?\b|عياده|عيادة|عيادات/i],
  ["commercial", /\bcommercial\b|تجاري|وحدة تجارية/i],
  ["land", /\bland\b|ارض|أرض|اراضي/i],
  ["triplex", /\btriplex(?:es)?\b|تريبلكس/i],
  ["sky_loft", /\bsky\s*lofts?\b|سكاي\s*لوفت/i],
  ["basement", /\bbasements?\b|بدروم/i],
  ["maisonette", /\bmaisonettes?\b|مازونيت/i],
  ["roof", /\broofs?\b|روف/i],
];

/** "prices in <area>": histogram + median by unit type and compound/area for active EGP sale/rent units. */
async function runPrices(pool, actor, routeInfo, en, budget = null, rawText = "") {
  const place = String(routeInfo.areaQuery || "")
    .replace(/^(?:(?:sale|rent|for|units?|apartments?|villas?|duplex(?:es)?|penthouses?|townhouses?|twin(?:\s*(?:house|villa)s?)?|i[\s-]?villas?|chalets?|studios?|offices?|shops?|clinics?|commercial|land|triplex(?:es)?|sky\s*lofts?|basements?|maisonettes?|roofs?|الوحدات|(?:ال)?شقق|(?:ال)?شقة|(?:ال)?فيلات|(?:ال)?فيلا|(?:ال)?دوبلكس|(?:ال)?بنتهاوس|(?:ال)?تاون\s*هاوس|(?:ال)?توين\s*(?:هاوس|فيلا)|(?:ال)?(?:اي|آي)\s*فيلا|(?:ال)?شاليهات|(?:ال)?شاليه|(?:ال)?استوديو|(?:ال)?ستوديو|(?:ال)?مكاتب|(?:ال)?مكتب|(?:ال)?محلات|(?:ال)?محل|(?:ال)?عيادات|(?:ال)?عيادة|(?:ال)?تجاري|(?:ال)?اراضي|(?:ال)?ارض|(?:ال)?تريبلكس|(?:ال)?روف|(?:ال)?بدروم|(?:ال)?مازونيت|(?:ال)?سكاي\s*لوفت|البيع|الايجار|للبيع|للايجار)\s+)+/i, "")
    .trim();
  const byArea = await require("./areaSearch").scope(pool, [place]).catch(() => null);
  const areas = byArea?.scope?.areas || [];
  const subzones = byArea?.scope?.subzones || [];
  const mp = await pool.query(
    `SELECT name_en, name_ar FROM map_places
      WHERE approved AND (lower(name_en) = lower($1)
        OR replace(replace(replace(replace(name_ar,'أ','ا'),'إ','ا'),'آ','ا'),'ة','ه') = $1
        OR $1 = ANY(aliases)) LIMIT 3`,
    [place]
  ).catch(() => ({ rows: [] }));
  const patterns = [...new Set([
    place,
    ...mp.rows.flatMap((r) => [r.name_en?.replace(/\s+Compound$/i, ""), r.name_ar]),
  ].filter(Boolean).map((p) => `%${p.replace(/[%_\\]/g, "")}%`))];
  const wantRent = /\brent\b|ايجار|إيجار/i.test(rawText);
  const wantSale = /\bsale\b|بيع/i.test(rawText);
  const types = wantRent && !wantSale ? ["rent"] : wantSale && !wantRent ? ["sale"] : ["sale", "rent"];
  const unitType = PRICE_TYPE_RES.find(([, re]) => re.test(rawText))?.[0] || null;
  const { TYPE_LABELS } = require("../domain/describe");
  const typeWord = unitType ? (TYPE_LABELS[unitType]?.[en ? 1 : 0] || unitType) : null;
  const args = [actor.agency_id, patterns, types];
  const typeCond = unitType ? ` AND property_type = $${args.push(unitType)}` : "";
  const textMatch = "(compound ILIKE ANY($2::text[]) OR district ILIKE ANY($2::text[]) OR city ILIKE ANY($2::text[]))";
  const areaCond = areas.length || subzones.length
    ? `(area_id = ANY($${args.push(areas)}::uuid[]) OR subzone_id = ANY($${args.push(subzones)}::uuid[]) OR ${textMatch})`
    : textMatch;
  const { rows } = await pool.query(
    `SELECT code, price_value, area_value, listing_type, property_type, confirmed_at, updated_at, created_at,
            COALESCE(NULLIF(compound, ''), NULLIF(district, '')) AS subplace
       FROM listings
      WHERE ${Vis.units("listings")} AND agency_id = $1 AND market = 'resale' AND status = 'active' AND listing_type = ANY($3::text[]) AND price_value > 0
        AND coalesce(details->>'currency', 'EGP') = 'EGP'${typeCond}
        AND ${areaCond} LIMIT 2000`,
    args
  );
  const cutoff = Date.now() - 90 * 86400 * 1000;
  const medOf = (nums) => {
    const s = nums.slice().sort((a, b) => a - b);
    return s.length ? s[Math.floor((s.length - 1) / 2)] : null;
  };
  const cleanPriceRows = (list, lt) => {
    const fresh = list.filter((r) => {
      const ts = r.confirmed_at || r.updated_at || r.created_at;
      return !ts || new Date(ts).getTime() >= cutoff;
    });
    const useFresh = fresh.length >= 3;
    const working = useFresh ? fresh : list;
    const staleCount = useFresh ? list.length - fresh.length : 0;
    const includesStale = !useFresh && list.length > fresh.length;
    if (working.length < 4) return { rows: working, outliers: [], staleCount, includesStale };

    const allPrices = working.map((r) => Number(r.price_value)).filter((x) => x > 0);
    const allM2 = working.filter((r) => Number(r.area_value) >= 20).map((r) => Number(r.price_value) / Number(r.area_value));
    const overallPriceMed = medOf(allPrices);
    const overallM2Med = allM2.length >= 3 ? medOf(allM2) : null;
    const byType = new Map();
    for (const r of working) {
      const t = String(r.property_type || "");
      if (!byType.has(t)) byType.set(t, []);
      byType.get(t).push(r);
    }
    const kept = [];
    const outliers = [];
    for (const r of working) {
      const group = byType.get(String(r.property_type || "")) || [];
      let val = Number(r.price_value);
      let refMed = null;
      if (lt === "sale") {
        const typeM2 = group.filter((x) => Number(x.area_value) >= 20).map((x) => Number(x.price_value) / Number(x.area_value));
        if (Number(r.area_value) >= 20 && (typeM2.length >= 3 || overallM2Med)) {
          val = Number(r.price_value) / Number(r.area_value);
          refMed = typeM2.length >= 3 ? medOf(typeM2) : overallM2Med;
        } else {
          const typePrices = group.map((x) => Number(x.price_value)).filter((x) => x > 0);
          refMed = typePrices.length >= 3 ? medOf(typePrices) : overallPriceMed;
        }
      } else {
        const typePrices = group.map((x) => Number(x.price_value)).filter((x) => x > 0);
        refMed = typePrices.length >= 3 ? medOf(typePrices) : overallPriceMed;
      }
      if (refMed && (val < refMed / 3 || val > refMed * 3)) outliers.push(r);
      else kept.push(r);
    }
    if (kept.length >= 3) return { rows: kept, outliers, staleCount, includesStale };
    return { rows: working, outliers: [], staleCount, includesStale };
  };
  const qMoney = (val, isEn) => val >= 1e6
    ? `${+(val / 1e6).toFixed(1)} ${isEn ? "million" : "مليون"}`
    : `${Math.round(val / 1e3)} ${isEn ? "k" : "الف"}`;
  const enrichPriceCard = (card, clean, lt) => {
    if (!card) return null;
    const modeWord = lt === "sale" ? (en ? "for sale" : "للبيع") : (en ? "for rent" : "للإيجار");
    const baseQ = en ? `${typeWord ? `${typeWord} ` : ""}${modeWord} in ${place}` : `${typeWord ? `${typeWord} ` : ""}${modeWord} في ${place}`;
    const bins = card.bins.map((b, i) => {
      if (!b.count) return b;
      const q = card.bins.length === 1
        ? baseQ
        : i === 0
          ? (en ? `${baseQ} under ${qMoney(b.to, true)}` : `${baseQ} تحت ${qMoney(b.to, false)}`)
          : i === card.bins.length - 1
            ? (en ? `${baseQ} above ${qMoney(b.from, true)}` : `${baseQ} فوق ${qMoney(b.from, false)}`)
            : (en ? `${baseQ} from ${qMoney(b.from, true)} to ${qMoney(b.to, true)}` : `${baseQ} من ${qMoney(b.from, false)} ل ${qMoney(b.to, false)}`);
      return { ...b, link: { screen: "Search", params: { q } } };
    });
    const { outliers, staleCount, includesStale } = clean;
    let note;
    let noteLink;
    if (outliers.length > 0) {
      const codes = outliers.slice(0, 3).map((r) => r.code).filter(Boolean).join(en ? ", " : "، ");
      note = en
        ? `Excluded ${outliers.length} unusual-price unit(s)${codes ? ` (${codes})` : ""}${staleCount ? ` and ${staleCount} older (90d+) unit(s)` : ""}`
        : `استبعدنا ${outliers.length} وحدة بسعر غير معتاد${codes ? ` (${codes})` : ""}${staleCount ? ` و${staleCount} وحدة قديمة (+90 يوم)` : ""}`;
      if (outliers[0]?.code) noteLink = { label: en ? `Review ${outliers[0].code}` : `راجع ${outliers[0].code}`, screen: "Search", params: { q: outliers[0].code } };
    } else if (staleCount > 0) {
      note = en ? `Excluded ${staleCount} unit(s) not updated in 90+ days` : `استبعدنا ${staleCount} وحدة متحدثتش من أكتر من 90 يوم`;
      noteLink = { label: en ? "Review stale units" : "راجع الوحدات القديمة", screen: "Search", params: { q: en ? "stale units" : "الوحدات اللي متحدثتش" } };
    } else if (includesStale) {
      note = en ? "Includes older units (90d+) — confirm prices" : "شامل وحدات قديمة (+90 يوم) محتاجة تأكيد سعر";
      noteLink = { label: en ? "Review stale units" : "راجع الوحدات القديمة", screen: "Search", params: { q: en ? "stale units" : "الوحدات اللي متحدثتش" } };
    }
    return { ...card, listingType: lt, bins, ...(note ? { note } : {}), ...(noteLink ? { noteLink } : {}) };
  };

  const sale = rows.filter((r) => r.listing_type === "sale");
  const rent = rows.filter((r) => r.listing_type === "rent");
  const saleClean = cleanPriceRows(sale, "sale");
  const rentClean = cleanPriceRows(rent, "rent");
  const scopeLabel = typeWord ? `${typeWord} ` : "";
  const typed = String(rawText).replace(/[؟?!.,]+/g, " ").trim().split(/\s+/);
  const size = place.split(/\s+/).length;
  const at = typed.findIndex((_, i) => Router.normalize(typed.slice(i, i + size).join(" ")) === Router.normalize(place));
  const shownPlace = at < 0 ? place : typed.slice(at, at + size).join(" ");
  const saleRaw = Charts.priceRangeCard({ title: en ? `${scopeLabel}Sale prices in ${shownPlace}` : `أسعار بيع ${scopeLabel}في ${shownPlace}`, place, prices: saleClean.rows.map((r) => r.price_value), budget, en, link: { screen: "Prices", params: {} } });
  const rentRaw = Charts.priceRangeCard({ title: en ? `${scopeLabel}Rent prices in ${shownPlace}` : `أسعار إيجار ${scopeLabel}في ${shownPlace}`, place, prices: rentClean.rows.map((r) => r.price_value), en, link: { screen: "Prices", params: {} } });
  const saleCard = enrichPriceCard(saleRaw, saleClean, "sale");
  const rentCard = enrichPriceCard(rentRaw, rentClean, "rent");
  const shortPrice = (n) => n >= 1e6 ? `${(n / 1e6).toFixed(1).replace(/\.0$/, "")}${en ? "M" : " م"}` : n >= 1e3 ? `${Math.round(n / 1e3)}${en ? "K" : " ألف"}` : String(Math.round(n));
  const breakdown = (list, keyFn, title, queryFor, listingType) => {
    const map = new Map();
    for (const r of list) {
      const k = keyFn(r);
      if (!k) continue;
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(Number(r.price_value));
    }
    if (map.size < 2) return null;
    const grouped = [...map.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 6).map(([label, vals]) => {
      vals.sort((a, b) => a - b);
      const med = vals[Math.floor((vals.length - 1) / 2)];
      return { key: label, label, count: vals.length, valueLabel: `${shortPrice(med)} (${vals.length})`, link: { screen: "Search", params: { q: queryFor(label) } } };
    });
    return { kind: "bar_breakdown", title, listingType, rows: grouped };
  };
  const cardsFor = (list, lt) => {
    const modeWord = lt === "sale" ? (en ? "for sale" : "للبيع") : (en ? "for rent" : "للإيجار");
    const out = [];
    if (!unitType) {
      const tc = breakdown(
        list,
        (r) => TYPE_LABELS[String(r.property_type || "").toLowerCase()]?.[en ? 1 : 0] || r.property_type,
        en ? "Median by unit type" : "المتوسط حسب النوع",
        (label) => en ? `${label} ${modeWord} in ${place}` : `${label} ${modeWord} في ${place}`,
        lt
      );
      if (tc) out.push(tc);
    }
    const ac = breakdown(
      list,
      (r) => r.subplace,
      en ? "Median by compound / area" : "المتوسط حسب الكمبوند / المنطقة",
      (label) => {
        const prefix = typeWord ? `${typeWord} ${modeWord}` : modeWord;
        return en ? `${prefix} in ${label}` : `${prefix} في ${label}`;
      },
      lt
    );
    if (ac) out.push(ac);
    return out;
  };
  const cards = [
    ...(saleCard ? [saleCard, ...cardsFor(saleClean.rows, "sale")] : []),
    ...(rentCard ? [rentCard, ...cardsFor(rentClean.rows, "rent")] : []),
  ];
  const totalCount = (saleCard ? saleClean.rows.length : 0) + (rentCard ? rentClean.rows.length : 0);
  const headline = saleCard && rentCard
    ? (en ? `Prices in ${shownPlace} (${totalCount} units)` : `أسعار ${scopeLabel}في ${shownPlace} (${totalCount} وحدة)`)
    : (saleCard || rentCard)?.summary || (en ? `Not enough ${typeWord ? `${typeWord} ` : ""}units in ${place} to draw a price range (need 3+).` : `مفيش ${typeWord || "وحدات"} كفاية في ${place} نرسم منها نطاق الأسعار (محتاج 3 على الأقل).`);
  return {
    intent: "crm_prices",
    headline,
    windowLabel: saleCard && rentCard ? (en ? "Sale & rent · active EGP units" : "بيع وإيجار · وحدات متاحة") : (en ? "Active EGP units" : "وحدات متاحة"),
    cards,
    actions: [],
    links: [{ label: en ? "All area prices" : "جدول الأسعار", screen: "Prices", params: {} }],
    aiUsed: false
  };
}

/** "compare": the units of the last search (previousContext.unitCodes), side by side. Same visibility as unit search. */
async function runCompare(pool, actor, previousContext, routeInfo, en) {
  const codes = (Array.isArray(routeInfo.unitCodes) && routeInfo.unitCodes.length >= 2
    ? routeInfo.unitCodes
    : Array.isArray(previousContext?.unitCodes) ? previousContext.unitCodes : []).map(String).slice(0, routeInfo.count || 3);
  const { rows } = codes.length >= 2
    ? await pool.query(`SELECT l.* FROM listings l WHERE ${Vis.units("l")} AND l.agency_id = $1 AND l.code = ANY($2::text[])`, [actor.agency_id, codes])
    : { rows: [] };
  const units = codes.map((c) => rows.find((r) => r.code === c)).filter(Boolean);
  const card = Charts.compareCard({ units, en, link: { screen: "UnitsList", params: {} } });
  if (!card) {
    return {
      intent: "clarify",
      headline: en ? "Search for units first, then ask me to compare them." : "دور على وحدات الأول وبعدين اطلب مني أقارنهم.",
      windowLabel: en ? "Need units to compare" : "محتاج وحدات للمقارنة",
      cards: [],
      actions: [],
      links: [{ label: en ? "Units list" : "قائمة الوحدات", screen: "UnitsList", params: {} }],
      nextContext: null,
      aiUsed: false
    };
  }
  return {
    intent: "compare",
    headline: card.summary,
    windowLabel: en ? "Unit comparison" : "مقارنة الوحدات",
    cards: [card],
    actions: [],
    links: [{ label: en ? "Open all units" : "كل الوحدات", screen: "UnitsList", params: {} }],
    nextContext: { job: "find_units", unitCodes: units.map((u) => u.code) },
    aiUsed: false
  };
}

const isoRange = (range) => ({ from: range.since.toISOString(), to: range.until.toISOString() });

const PERIOD_ROUTES = new Set(["crm_team", "crm_broker", "crm_response_time", "crm_deals", "crm_win_loss", "crm_sources"]);

async function runDisciplineOrBroker(pool, actor, routeInfo, now, en, cleanText = "") {
  // "How many calls did I do": anyone sees their own numbers, nobody else's.
  // A plain broker naming themselves (any spelling) is a self question too.
  const selfNamed = routeInfo.route === "crm_broker" && !!routeInfo.brokerQuery && !isManagerOrOwner(actor) && !isTeamLead(actor) && Router.findMatchingBrokers([actor], routeInfo.brokerQuery).length > 0;
  const self = routeInfo.route === "crm_broker" && (routeInfo.self === true || selfNamed);
  if (!self && !isManagerOrOwner(actor) && !isTeamLead(actor)) {
    return {
      intent: "clarify",
      notForRole: true,
      headline: en ? "Team performance is limited to managers and team leads." : "تقارير أداء الفريق متاحة للمديرين وقادة الفرق بس.",
      windowLabel: en ? "Access scope" : "الصلاحيات",
      cards: [],
      actions: [],
      links: [{ label: en ? "My leads" : "الليدز بتوعي", screen: "LeadsList", params: {} }],
      aiUsed: false
    };
  }
  const { route, brokerQuery, teamQuery, windowInfo } = routeInfo;
  if (!self && !hasMultiBrokerScope(actor)) {
    const q = Router.normalize(brokerQuery || "");
    const selfMatch = route === "crm_broker" && q && Router.normalize(actor.name || "").includes(q);
    if (!selfMatch) {
      return {
        intent: "clarify",
        headline: en ? "Team performance reports require adding teammates to your workspace." : "تقارير أداء الفريق متاحة لما تضيف أعضاء للفريق.",
        windowLabel: en ? "Personal workspace" : "مساحة عمل فردية",
        cards: [],
        actions: [],
        links: [
          { label: en ? "My Stats" : "إحصائياتي", screen: "Dashboard", params: {} },
          { label: en ? "Plan" : "الباقة", screen: "Plan", params: {} }
        ],
        aiUsed: false
      };
    }
  }
  // A broker review with no time word is the all-time profile; with a time word it stays that window.
  const generalBrokerReview = route === "crm_broker" && !windowInfo && !routeInfo.leadsOf;
  const range = resolveRange(
    generalBrokerReview ? { since: new Date(0), until: Router.resolveInterval({ days: 1, now }).to, labelEn: "All time", labelAr: "كل الوقت" } : windowInfo,
    now,
    30
  );
  let targetTeamLeadId = isTeamLead(actor) ? actor.id : null;
  let teamLabel = null;
  if (route === "crm_team" && isTeamLead(actor) && !isManagerOrOwner(actor) && teamQuery) {
    const qTeam = Router.normalize(teamQuery);
    if (!Router.normalize(actor.name || "").includes(qTeam)) {
      return {
        intent: "clarify",
        headline: en ? "Team leads can view their own team's performance only." : "قائد الفريق يقدر يتابع أداء فريقه هو بس.",
        windowLabel: en ? range.labelEn : range.labelAr,
        cards: [],
        actions: [],
        links: [{ label: en ? "Team" : "الفريق", screen: "Team", params: {} }],
        aiUsed: false
      };
    }
  }
  if (route === "crm_team" && isManagerOrOwner(actor) && !isTeamLead(actor) && teamQuery) {
    const qTeam = Router.normalize(teamQuery);
    const { rows: tls } = await pool.query("SELECT id, name FROM brokers WHERE agency_id = $1 AND lower(role) = 'team_lead' AND is_active", [actor.agency_id]);
    const hit = tls.find((t) => Router.normalize(t.name).includes(qTeam)) || Router.findMatchingBrokers(tls, teamQuery)[0];
    if (!hit) {
      return {
        intent: "clarify",
        headline: en ? `Could not find a team lead matching "${teamQuery}".` : `ملقيناش قائد فريق بالاسم "${teamQuery}".`,
        windowLabel: en ? range.labelEn : range.labelAr,
        cards: [],
        actions: [],
        links: [{ label: en ? "Team" : "الفريق", screen: "Team", params: {} }],
        aiUsed: false
      };
    }
    targetTeamLeadId = hit.id;
    teamLabel = hit.name;
  }

  let scopedBrokerIds = null;
  if (targetTeamLeadId) {
    const { rows: mem } = await pool.query(
      "SELECT id FROM brokers WHERE agency_id = $1 AND (id = $2 OR team_lead_id = $2)",
      [actor.agency_id, targetTeamLeadId]
    );
    scopedBrokerIds = new Set(mem.map((r) => r.id));
  }

  // When a specific calendar window is asked (today / yesterday / this week / this month), compute exact Cairo range.
  const allRows = await Dash.brokerActivity(pool, actor.agency_id, { since: range.since, until: range.until });
  const board = allRows.filter((b) => (routeInfo.rankDeals || b.active !== false) && (!scopedBrokerIds || scopedBrokerIds.has(b.id)));
  const Discipline = require("../domain/discipline");
  const summary = Discipline.summarizeBoard(board);
  // Owner/manager, whole agency: the teams side by side, then the brokers, each tagged with their team.
  let teamsCard = null;
  let teamGroups = [];
  let withTeam = (rows) => rows;
  if (isManagerOrOwner(actor) && !targetTeamLeadId && (route === "crm_team" || route === "crm_discipline")) {
    const { rows: people } = await pool.query("SELECT id, name, role, team_lead_id FROM brokers WHERE agency_id = $1 AND is_active", [actor.agency_id]);
    const leadOf = new Map(people.map((p) => [p.id, p.team_lead_id]));
    const teams = people.filter((p) => String(p.role).toLowerCase() === "team_lead");
    teamGroups = teams.map((lead) => ({ lead, members: board.filter((b) => b.id === lead.id || leadOf.get(b.id) === lead.id) }));
    const bars = teamGroups.map(({ lead, members }) => {
      const updates = members.reduce((n, b) => n + Number(b.updates || 0), 0);
      const lagging = members.filter((b) => b.discipline === "lagging" || b.discipline === "silent").length;
      return { key: String(lead.id), label: lead.name, count: updates, value: 0, valueLabel: `${updates} ${en ? "updates" : "تحديث"} · ${lagging} ${en ? "lagging" : "متأخر"}` };
    });
    if (bars.length) teamsCard = { kind: "bar_breakdown", title: en ? "Teams by app updates" : "الفرق بالتحديث", rows: bars, link: { screen: "Team", params: {} } };
    const leadName = new Map(teams.map((t) => [t.id, t.name]));
    withTeam = (rows) => rows.map((b) => {
      const name = leadName.get(leadOf.get(b.id));
      const teamLabel = leadName.has(b.id) ? (en ? "Team lead" : "قائد فريق") : name && (en ? `${name}'s team` : `فريق ${name}`);
      return teamLabel ? { ...b, teamLabel } : b;
    });
  }

  if (route === "crm_team") {
    let weekly = null;
    let signedDeals = null;
    if (routeInfo.rankDeals) {
      const firstWeek = cairoDay(Dash.weekStart(range.since));
      const lastWeek = cairoDay(Dash.weekStart(new Date(range.until.getTime() - 1)));
      const weeks = new Map();
      for (let week = firstWeek; week <= lastWeek; week = Router.addCairoDaysYmd(week, 7)) weeks.set(week, 0);
      const { rows } = await pool.query(
        `SELECT closing_broker_id, ${Dash.weekBucket(DealCounted.countedAt("d"))} AS week,
                count(*)::int AS deals, coalesce(sum(price), 0) AS value, coalesce(sum(commission_total), 0) AS commission
           FROM deals d LEFT JOIN leads l ON l.id = d.lead_id AND l.agency_id = d.agency_id
          WHERE d.agency_id = $1 AND ${Vis.leads("l")} AND ${DealCounted.countedIn("d", "$2", "$3")}
            AND ($4::uuid[] IS NULL OR closing_broker_id = ANY($4::uuid[]))
          GROUP BY 1, 2`,
        [actor.agency_id, range.since.toISOString(), range.until.toISOString(), scopedBrokerIds ? [...scopedBrokerIds] : null]
      );
      signedDeals = { count: 0, commission: 0 };
      const totals = new Map();
      for (const row of rows) {
        const total = totals.get(row.closing_broker_id) || { deals: 0, value: 0 };
        total.deals += row.deals;
        total.value += Number(row.value);
        totals.set(row.closing_broker_id, total);
        signedDeals.count += row.deals;
        signedDeals.commission += Number(row.commission);
        weeks.set(row.week, (weeks.get(row.week) || 0) + row.deals);
      }
      for (const broker of board) Object.assign(broker, totals.get(broker.id) || { deals: 0, value: 0 });
      weekly = Charts.trendCard({
        title: en ? "Closed deals by week" : "الصفقات المقفولة كل أسبوع",
        points: [...weeks].map(([label, value]) => ({ label, value })),
        en,
        link: { screen: "Dashboard", params: dates(range) }
      });
      if (weekly) {
        weekly.directionLabel = "";
        weekly.changePct = null;
        weekly.summary = `${weekly.title} · ${[...weeks.values()].join(" · ")}`;
      }
    }
    const agg = board.reduce(
      (s, b) => ({
        calls: s.calls + Number(b.calls || 0),
        viewings: s.viewings + Number(b.viewings || 0),
        updates: s.updates + Number(b.updates || 0),
        deals: s.deals + Number(b.deals || 0),
        leads: s.leads + Number(b.leads || 0)
      }),
      { calls: 0, viewings: 0, updates: 0, deals: 0, leads: 0 }
    );
    const ranked = board.filter((b) => b.active !== false || b.deals > 0).sort((a, b) => b.deals - a.deals || b.value - a.value);
    const leader = routeInfo.rankDeals && ranked[0];
    const dealCount = signedDeals?.count ?? agg.deals;
    const titlePrefix = teamLabel ? (en ? `${teamLabel}'s team` : `فريق ${teamLabel}`) : (en ? "Your team" : "فريقك");
    // "قارن الفرق": only the teams side by side, not one team's numbers.
    if (routeInfo.compareTeams && teamsCard) {
      // Same source as the recorded commission above: the deal's own total, by closing broker.
      const { rows: closed } = await pool.query(
        `SELECT closing_broker_id, count(*)::int AS deals, coalesce(sum(commission_total), 0) AS commission
           FROM deals d LEFT JOIN leads l ON l.id = d.lead_id AND l.agency_id = d.agency_id
          WHERE d.agency_id = $1 AND ${Vis.leads("l")} AND ${DealCounted.countedIn("d", "$2", "$3")}
          GROUP BY 1`,
        [actor.agency_id, range.since.toISOString(), range.until.toISOString()]
      );
      const byCloser = new Map(closed.map((r) => [r.closing_broker_id, r]));
      // Deal numbers open the deals behind them; the rest open the team.
      const dealsLink = { screen: "Deals", params: { ...dates(range), closedOnly: true } };
      const teamCard = (title, valueOf, unit = "", link = { screen: "Team", params: {} }) => ({
        kind: "bar_breakdown",
        title,
        rows: teamGroups
          .map(({ lead, members }) => {
            const count = members.reduce((n, b) => n + Number(valueOf(b) || 0), 0);
            return { key: String(lead.id), label: lead.name, count, valueLabel: `${count.toLocaleString("en-US")}${unit}` };
          })
          .sort((a, b) => b.count - a.count),
        link
      });
      const cards = [
        teamCard(en ? "Deals" : "الصفقات", (b) => byCloser.get(b.id)?.deals, "", dealsLink),
        teamCard(en ? "Recorded commission" : "العمولة المسجلة", (b) => byCloser.get(b.id)?.commission, en ? " EGP" : " ج.م", dealsLink),
        teamCard(en ? "Showings done" : "معاينات اتعملت", (b) => b.viewings),
        teamCard(en ? "Calls" : "المكالمات", (b) => b.calls),
        teamsCard
      ];
      return { intent: "crm_team", headline: en ? "Teams compared" : "مقارنة الفرق", windowLabel: en ? range.labelEn : range.labelAr, cards, actions: [], links: [{ label: en ? "Team" : "الفريق", screen: "Team", params: {} }], aiUsed: false };
    }
    return {
      intent: "crm_team",
      headline: leader?.deals > 0
        ? (en ? `${leader.name} leads with ${leader.deals} closed deals · ${dealCount} total` : `${leader.name} في المقدمة بـ ${leader.deals} صفقة · ${dealCount} إجمالي الصفقات`)
        : routeInfo.rankDeals
          ? (dealCount ? (en ? "No closing broker recorded for these deals" : "الصفقات دي من غير بروكر إغلاق مسجل") : (en ? "No closed deals in this period" : "مفيش صفقات مقفولة في الفترة دي"))
          : `${titlePrefix} · ${agg.calls} ${en ? "calls" : "مكالمة"} · ${agg.viewings} ${en ? "showings done" : "معاينة اتعملت"} · ${dealCount} ${en ? "deals" : "صفقة"}`,
      windowLabel: en ? range.labelEn : range.labelAr,
      cards: [
        {
          kind: "metric_row",
          items: [
            { label: en ? "Calls" : "مكالمات", value: agg.calls, evidence: { kind: "calls_made", ids: board.map((b) => b.id), ...isoRange(range) }, tone: "neutral" },
            { label: en ? "Showings done" : "معاينات اتعملت", value: agg.viewings, evidence: { kind: "showings_done", ids: board.map((b) => b.id), ...isoRange(range) }, tone: "neutral" },
            { label: en ? "App updates" : "تحديثات", value: agg.updates, tone: "ok" },
            { label: en ? "Deals" : "صفقات", value: dealCount, tone: dealCount ? "ok" : "neutral" },
            ...(signedDeals ? [{ label: en ? "Recorded commission" : "العمولة المسجلة", value: signedDeals.commission, unit: "EGP" }] : [])
          ]
        },
        ...(board.some((b) => Number(b.deals) > 0)
          ? [{
              kind: "bar_breakdown",
              title: en ? "Deals by broker" : "الصفقات لكل بروكر",
              rows: ranked.slice(0, 6).map((b) => ({
                key: String(b.id),
                label: b.name,
                count: Number(b.deals || 0),
                value: Number(b.value || 0),
                valueLabel: `${Number(b.deals || 0)} · ${Number(b.value || 0).toLocaleString("en-US")} ${en ? "EGP" : "ج.م"}`,
                ...(b.avatarUrl ? { avatarUrl: b.avatarUrl } : {})
              })),
              link: { screen: "Team", params: {} }
            }]
          : []),
        ...(weekly ? [weekly] : []),
        ...(routeInfo.rankDeals ? [] : [
          ...(teamsCard ? [teamsCard] : []),
          { kind: "broker_discipline", summary, rows: withTeam(await withNudgeFlags(pool, actor, board.slice(0, 8))) }
        ])
      ],
      actions: [],
      links: [{ label: en ? "Team" : "الفريق", screen: "Team", params: {} }],
      aiUsed: false
    };
  }

  if (route === "crm_broker") {
    const matches = self ? board.filter((b) => b.id === actor.id) : Router.pickBrokers(board, brokerQuery, routeInfo.selectedBroker);
    if (matches.length > 1) {
      return buildDisambiguateResponse({ queryText: cleanText || brokerQuery, rawBroker: brokerQuery, matches, en, sameAction: routeInfo.sameAction });
    }
    const match = matches[0] || null;
    if (!match) {
      return didYouMean({ people: board, raw: brokerQuery, queryText: cleanText || brokerQuery, en, sameAction: routeInfo.sameAction }) || {
        intent: "clarify",
        headline: en ? `Could not find a team member matching "${brokerQuery}".` : `ملقيناش حد في الفريق بالاسم "${brokerQuery}".`,
        windowLabel: en ? range.labelEn : range.labelAr,
        cards: [],
        actions: [],
        links: [{ label: en ? "Team" : "الفريق", screen: "Team", params: {} }],
        aiUsed: false
      };
    }
    if (routeInfo.leadsOf) {
      const { total } = await Leads.listLeads(pool, actor, { countOnly: true, brokerId: match.id }, { now });
      const title = en ? `${match.name}'s leads` : `ليدز ${match.name}`;
      return {
        intent: "crm_broker", headline: `${title} · ${total}`, windowLabel: en ? "All time" : "الكل", cards: [], actions: [],
        links: [{ label: `${title} · ${total}`, screen: "LeadsList", params: { broker: match.id } }], aiUsed: false
      };
    }
    const asked = Router.normalize(cleanText || "");
    const counted = !/\bhow many\b|(?:^|\s)كام\s/.test(asked) ? null
      : /\bcalls?\b|مكالم/.test(asked) ? { n: Number(match.calls || 0), en: "calls", ar: Number(match.calls) >= 3 && Number(match.calls) <= 10 ? "مكالمات" : "مكالمة" }
      : /\b(?:viewings?|showings?)\b|معاين/.test(asked) ? { n: Number(match.viewings || 0), en: "showings done", ar: Number(match.viewings) >= 3 && Number(match.viewings) <= 10 ? "معاينات" : "معاينة" }
      : null;
    return {
      intent: "crm_broker",
      headline: counted
        ? `${match.name} · ${counted.n} ${en ? counted.en : counted.ar} · ${en ? range.labelEn : range.labelAr}`
        : en ? `${match.name} · ${range.labelEn}` : `تقييم ${match.name} · ${range.labelAr}`,
      windowLabel: en ? range.labelEn : range.labelAr,
      cards: [
        { kind: "broker_scorecard", broker: match },
        {
          kind: "metric_row",
          items: [
            { label: en ? "Calls" : "مكالمات", value: Number(match.calls || 0), evidence: { kind: "calls_made", ids: [match.id], ...isoRange(range) }, tone: "neutral" },
            { label: en ? "Showings done" : "معاينات اتعملت", value: Number(match.viewings || 0), evidence: { kind: "showings_done", ids: [match.id], ...isoRange(range) }, tone: "neutral" },
            { label: en ? "Updates" : "تحديثات", value: Number(match.updates || 0), tone: "ok" },
            { label: en ? "Deals" : "صفقات", value: Number(match.deals || 0), tone: match.deals ? "ok" : "neutral" },
            { label: en ? "Deal value" : "قيمة الصفقات", value: Number(match.value || 0), unit: "EGP", tone: "neutral" }
          ]
        }
      ],
      actions: [],
      links: [
        { label: en ? "Open team" : "الفريق", screen: "Team", params: {} },
        // The dashboard stops at 5 years, so an all-time review can't open it with the same numbers.
        ...(generalBrokerReview && isManagerOrOwner(actor) ? [] : [{ label: en ? "Dashboard" : "لوحة الأداء", screen: isManagerOrOwner(actor) ? "Dashboard" : "LeadsList", params: isManagerOrOwner(actor) ? dates(range) : {} }])
      ],
      nextContext: { job: "broker_activity", window: windowInfo || null },
      aiUsed: false
    };
  }

  const order = { silent: 0, lagging: 1, consistent: 2 };
  const sorted = [...board].sort((a, b) => (order[a.discipline] ?? 2) - (order[b.discipline] ?? 2) || Number(b.staleOpen || 0) - Number(a.staleOpen || 0));
  return {
    intent: "crm_discipline",
    headline: summary.silent
      ? (en ? `${summary.silent} silent broker(s) · ${summary.lagging} lagging` : `${summary.silent} بروكر بدون تحديثات · ${summary.lagging} متأخر`)
      : (en ? `App updates: ${summary.consistent} consistent · ${summary.lagging} lagging` : `التزام التحديث: ${summary.consistent} منتظم · ${summary.lagging} متأخر`),
    windowLabel: en ? `${range.labelEn} · 48h silence check` : `${range.labelAr} · فحص 48 ساعة`,
    cards: [
      ...(teamsCard ? [teamsCard] : []),
      { kind: "broker_discipline", summary, rows: withTeam(await withNudgeFlags(pool, actor, sorted.slice(0, 8))) }
    ],
    actions: [],
    links: isManagerOrOwner(actor) ? [{ label: en ? "Open Dashboard" : "افتح لوحة الأداء", screen: "Dashboard", params: dates(range) }] : [],
    aiUsed: false
  };
}

// Viewings scheduled in a window, each lead once, role-scoped (crm_viewings lists these):
// booked = an open row in viewings (the calendar), confirmed = a booked one the client confirmed,
// planned = an open viewing follow-up with no open booking at all.
// The brief's "booked" count: distinct leads with a viewing that was due in the window, still open or done since,
// so a past period keeps what was booked then. A calendar booking counts unless a newer one replaced it ('cancelled');
// a follow-up-only viewing counts while open, or once completed via its follow_up_done event (data.at = the due time).
async function bookedViewingsCount(pool, actor, range) {
  const params = [actor.agency_id, range.since.toISOString(), range.until.toISOString()];
  const scopeSql = Viewings.viewingScope(actor, params);
  const { rows } = await pool.query(
    `SELECT count(*)::int AS n FROM leads l
      WHERE ${Vis.leads("l")} AND l.agency_id = $1
        AND (EXISTS (SELECT 1 FROM viewings v WHERE v.agency_id = l.agency_id AND v.lead_id = l.id AND v.status <> 'cancelled'
                      AND v.starts_at >= $2 AND v.starts_at < $3)
             OR EXISTS (SELECT 1 FROM lead_events e WHERE e.agency_id = l.agency_id AND e.lead_id = l.id AND e.kind = 'follow_up_done'
                         AND e.undone_at IS NULL AND e.data->>'kind' = 'viewing'
                         AND (e.data->>'at')::timestamptz >= $2 AND (e.data->>'at')::timestamptz < $3))${scopeSql}`,
    params
  );
  return rows[0].n;
}

/** How far ahead a lease question looks, from its own words; 90 days when it says nothing. */
function leaseDays(text, now) {
  const [y, m, d] = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(now).split("-").map(Number);
  const toEndOfMonth = (ahead) => Math.round((Date.UTC(y, m + ahead, 0) - Date.UTC(y, m - 1, d)) / 86400000);
  const n = /(\d{1,3})\s*(يوم|ايام|days?|اسابيع|اسبوع|weeks?|شهور|اشهر|شهر|months?)/.exec(text);
  if (n) return Math.min(730, Math.max(1, Number(n[1]) * (/^(?:يوم|ايام|day)/.test(n[2]) ? 1 : /^(?:اسابيع|اسبوع|week)/.test(n[2]) ? 7 : 30)));
  if (/اسبوعين/.test(text)) return 14;
  if (/شهرين/.test(text)) return 60;
  if (/شهر الجاي|next month/.test(text)) return toEndOfMonth(1);
  if (/الشهر ده|this month/.test(text)) return toEndOfMonth(0);
  if (/اسبوع|week/.test(text)) return 7;
  return 90;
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

async function runExecutiveReport(pool, actor, routeInfo, now, en, cleanText = "") {
  const { route, windowInfo, sourceFilter } = routeInfo;
  if (route === "crm_commissions" && routeInfo.own && !isManagerOrOwner(actor)) routeInfo = { ...routeInfo, job: "profit" }; // a broker's own commission = their share
  if (route === "crm_deals") {
    const range = resolveRange(windowInfo, now, 30);
    const personalOnly = !isManagerOrOwner(actor) || !hasMultiBrokerScope(actor);
    let brokerId = null;
    let brokerName = null;
    let brokerRole = routeInfo.brokerRole === "participant" ? "participant" : "closer";
    if (routeInfo.brokerQuery) {
      const nq = Router.normalize(routeInfo.brokerQuery);
      if (personalOnly) {
        if (!Router.normalize(actor.name || "").includes(nq)) {
          return {
            intent: "clarify",
            headline: en ? "Deals are personal-only for your role." : "الصفقات شخصية بس لصلاحياتك الحالية.",
            windowLabel: en ? "Access scope" : "الصلاحيات",
            cards: [],
            actions: [],
            links: [{ label: en ? "My Deals" : "صفقاتي", screen: "Deals", params: {} }],
            aiUsed: false
          };
        }
        brokerId = actor.id;
        brokerName = actor.name || null;
      } else {
        const { rows: brokers } = await pool.query("SELECT id, name FROM brokers WHERE agency_id = $1 ORDER BY is_active DESC, name", [actor.agency_id]);
        const matches = Router.pickBrokers(brokers, routeInfo.brokerQuery, routeInfo.selectedBroker);
        if (matches.length > 1) {
          return buildDisambiguateResponse({ queryText: cleanText || routeInfo.brokerQuery, rawBroker: routeInfo.brokerQuery, matches, en, sameAction: routeInfo.sameAction });
        }
        const match = matches[0] || null;
        if (!match) {
          return didYouMean({ people: brokers, raw: routeInfo.brokerQuery, queryText: cleanText || routeInfo.brokerQuery, en, sameAction: routeInfo.sameAction }) || {
            intent: "clarify",
            headline: en ? `Could not find a team member matching "${routeInfo.brokerQuery}".` : `ملقيناش حد بالاسم "${routeInfo.brokerQuery}".`,
            windowLabel: en ? range.labelEn : range.labelAr,
            cards: [],
            actions: [],
            links: [{ label: en ? "Open Deals" : "افتح الصفقات", screen: "Deals", params: {} }],
            aiUsed: false
          };
        }
        brokerId = match.id;
        brokerName = match.name;
      }
    } else if (personalOnly) {
      brokerId = actor.id;
      brokerName = actor.name || null;
      brokerRole = "participant";
    }

    let areaKey = null;
    let areaLabel = routeInfo.areaQuery || null;
    if (routeInfo.areaQuery) {
      const aq = Router.normalize(routeInfo.areaQuery);
      // Arabic names and nicknames («التجمع الخامس») resolve the same way unit search does.
      const known = await require("./areaSearch").scope(pool, [routeInfo.areaQuery]).catch(() => null);
      const { rows: arRows } = await pool.query(
        "SELECT name_key, name_en, name_ar FROM areas WHERE id = ANY($3::uuid[]) OR lower(name_key) = $1 OR lower(name_en) LIKE $2 ORDER BY (id = ANY($3::uuid[])) DESC LIMIT 1",
        [aq, `%${aq}%`, known?.scope?.areas || []]
      );
      if (arRows[0]) {
        areaKey = arRows[0].name_key;
        areaLabel = (en ? arRows[0].name_en : arRows[0].name_ar) || areaLabel;
      } else {
        const { rows: synRows } = await pool.query(
          "SELECT key FROM compound_synonyms WHERE kind = 'area' AND synonym_norm LIKE $1 LIMIT 1",
          [`%${aq}%`]
        );
        areaKey = (synRows[0]?.key || aq).replace(/_/g, " "); // synonyms say new_cairo, areas.name_key says "new cairo"
      }
    }

    const marketFilter = routeInfo.market || null;
    const summary = await Deals.dealsSummary(pool, actor, {
      from: range.since,
      to: range.until,
      brokerId,
      brokerRole,
      market: marketFilter,
      area: areaKey,
      closedOnly: true // only counted deals, see lib/dealCounted.js
    });

    const prevDeals = await Deals.dealsSummary(pool, actor, {
      from: prevRange(range).since,
      to: prevRange(range).until,
      brokerId,
      brokerRole,
      market: marketFilter,
      area: areaKey,
      closedOnly: true // only counted deals, see lib/dealCounted.js
    });
    const appliedFilters = [
      en ? `Window: ${range.labelEn}` : `الفترة: ${range.labelAr}`,
      ...(marketFilter ? [en ? `Market: ${marketFilter}` : `السوق: ${marketFilter === "resale" ? "ريسيل" : "برايمري"}`] : []),
      ...(areaLabel ? [en ? `Area: ${areaLabel}` : `المنطقة: ${areaLabel}`] : []),
      ...(brokerName ? [brokerRole === "participant" ? (en ? `Involved in: ${brokerName}` : `بمشاركة: ${brokerName}`) : (en ? `Closed by: ${brokerName}` : `قفلها: ${brokerName}`)] : [])
    ];
    const rolePrefix = brokerName
      ? (brokerRole === "participant" ? (en ? `Involved in by ${brokerName}` : `بمشاركة ${brokerName}`) : (en ? `Closed by ${brokerName}` : `قفلها ${brokerName}`))
      : (en ? "Deals" : "الصفقات");
    const mktPrefix = (marketFilter ? (en ? `${marketFilter} · ` : `${marketFilter === "resale" ? "ريسيل" : "برايمري"} · `) : "") + (areaLabel ? `${areaLabel} · ` : "");
    const headline = en
      ? `${summary.deals} deal(s) · ${mktPrefix}${rolePrefix}`
      : `${summary.deals} صفقة · ${mktPrefix}${rolePrefix}`;
    const noteParts = [];
    if (summary.unknownMarketCount > 0) noteParts.push(en ? `${summary.unknownMarketCount} with unknown market` : `${summary.unknownMarketCount} بدون تحديد السوق`);
    if (summary.unknownAreaCount > 0) noteParts.push(en ? `${summary.unknownAreaCount} with unknown area` : `${summary.unknownAreaCount} بدون تحديد المنطقة`);

    const dealLink = {
      label: en ? "Open Deals" : "افتح الصفقات",
      screen: "Deals",
      params: {
        from: range.since.toISOString(),
        to: range.until.toISOString(),
        closedOnly: true,
        ...(brokerId ? { brokerId, brokerRole } : {}),
        ...(marketFilter ? { market: marketFilter } : {}),
        ...(areaKey ? { area: areaKey } : {})
      }
      };
    return {
      intent: "crm_deals",
      headline,
      windowLabel: [en ? range.labelEn : range.labelAr, noteParts.join(" · ")].filter(Boolean).join(" · "),
      understood: {
        job: "deals_report",
        market: marketFilter,
        brokerRole,
        appliedFilters,
        exclusions: routeInfo.exclusions || [],
        unsupportedFilters: []
      },
      cards: [
        {
          kind: "metric_row",
          link: dealLink,
          comparisonLabel: comparisonDates(prevRange(range), en),
          items: [
            withDelta({ label: en ? "Deals" : "الصفقات", value: summary.deals, tone: summary.deals ? "ok" : "neutral" }, summary.deals, prevDeals.deals),
            withDelta({ label: en ? "Recorded commission" : "عمولة الصفقة المسجلة", value: summary.commissionTotal, tone: "ok", unit: "EGP" }, summary.commissionTotal, prevDeals.commissionTotal),
            ...(summary.brokerShareTotal != null ? [{ label: en ? "Broker share" : "نصيب البروكر", value: summary.brokerShareTotal, tone: "neutral", unit: "EGP" }] : []),
            { label: en ? "Deal volume" : "حجم المبيعات", value: summary.volume, tone: "neutral", unit: "EGP" }
          ]
        },
        ...(summary.byMarket.length > 1
          ? [{
              kind: "bar_breakdown",
              title: en ? "By market" : "حسب السوق",
              rows: summary.byMarket.map((m) => ({ key: m.market, label: m.market, count: m.deals, valueLabel: `${m.deals} · ${Number(m.commissionTotal || 0).toLocaleString("en-US")}` }))
            }]
          : [])
      ],
      actions: [],
      links: [dealLink],
      nextContext: {
        job: "deals_report",
        market: marketFilter,
        brokerRole,
        areaQuery: areaKey || routeInfo.areaQuery || null,
        brokerQuery: brokerName || null,
        closedOnly: routeInfo.closedOnly === true,
        window: {
          key: windowInfo?.key || "explicit",
          from: range.since.toISOString(),
          to: range.until.toISOString(),
          labelEn: range.labelEn,
          labelAr: range.labelAr
        }
      },
      aiUsed: false
    };
  }
  if (route === "crm_viewings") {
    const range = routeInfo.next ? { since: now, until: new Date(now.getTime() + 60 * DAY_MS), labelEn: "next", labelAr: "الجاية" } : resolveRange(windowInfo, now, 1);
    const found = await Viewings.scheduled(pool, actor, range, { brokerId: routeInfo.brokerId || null });
    const rows = routeInfo.next ? found.slice(0, 1) : found;
    // The calendar opens on exactly these rows: same window (a "next" one ends right after it) and person.
    const calendar = (brokerId, who) => ({
      from: range.since.toISOString(),
      to: (routeInfo.next && rows[0] ? new Date(new Date(rows[0].at).getTime() + 1000) : range.until).toISOString(),
      ...(brokerId ? { broker: brokerId } : {}),
      label: [en ? "Showings" : "المعاينات", en ? range.labelEn : range.labelAr, who].filter(Boolean).join(" · ")
    });
    const split = { booked: 0, confirmed: 0 };
    for (const r of rows) {
      split.booked += 1;
      if (r.viewing_state === "confirmed") split.confirmed += 1;
    }
    const byBroker = new Map();
    for (const r of rows) {
      const id = r.assigned_broker_id;
      const e = byBroker.get(id) || { id, label: r.broker_name || (en ? "Unassigned" : "بدون بروكر"), n: 0 };
      e.n += 1;
      byBroker.set(id, e);
    }
    const showBrokers = hasMultiBrokerScope(actor);
    const canNudge = (isManagerOrOwner(actor) || isTeamLead(actor)) && showBrokers;
    const locale = en ? "en-GB" : "ar-EG-u-nu-latn";
    const lbl = en ? range.labelEn : range.labelAr;
    const fmt = (at, opts) => new Date(at).toLocaleString(locale, { timeZone: "Africa/Cairo", ...opts });
    const clock = (at) => fmt(at, { hour: "numeric", minute: "2-digit" });
    const dayOf = (at) => Stages.cairoDayAt(new Date(at), 0, 0).getTime();
    // "النهارده 4:00 م", "بكرة …", else the date.
    const relative = (at) => {
      const near = [[0, en ? "today" : "النهارده"], [1, en ? "tomorrow" : "بكرة"]].find(([d]) => Stages.cairoDayAt(now, d, 0).getTime() === dayOf(at));
      // The time never breaks from its am/pm in a wrapped headline.
      return `${near ? near[1] : fmt(at, { weekday: "short", day: "numeric", month: "short" })} ${clock(at).replace(/\s/g, "\u00a0")}`;
    };
    const manyDays = range.until - range.since > 25 * 3600 * 1000;
    const subject = routeInfo.brokerName ? `${routeInfo.brokerName} · ` : "";
    // "مين عنده معاينات": the answer is the people, with each one's calendar.
    const who = showBrokers && !routeInfo.brokerId && !routeInfo.next && /^(?:who\b|مين )/.test(Router.normalize(cleanText || ""));
    const people = [...byBroker.values()].filter((b) => b.id).sort((a, b) => b.n - a.n);
    const n = rows.length;
    const counted = n === 1 ? "معاينة واحدة محجوزة" : n === 2 ? "معاينتين محجوزين" : `${n} ${n <= 10 ? "معاينات" : "معاينة"} محجوزة`;
    const agreed = !split.confirmed ? "" : en ? ` — ${split.confirmed} confirmed by the client` : ` · العميل أكّد ${split.confirmed}`;
    const brokersAr = people.length === 1 ? "بروكر واحد عنده" : people.length === 2 ? "بروكرين عندهم" : `${people.length} ${people.length <= 10 ? "بروكرز" : "بروكر"} عندهم`;
    const headline = routeInfo.next
      ? subject + (rows[0] ? `${en ? "Next showing" : "المعاينة الجاية"}: ${relative(rows[0].at)} · ${rows[0].name || Card.refLabel(rows[0].ref)}` : en ? "No showing coming up" : "مفيش معاينة جاية")
      : n === 0
      ? subject + (en ? `No booked showings ${lbl}` : `مفيش معاينات محجوزة ${lbl}`)
      : who && people.length
      ? (en ? `${people.length} broker(s) with showings ${lbl} — ${n} showing(s)` : `${brokersAr} معاينات ${lbl} · ${counted}`)
      : subject + (en ? `${n} booked showing(s) ${lbl}${agreed}` : `${counted} ${lbl}${agreed}`);
    // Suggestions stay on showings, without repeating the question just asked.
    const tomorrow = !routeInfo.next && dayOf(range.since) === Stages.cairoDayAt(now, 1, 0).getTime();
    const suggestions = [
      tomorrow || routeInfo.next ? (en ? "showings today" : "معاينات النهارده") : (en ? "showings tomorrow" : "معاينات بكرة"),
      en ? "overdue showings" : "معاينات متأخرة",
      ...(routeInfo.next ? [] : [en ? "next showing" : "المعاينة الجاية امتى"])
    ].map((q) => ({ label: q, q }));
    return {
      intent: "crm_viewings",
      headline,
      windowLabel: lbl,
      cards: n
        ? [
            { // The web shows these (it has no lead rows); the app drops them for the rows' own times.
              kind: "metric_row",
              items: [
                { label: en ? "Showings" : "المعاينات", value: n, tone: "ok" },
                ...(showBrokers ? [{ label: en ? "Brokers active" : "بروكرز عندهم معاينات", value: people.length, tone: "neutral" }] : [])
              ]
            },
            ...(who && people.length ? [{
              kind: "bar_breakdown",
              title: en ? "By broker" : "حسب البروكر",
              rows: people.map((b) => ({ key: b.id, label: b.label, count: b.n, link: { screen: "Calendar", params: calendar(b.id, b.label) } }))
            }] : []),
            {
              kind: "stuck_leads",
              title: en ? "Booked showings" : "المعاينات المحجوزة",
              // No lead list holds exactly these (a viewing window is not a lead queue): the Calendar link opens them.
              queue: null,
              total: n,
              split,
              recommendedBrokers: [],
              canAssign: false,
              canNudge,
              items: rows.slice(0, 30).map((l) => {
                const at = new Date(l.at).toISOString();
                const ref = `L-${String(l.ref).padStart(4, "0")}`;
                // Your own client: no name repeated and no "ask for update" (it would ask yourself).
                const own = l.assigned_broker_id === actor.id;
                const passed = new Date(l.at) < now ? (en ? "Time passed" : "ميعادها فات") : "";
                const nobody = own ? (en ? "Your client" : "عميلك") : l.assigned_broker_id ? "" : en ? "Unassigned" : "من غير بروكر";
                return {
                  ref,
                  name: l.name || null,
                  // Older builds read time and unit here; newer ones show `when` and `note`.
                  stage: [fmt(l.at, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }), l.unit_code, stageLabel(l.stage, en ? "en" : "ar")].filter(Boolean).join(" · "),
                  when: routeInfo.next ? relative(l.at) : manyDays ? `${fmt(l.at, { day: "numeric", month: "short" })} ${clock(l.at)}` : clock(l.at),
                  note: [passed, nobody, l.place, l.unit_code].filter(Boolean).join(" · ") || (en ? "No place set" : "المكان متحددش"),
                  version: Number(l.version || 1),
                  assignee: own ? null : l.broker_name || null,
                  assigneeId: own ? null : l.assigned_broker_id || null,
                  createdAt: at,
                  at,
                  viewingState: l.viewing_state,
                  lastAutoReminderAt: lastAutoReminderAt(l),
                };
              })
            }
          ]
        : [],
      actions: [],
      links: [{ label: en ? "Open Calendar" : "افتح التقويم", screen: "Calendar", params: calendar(routeInfo.brokerId, routeInfo.brokerName) }],
      suggestions,
      aiUsed: false
    };
  }

  if (route === "crm_response_time") {
    if (!isManagerOrOwner(actor) && !isTeamLead(actor)) {
      return {
        intent: "clarify",
      notForRole: true,
        headline: en ? "Response time breakdowns are available to managers and team leads." : "تقارير وقت الرد متاحة للمديرين وقادة الفرق بس.",
        windowLabel: en ? "Role scope" : "الصلاحيات",
        cards: [],
        actions: [],
        links: [{ label: en ? "My leads" : "الليدز بتوعي", screen: "LeadsList", params: {} }],
        aiUsed: false
      };
    }
    const range = resolveRange(windowInfo, now, 30);
    const activityMode = /\bwho\s+(?:replied|responded)\b|مين\s+رد/i.test(Router.normalize(cleanText || ""));
    const params = [actor.agency_id, range.since.toISOString(), range.until.toISOString()];
    let teamSql = "";
    if (isTeamLead(actor) && !isManagerOrOwner(actor)) {
      params.push(actor.id);
      teamSql = ` AND (l.assigned_broker_id = $${params.length} OR l.assigned_broker_id IN (SELECT id FROM brokers WHERE agency_id = $1 AND team_lead_id = $${params.length}))`;
    }
    let responseName = null;
    let responseIds = null;
    if (routeInfo.responseSubject) {
      const subject = routeInfo.responseSubject;
      const isTeam = /^(?:تيم|فريق|team)\s/.test(subject);
      const name = subject.replace(/^(?:تيم|فريق|team|broker|بروكر)\s+/, "");
      const { rows: roster } = await pool.query("SELECT id, name, role, team_lead_id FROM brokers WHERE agency_id = $1", [actor.agency_id]);
      const available = roster.filter((b) => (isManagerOrOwner(actor) || b.id === actor.id || b.team_lead_id === actor.id) && (!isTeam || String(b.role).toLowerCase() === "team_lead"));
      const matches = Router.findMatchingBrokers(available, name);
      if (matches.length !== 1 || (isTeam && !isManagerOrOwner(actor) && matches[0].id !== actor.id)) {
        return { intent: "clarify", headline: en ? `Which broker or team named "${name}"?` : `تقصد أنهي بروكر أو فريق باسم "${name}"؟`, windowLabel: en ? range.labelEn : range.labelAr, cards: [], actions: [], links: [], aiUsed: false };
      }
      const [match] = matches;
      const ids = isTeam ? roster.filter((b) => b.id === match.id || b.team_lead_id === match.id).map((b) => b.id) : [match.id];
      responseIds = ids;
      responseName = isTeam ? (en ? `${match.name}'s team` : `فريق ${match.name}`) : match.name;
      teamSql += ` AND coalesce(fc.broker_id, l.assigned_broker_id) = ANY($${params.push(ids)}::uuid[])`;
    }
    const { RESPONSE_FROM, RESPONSE_AT, RESPONSE_BROKER, RESPONSE_MINS, RESPONSE_COHORT } = Evidence;
    const windowPred = activityMode
      ? `${RESPONSE_AT} >= $2 AND ${RESPONSE_AT} < $3`
      : `l.created_at >= $2 AND l.created_at < $3 AND ${RESPONSE_COHORT}`;
    const respSql = (
      `WITH base AS (
         SELECT ${RESPONSE_BROKER} AS broker_id, coalesce(b.name, '—') AS broker_name, ${RESPONSE_MINS} AS mins
           FROM ${RESPONSE_FROM}
           LEFT JOIN brokers b ON b.id = ${RESPONSE_BROKER} AND b.agency_id = l.agency_id
          WHERE ${Vis.leads("l")} AND l.agency_id = $1 AND ${RESPONSE_BROKER} IS NOT NULL
            AND ${windowPred}${teamSql}
       )
       SELECT 0 AS sort_grp, NULL::uuid AS broker_id, '__overall__' AS broker_name,
              count(*)::int AS responded,
              round(avg(mins))::int AS avg_min,
              round(percentile_cont(0.5) WITHIN GROUP (ORDER BY mins))::int AS med_min
         FROM base
       UNION ALL
       SELECT 1 AS sort_grp, broker_id, broker_name,
              count(*)::int AS responded,
              round(avg(mins))::int AS avg_min,
              round(percentile_cont(0.5) WITHIN GROUP (ORDER BY mins))::int AS med_min
         FROM base
        GROUP BY broker_id, broker_name
        ORDER BY sort_grp, avg_min ASC NULLS LAST`
    );
    const { rows: rawRows } = await pool.query(respSql, params);
    const prev = prevRange(range);
    const { rows: prevRows } = await pool.query(respSql, [params[0], prev.since.toISOString(), prev.until.toISOString(), ...params.slice(3)]);
    const prevAvg = prevRows.find((r) => r.broker_id === null && r.broker_name === "__overall__")?.avg_min;
    const overallRow = rawRows.find((r) => r.broker_id === null && r.broker_name === "__overall__");
    const rows = rawRows.filter((r) => !(r.broker_id === null && r.broker_name === "__overall__"));
    const totalResp = Number(overallRow?.responded || 0);
    const evidence = isManagerOrOwner(actor) && hasMultiBrokerScope(actor) ? {
      kind: activityMode ? "response_activity" : "response", ids: responseIds,
      from: range.since.toISOString(), to: range.until.toISOString()
    } : undefined;
    const weightedAvg = overallRow?.avg_min == null ? null : Number(overallRow.avg_min);
    const overallMed = overallRow?.med_min == null ? null : Number(overallRow.med_min);
    const showPerBroker = hasMultiBrokerScope(actor);
    // "مين أبطأ واحد بيرد": answer with that person, slowest first.
    const slowest = /\bslowest\b|ابطا/.test(Router.normalize(cleanText || ""));
    if (slowest) rows.reverse();
    const dur = (m) => m == null ? "—"
      : m < 1 ? (en ? "under 1 min" : "أقل من دقيقة")
      : m < 60 ? `${m} ${en ? "min" : "دقيقة"}`
      : m < 1440 ? `${+(m / 60).toFixed(1)} ${en ? "hours" : "ساعة"}`
      : `${+(m / 1440).toFixed(1)} ${en ? "days" : "يوم"}`;
    return {
      intent: "crm_response_time",
      headline: (responseName ? `${responseName} · ` : "") + (weightedAvg == null
        ? (en ? "No contacted leads in this window" : "مفيش ليدز اترد عليهم في الفترة دي")
        : slowest && showPerBroker && rows.length > 1
          ? (en ? `Slowest to reply: ${rows[0].broker_name} · ${dur(Number(rows[0].avg_min))}` : `أبطأ واحد بيرد: ${rows[0].broker_name} · ${dur(Number(rows[0].avg_min))}`)
          : (en ? `Average first reply: ${dur(weightedAvg)}` : `متوسط أول رد: ${dur(weightedAvg)}`)),
      windowLabel: en ? range.labelEn : range.labelAr,
      cards: [
        {
          kind: "metric_row",
          ...(weightedAvg != null && weightedAvg < 60 && prevAvg != null && { comparisonLabel: comparisonDates(prevRange(range), en) }),
          items: [
            // The change is in minutes, so it is shown only while the value itself is.
            withDelta({ label: en ? "Average reply" : "متوسط الرد", value: dur(weightedAvg), evidence, tone: weightedAvg != null && weightedAvg <= 30 ? "ok" : "warn" }, weightedAvg != null && weightedAvg < 60 ? weightedAvg : null, prevAvg == null ? null : Number(prevAvg), true),
            { label: en ? "Half replied within" : "نص الردود خلال", value: dur(overallMed), evidence, tone: "neutral" },
            { label: en ? "Leads answered" : "ليدز اترد عليهم", value: totalResp, evidence, tone: "neutral" }
          ]
        },
        ...(showPerBroker && rows.length
          ? [{
              kind: "bar_breakdown",
              title: en ? "Average first reply by broker" : "متوسط أول رد لكل بروكر",
              rows: rows.map((r) => ({ key: String(r.broker_id), label: r.broker_name, count: Number(r.avg_min || 0), valueLabel: dur(Number(r.avg_min)), link: { screen: "LeadsList", params: { broker: r.broker_id } } }))
            }]
          : [])
      ],
      actions: [],
      links: isManagerOrOwner(actor) ? [{ label: showPerBroker ? (en ? "Broker rankings" : "ترتيب البروكرز") : (en ? "My Stats" : "إحصائياتي"), screen: "Dashboard", params: dates(range) }] : [],
      aiUsed: false
    };
  }

  const ownProfit = route === "crm_commissions" && routeInfo.job === "profit"; // brokers get their own share only (below)
  // "Today's summary" is the asker's own day, so everyone gets it; monthly stats stay with managers.
  const ownDay = route === "crm_brief" && routeInfo.windowInfo?.key === "today";
  if (!isManagerOrOwner(actor) && route !== "crm_stale_units" && route !== "crm_leases" && !ownProfit && !ownDay) {
    return {
      intent: "clarify",
      notForRole: true,
      headline: en ? "Agency financial and marketing totals are available to managers only." : "تقارير العمولات والتسويق متاحة للمديرين وصاحب الشركة بس.",
      windowLabel: en ? "Role scope" : "الصلاحيات",
      cards: [],
      actions: [],
      links: [{ label: en ? "My leads" : "الليدز بتوعي", screen: "LeadsList", params: {} }],
      aiUsed: false
    };
  }
  if (route === "crm_commissions" && routeInfo.job === "profit") {
    const q = Router.normalize(cleanText);
    if (/صافي\s+(?:ال)?(?:ربح|ارباح)|\bnet profit\b/.test(q)) {
      return { intent: "clarify", headline: en ? "I can report recorded commissions. Net profit requires expenses." : "أقدر أقولك العمولات المسجلة. صافي الربح محتاج المصاريف.", windowLabel: "", cards: [], actions: [], links: [], aiUsed: false };
    }
    const requested = new Set();
    if (/ايجار|\brent(?:al|s|als)?\b/.test(q)) requested.add("rent");
    if (/برايمري|مطوري?ن|\bprimary\b/.test(q)) requested.add("primary");
    if (/ريسيل\s+بيع|(?:من|في)\s+(?:ال)?بيع|\bresale sales?\b|\bfrom sales\b/.test(q)) requested.add("sale");
    // Primary = developer commission tracker (collected + still due; primary-market deals are not counted again here).
    // Resale sales and rentals = commission_total of the other deals. A line with no data is hidden; amounts are EGP.
    // A broker sees only their own split of each deal (dealsSummary scopes brokerShareTotal to the actor).
    const manager = isManagerOrOwner(actor);
    const range = resolveRange(windowInfo, now, 30);
    const win = { from: range.since, to: range.until, closedOnly: true };
    const dev = manager ? ((await Commissions.pageCommissions(pool, actor, { ...win, limit: 1, now })).totals || {}) : {};
    const primary = manager ? null : await Deals.dealsSummary(pool, actor, { ...win, market: "primary" });
    const sales = await Deals.dealsSummary(pool, actor, { ...win, dealType: "sale", market: "not_primary" });
    const rentals = await Deals.dealsSummary(pool, actor, { ...win, dealType: "rent", market: "not_primary" });
    const dealAmount = (s) => s.brokerShareTotal ?? s.commissionTotal;
    const lines = [
      manager
        ? { label: en ? "Primary" : "برايمري", value: Number(dev.paid || 0) + Number(dev.outstanding || 0), has: Number(dev.count || 0) > 0 }
        : { label: en ? "Primary" : "برايمري", value: dealAmount(primary), has: primary.deals > 0 },
      { label: en ? "Resale sales" : "ريسيل بيع", value: dealAmount(sales), has: sales.deals > 0 },
      { label: en ? "Rentals" : "إيجار", value: dealAmount(rentals), has: rentals.deals > 0 }
    ].filter((line, index) => requested.size ? requested.has(["primary", "sale", "rent"][index]) : line.has);
    const total = lines.reduce((n, l) => n + l.value, 0);
    const money = (n) => `${Number(n).toLocaleString("en-US")} ${en ? "EGP" : "ج.م"}`;
    return {
      intent: "crm_commissions",
      headline: en ? `Gross commissions · ${money(total)}` : `إجمالي العمولات · ${money(total)}`,
      windowLabel: en ? range.labelEn : range.labelAr,
      understood: { job: "profit_report", market: null, appliedFilters: [], exclusions: [], unsupportedFilters: [] },
      cards: [
        {
          kind: "metric_row",
          items: [
            ...lines.map((l) => ({ label: l.label, value: l.value, tone: "ok", unit: "EGP" })),
            { label: en ? "Total" : "الإجمالي", value: total, tone: "ok", unit: "EGP" }
          ]
        },
        ...[Charts.shareCard({ title: en ? "Commission mix" : "توزيع العمولات", parts: lines.map((l) => ({ key: l.label, label: l.label, value: l.value })), en })].filter(Boolean)
      ],
      actions: [],
      // Each link opens the screen that holds its part of the total: primary in Commissions, resale and rent in Deals.
      links: manager ? [
        ...(sales.deals || rentals.deals ? [{ label: en ? "Open Deals" : "افتح الصفقات", screen: "Deals", params: { from: range.since.toISOString(), to: range.until.toISOString(), closedOnly: true, market: "resale" } }] : []),
        ...(Number(dev.count || 0) > 0 ? [{ label: en ? "Open Commissions" : "افتح العمولات", screen: "Commissions", params: { kind: "developers" } }] : [])
      ] : [],
      aiUsed: false
    };
  }
  if (route === "crm_commissions") {
    const overdueOnly = /\boverdue\b|متاخر/i.test(cleanText || "");
    const selected = windowInfo ? resolveRange(windowInfo, now) : null;
    const page = await Commissions.pageCommissions(pool, actor, {
      ...(overdueOnly ? { overdue: true } : {}),
      ...(selected ? { from: selected.since, to: selected.until } : {}),
      limit: 5, now
    });
    const t = page?.totals || { count: 0, expected: 0, claimed: 0, paid: 0, outstanding: 0, overdue: 0, overdueAmount: 0 };
    return {
      intent: "crm_commissions",
      headline: !Number(t.count || 0) ? (overdueOnly ? (en ? "No overdue developer commissions" : "مفيش عمولات مطورين متأخرة") : (en ? "No developer commissions recorded" : "لسه مفيش عمولات مطورين مسجلة")) : overdueOnly
        ? (en ? `Overdue developer commissions · ${Number(t.overdue || 0)} (${Number(t.overdueAmount || t.outstanding || 0).toLocaleString("en-US")} EGP)` : `عمولات مطورين متأخرة · ${Number(t.overdue || 0)} (${Number(t.overdueAmount || t.outstanding || 0).toLocaleString("en-US")} ج.م)`)
        : (en ? `Developer commissions · ${Number(t.outstanding || 0).toLocaleString("en-US")} EGP outstanding` : `عمولات المطورين · ${Number(t.outstanding || 0).toLocaleString("en-US")} ج.م مستحق`),
      windowLabel: selected ? (en ? selected.labelEn : selected.labelAr) : overdueOnly ? (en ? "Overdue developer claims" : "مطالبات متأخرة") : (en ? "All active commissions" : "كل العمولات القائمة"),
      understood: {
        job: "commissions_report",
        market: "primary",
        appliedFilters: [en ? "Kind: Developer commissions" : "النوع: عمولات مطورين", ...(overdueOnly ? [en ? "Status: Overdue" : "الحالة: متأخرة"] : [])],
        exclusions: [],
        unsupportedFilters: []
      },
      cards: [
        {
          kind: "metric_row",
          items: [
            ...(overdueOnly ? [{ label: en ? "Overdue" : "متأخرة", value: Number(t.overdue || 0), tone: t.overdue ? "critical" : "ok" }] : []),
            { label: en ? "Outstanding" : "الباقي", value: Number(t.outstanding || 0), tone: t.overdue ? "critical" : "warn", unit: "EGP" },
            { label: en ? "Paid" : "المدفوع", value: Number(t.paid || 0), tone: "ok", unit: "EGP" },
            ...(!overdueOnly ? [{ label: en ? "Overdue" : "متأخرة", value: Number(t.overdue || 0), tone: t.overdue ? "critical" : "neutral" }] : [])
          ]
        },
        ...[Charts.shareCard({ title: en ? "Paid vs outstanding" : "المدفوع والباقي", parts: [{ key: "paid", label: en ? "Paid" : "المدفوع", value: t.paid }, { key: "outstanding", label: en ? "Outstanding" : "الباقي", value: t.outstanding }], en })].filter(Boolean)
      ],
      actions: [],
      links: [{ label: overdueOnly ? (en ? "Overdue commissions" : "العمولات المتأخرة") : (en ? "Open Commissions" : "افتح العمولات"), screen: "Commissions", params: { kind: "developers", ...(overdueOnly ? { overdue: true } : {}) } }],
      aiUsed: false
    };
  }
  if (route === "crm_stale_units") {
    const Today = require("./today"); // same definition and scope as the Dashboard's "stale" count
    const ids = Authz.isDataEntry(actor) ? [actor.id] : await Today.scopeIds(pool, actor);
    const old = await Today.oldUnits(pool, actor, ids, now, 8);
    const total = old?.total || 0;
    const days = Today.OLD_AFTER_DAYS;
    return {
      intent: "crm_stale_units",
      headline: total
        ? (en ? `${total} unit(s) not confirmed for ${days}+ days` : `${total} وحدة محدّش أكدها من ${days} يوم أو أكتر`)
        : (en ? "No stale units. Everything is up to date." : "مفيش وحدات قديمة. كله محدّث."),
      windowLabel: en ? "Live" : "دلوقتي",
      cards: [
        { kind: "metric_row", items: [{ label: en ? "Stale units" : "وحدات قديمة", value: total, tone: total ? "warn" : "ok" }] },
        ...(old?.items.length
          ? [{
              kind: "bar_breakdown",
              title: en ? "Oldest first" : "الأقدم الأول",
              rows: old.items.map((u) => ({ key: u.code, label: u.line.replace(/\u0060/g, ""), count: u.days, valueLabel: en ? `${u.days} d` : `${u.days} يوم`, link: { screen: "Unit", params: { code: u.code } } })),
              link: { screen: "UnitsList", params: { old: true } }
            }]
          : [])
      ],
      actions: [],
      links: [{ label: en ? "Open Units" : "افتح الوحدات", screen: "UnitsList", params: { old: true } }],
      aiUsed: false
    };
  }
  if (route === "crm_win_loss") {
    if (!allowsFeature(actor, "winLoss")) {
      return {
        intent: "clarify",
        headline: en ? "Win/loss analysis requires Team or Agency plan." : "تقرير أسباب الخسارة متاح في باقة الفريق والشركات.",
        windowLabel: en ? "Plan feature" : "الباقة",
        cards: [],
        actions: [],
        links: [{ label: en ? "View Plan" : "صفحة الباقة", screen: "Plan", params: {} }],
        aiUsed: false
      };
    }
    const range = resolveRange(windowInfo, now, 90);
    const wl = await WinLoss.report(pool, actor, windowInfo ? { since: range.since, until: range.until, now } : { days: 90, now });
    const lossLabel = (key) => require("../domain/winLoss").label(key, en ? "en" : "ar");
    // The screen opens on the same days as the answer.
    const wlParams = windowInfo ? dates(range) : {};
    const headline = !wl?.lost
      ? (wl?.won
        ? (en ? `No lost deals in this period · ${wl.won} closed` : `مفيش صفقات خسرناها في الفترة دي · ${wl.won} اتقفلت`)
        : (en ? "No deals closed or lost in this period" : "مفيش صفقات اتقفلت ولا اتخسرت في الفترة دي"))
      : (en
        ? `Top lost reason: ${wl.reasons?.[0] ? lossLabel(wl.reasons[0].key) : "—"} · win rate ${wl.rate}% (${wl.won} won · ${wl.lost} lost)`
        : `أكتر سبب خسارة: ${wl.reasons?.[0] ? lossLabel(wl.reasons[0].key) : "—"} · نسبة القفل ${wl.rate}% (${wl.won} صفقة · ${wl.lost} ما تمّتش)`);
    return {
      intent: "crm_win_loss",
      headline,
      windowLabel: en ? range.labelEn : range.labelAr,
      cards: [
        {
          kind: "metric_row",
          items: [
            { label: en ? "Won" : "اتقفلت", value: wl?.won || 0, tone: "ok" },
            { label: en ? "Lost" : "ما تمّتش", value: wl?.lost || 0, tone: wl?.lost ? "warn" : "neutral" },
            { label: en ? "Win rate" : "نسبة النجاح", value: wl?.rate != null ? `${wl.rate}%` : "—", tone: "neutral" }
          ]
        },
        ...[Charts.shareCard({ title: en ? "Won vs lost" : "صفقات اتقفلت وصفقات ما تمّتش", parts: [{ key: "won", label: en ? "Won" : "اتقفلت", value: wl?.won }, { key: "lost", label: en ? "Lost" : "ما تمّتش", value: wl?.lost }], en, link: { screen: "WinLoss", params: wlParams } })].filter(Boolean),
        ...(wl?.reasons?.length
          ? [{
              kind: "bar_breakdown",
              title: en ? "Top lost reasons" : "أسباب الخسارة",
              rows: wl.reasons.slice(0, 5).map((r) => ({ key: r.key, label: lossLabel(r.key), count: r.n, valueLabel: `${r.n} (${r.pct}%)` }))
            }]
          : [])
      ],
      actions: [],
      links: [{ label: en ? "Win / Loss" : "تقرير الخسارة", screen: "WinLoss", params: wlParams }],
      aiUsed: false
    };
  }
  if (route === "crm_sources") {
    // Allow simple lead-count-by-source questions even on non-Agency plans or custom date windows; gate ad spend/CPL by sources feature.
    if (windowInfo || (sourceFilter && !allowsFeature(actor, "sources"))) {
      const range = resolveRange(windowInfo, now, 30);
      const { rows: cntRows } = await pool.query(
        `SELECT coalesce(nullif(source, ''), '—') AS source, count(*)::int AS leads
           FROM leads WHERE ${Vis.leads("leads")} AND agency_id = $1 AND created_at >= $2 AND created_at < $3
          GROUP BY 1 ORDER BY 2 DESC, 1`,
        [actor.agency_id, range.since.toISOString(), range.until.toISOString()]
      );
      const total = cntRows.reduce((s, r) => s + Number(r.leads || 0), 0);
      // Managers on the plan also see what each source closed, from the same report the Sources screen shows.
      const report = allowsFeature(actor, "sources")
        ? await LeadSources.report(pool, actor, { from: range.since.toISOString(), to: range.until.toISOString(), now })
        : null;
      const dealsOf = new Map((report?.rows || []).map((r) => [r.source, r.deals]));
      const best = [...(report?.rows || [])].sort((a, b) => b.deals - a.deals || b.commission - a.commission || b.leads - a.leads)[0];
      const top = best?.deals
        ? (en ? `Best source: ${best.source} · ${best.deals} deal(s) from ${best.leads} lead(s)` : `أحسن مصدر: ${sourceName(best.source, en)} · ${best.deals} صفقة من ${best.leads} ليد`)
        : cntRows.length
          ? (en
            ? `Top source: ${cntRows[0].source} · ${cntRows[0].leads} of ${total} lead(s)${report ? " · no deals yet" : ""}`
            : `أكتر مصدر: ${sourceName(cntRows[0].source, en)} · ${cntRows[0].leads} من ${total} ليد${report ? " · لسه مفيش صفقات" : ""}`)
          : (en ? "No new leads in this period" : "مفيش ليدز جديدة في الفترة دي");
      const match = sourceFilter ? cntRows.find((r) => r.source.toLowerCase() === sourceFilter.toLowerCase()) : null;
      const focusN = match ? Number(match.leads) : 0;
      return {
        intent: "crm_sources",
        headline: sourceFilter
          ? (en ? `${focusN} lead(s) from ${sourceFilter} · ${range.labelEn}` : `${focusN} ليد من ${sourceName(sourceFilter, en)} · ${range.labelAr}`)
          : top,
        windowLabel: en ? range.labelEn : range.labelAr,
        cards: [
          {
            kind: "metric_row",
            items: sourceFilter
              ? [
                  { label: sourceName(sourceFilter, en), value: focusN, tone: focusN ? "ok" : "neutral" },
                  { label: en ? "All sources" : "كل المصادر", value: total, tone: "neutral" }
                ]
              : [{ label: en ? "Total leads" : "إجمالي الليدز", value: total, tone: "ok" }]
          },
          ...[Charts.shareCard({ title: en ? "Source mix" : "توزيع المصادر", parts: cntRows.slice(0, 6).map((r) => ({ key: r.source, label: sourceName(r.source, en), value: r.leads })), en })].filter(Boolean),
          ...(cntRows.length
            ? [{
                kind: "bar_breakdown",
                title: en ? "Leads by source" : "الليدز حسب المصدر",
                rows: cntRows.slice(0, 6).map((r) => ({
                  key: String(r.source), label: sourceName(r.source, en), count: Number(r.leads || 0),
                  ...(dealsOf.get(r.source) ? { valueLabel: en ? `${r.leads} leads · ${dealsOf.get(r.source)} deals` : `${r.leads} ليد · ${dealsOf.get(r.source)} صفقة` } : {})
                }))
              }]
            : [])
        ],
        actions: [],
        links: allowsFeature(actor, "sources") ? [{ label: en ? "Open Sources" : "افتح المصادر", screen: "Sources", params: dates(range) }] : [],
        aiUsed: false
      };
    }
    if (!allowsFeature(actor, "sources")) {
      return {
        intent: "clarify",
        headline: en ? "Marketing source analytics require the Agency plan." : "تحليل مصادر الليدز متاح في باقة الشركات.",
        windowLabel: en ? "Plan feature" : "الباقة",
        cards: [],
        actions: [],
        links: [{ label: en ? "View Plan" : "صفحة الباقة", screen: "Plan", params: {} }],
        aiUsed: false
      };
    }
    const [rep, channels] = await Promise.all([
      LeadSources.report(pool, actor, { now }),
      Intake.listForAgency(pool, actor.agency_id).catch(() => [])
    ]);
    const disconnected = channels.filter((c) => !c.revoked_at && c.status === "disconnected").length;
    const rows = rep?.rows || [];
    const hit = sourceFilter ? rows.find((r) => r.source.toLowerCase() === sourceFilter.toLowerCase()) : null;
    const headline = hit
      ? (en ? `${hit.leads} lead(s) from ${hit.source} this month (${hit.deals} deals)` : `${hit.leads} ليد من ${sourceName(hit.source, en)} الشهر ده (${hit.deals} صفقة)`)
      : disconnected
        ? (en ? `${disconnected} lead intake disconnected · ${rep?.totals?.leads || 0} leads this month` : `${disconnected} قناة استقبال مفصولة · ${rep?.totals?.leads || 0} ليد الشهر ده`)
        : (en ? `Lead sources · ${rep?.totals?.leads || 0} leads (${rep?.totals?.deals || 0} deals)` : `مصادر الليدز · ${rep?.totals?.leads || 0} ليد (${rep?.totals?.deals || 0} صفقة)`);
    return {
      intent: "crm_sources",
      headline,
      windowLabel: rep?.month || "",
      cards: [
        ...[Charts.shareCard({ title: en ? "Source mix" : "توزيع المصادر", parts: rows.slice(0, 6).map((r) => ({ key: String(r.source), label: sourceName(r.source, en), value: r.leads })), en, link: { screen: "Sources", params: {} } })].filter(Boolean),
        {
          kind: "bar_breakdown",
          title: en ? "By source" : "حسب المصدر",
          rows: (hit ? [hit, ...rows.filter((r) => r !== hit)] : rows).slice(0, 5).map((r) => ({
            key: String(r.source || "unknown"),
            label: sourceName(r.source, en),
            count: Number(r.leads || 0),
            valueLabel: `${r.leads} · ${r.deals}d`,
            commission: Number(r.commission || 0),
            spend: r.spend != null ? Number(r.spend) : null,
            won: Number(r.deals || 0)
          }))
        }
      ],
      actions: [],
      links: [{ label: en ? "Open Sources" : "افتح المصادر", screen: "Sources", params: {} }],
      aiUsed: false
    };
  }
  if (route === "crm_leases") {
    const days = leaseDays(Router.normalize(cleanText), now);
    const soon = await Leases.list(pool, actor, { soon: true, days, now }).catch(() => []);
    return {
      intent: "crm_leases",
      headline: !soon.length
        ? (en ? `No leases ending within ${days} days` : `مفيش عقود إيجار هتخلص خلال ${days} يوم`)
        : en ? `${soon.length} lease(s) ending within ${days} days` : `${soon.length} عقد إيجار هيخلص خلال ${days} يوم`,
      windowLabel: en ? `Next ${days} days` : `الـ${days} يوم الجاية`,
      cards: [
        {
          kind: "metric_row",
          items: [{ label: en ? "Ending soon" : "قربت تخلص", value: soon.length, tone: soon.length ? "warn" : "ok" }]
        }
      ],
      actions: [],
      links: [{ label: en ? "Open Leases" : "افتح الإيجارات", screen: "Leases", params: days === 90 ? { soon: true } : {} }],
      aiUsed: false
    };
  }

  // crm_brief: executive snapshot (windowed when user asks today / week / month); personal scope for Solo.
  const personal = !isManagerOrOwner(actor) || !hasMultiBrokerScope(actor);
  const range = resolveRange(windowInfo, now, 30);
  if (windowInfo) {
    const sumActivity = async (r) =>
      (await Dash.brokerActivity(pool, actor.agency_id, { since: r.since, until: r.until }))
        .filter((b) => b.active !== false && (!personal || b.id === actor.id))
        .reduce(
          (t, b) => ({ calls: t.calls + Number(b.calls || 0), viewings: t.viewings + Number(b.viewings || 0), updates: t.updates + Number(b.updates || 0), leads: t.leads + Number(b.leads || 0), deals: t.deals + Number(b.deals || 0) }),
          { calls: 0, viewings: 0, updates: 0, leads: 0, deals: 0 }
        );
    // "Today" is compared with yesterday up to the same hour, not with all of yesterday.
    const whole = prevRange(range);
    const prior = windowInfo.key === "today" ? { ...whole, until: new Date(now.getTime() - DAY_MS) } : whole;
    const prevAgg = await sumActivity(prior);
    const agg = await sumActivity(range);
    // Booked = viewings due in the window, open or completed since; done = brokerActivity's completed viewings.
    // A team lead's or broker's own day counts only their own bookings (the broker scope).
    const booked = await bookedViewingsCount(pool, isManagerOrOwner(actor) ? actor : { ...actor, role: "broker" }, range);
    const money = personal ? null : await Promise.all([range, prior].map((r) =>
      Deals.dealsSummary(pool, actor, { from: r.since, to: r.until, closedOnly: true })));
    const followUps = windowInfo.key === "today"
      ? (await Leads.listLeads(pool, actor, { countOnly: true, dueToday: true, ...(personal ? { brokerId: actor.id } : {}) }, { now })).total
      : null;
    return {
      intent: "crm_brief",
      headline: personal
        ? (en ? "Your activity" : "نشاطك")
        : (en ? `Agency activity: ${agg.deals} deals · ${booked} showings booked · ${agg.calls} calls` : `نشاط الشركة: ${agg.deals} صفقة · ${booked} معاينة محجوزة · ${agg.calls} مكالمة`),
      windowLabel: en ? range.labelEn : range.labelAr,
      cards: [
        {
          kind: "metric_row",
          comparisonLabel: `${comparisonDates(whole, en)}${windowInfo.key === "today" ? (en ? ", up to this hour" : " لحد نفس الساعة") : ""}`,
          items: [
            withDelta({ label: en ? "Calls" : "مكالمات", value: agg.calls, tone: "neutral" }, agg.calls, prevAgg.calls),
            // No delta: last window's bookings have since turned done/cancelled, so a comparison would mislead.
            { label: en ? "Showings booked" : "معاينات محجوزة", value: booked, tone: "neutral" },
            ...(followUps === null ? [] : [{ label: en ? "Follow-ups still open" : "متابعات لسه مفتوحة", value: followUps, tone: "neutral" }]),
            withDelta({ label: en ? "Showings done" : "معاينات تمت", value: agg.viewings, tone: "neutral" }, agg.viewings, prevAgg.viewings),
            withDelta({ label: en ? "Updates" : "تحديثات", value: agg.updates, tone: "ok" }, agg.updates, prevAgg.updates),
            withDelta({ label: en ? "New leads" : "ليدز جديدة", value: agg.leads, tone: "neutral" }, agg.leads, prevAgg.leads),
            withDelta({ label: en ? "Deals" : "صفقات", value: agg.deals, tone: agg.deals ? "ok" : "neutral" }, agg.deals, prevAgg.deals),
            ...(money ? [withDelta({ label: en ? "Deal commission" : "عمولة الصفقات", value: money[0].commissionTotal, unit: "EGP", tone: "neutral" }, money[0].commissionTotal, money[1].commissionTotal)] : [])
          ]
        }
      ],
      actions: [],
      links: [
        !isManagerOrOwner(actor)
          ? { label: en ? "My follow-ups" : "متابعاتي", screen: "LeadsList", params: { tab: "due_today", broker: actor.id } }
          : { label: personal ? (en ? "Open My Stats" : "افتح إحصائياتي") : (en ? "Open Dashboard" : "افتح لوحة الأداء"), screen: "Dashboard", params: dates(range) },
        ...(booked ? [{ label: en ? "Open Calendar" : "افتح التقويم", screen: "Calendar", params: windowInfo?.key === "tomorrow" ? { tomorrow: true } : {} }] : [])
      ],
      nextContext: { job: "brief", window: windowInfo || null },
      aiUsed: false
    };
  }
  const d = await Dash.agencyDashboard(pool, actor, { days: 30, now });
  return {
    intent: "crm_brief",
    headline: personal
      ? (en ? `Your stats · ${d.deals.n} deals · ${d.overdue || 0} overdue` : `ملخصك · ${d.deals.n} صفقة · ${d.overdue || 0} متأخرة`)
      : (en ? `Agency brief · ${d.deals.n} deals · ${d.waitingOver1h || 0} waiting > 1h` : `ملخص الشركة · ${d.deals.n} صفقة · ${d.waitingOver1h || 0} مستني > ساعة`),
    windowLabel: en ? "Last 30 days" : "آخر 30 يوم",
    cards: [
      {
        kind: "metric_row",
        items: [
          { label: en ? "New leads" : "ليدز جديدة", value: Number(d.leads || 0), tone: "neutral" },
          ...(personal ? [] : [{ label: en ? "Waiting > 1h" : "مستني > ساعة", value: Number(d.waitingOver1h || 0), tone: d.waitingOver1h ? "critical" : "ok" }]),
          { label: en ? "Overdue" : "متأخرة", value: Number(d.overdue || 0), tone: d.overdue ? "critical" : "ok" },
          { label: en ? "Deals" : "صفقات", value: Number(d.deals?.n || 0), tone: d.deals?.n ? "ok" : "neutral" }
        ]
      },
      ...[Charts.trendCard({ title: en ? "New leads per week" : "الليدز الجديدة كل أسبوع", points: (d.weekly || []).map((value, i) => ({ label: d.weeklyRanges?.[i]?.label || "", value })), en, link: { screen: "Dashboard", params: dates(range) } })].filter(Boolean)
    ],
    actions: [],
    links: [{ label: personal ? (en ? "Open My Stats" : "افتح إحصائياتي") : (en ? "Open Dashboard" : "افتح لوحة الأداء"), screen: "Dashboard", params: dates(range) }],
    nextContext: { job: "brief", window: windowInfo || null },
    aiUsed: false
  };
}

/**
 * Executes a single assistant query across Resale units, Primary projects, or CRM/Executive reports.
 */
async function runOpenedNoFollowup(pool, actor, en) {
  if (Authz.isDataEntry(actor)) {
    return { intent: "clarify", headline: en ? "Try unit filters instead." : "جرّب فلاتر الوحدات.", cards: [], actions: [], links: [], aiUsed: false };
  }
  // The same list the app opens on tap: GET /leads?queue=opened-no-followup (services/leads.js).
  const { rows, total } = await Leads.listLeads(pool, actor, { queue: "opened-no-followup", limit: 10, offset: 0 });
  const opened = new Map();
  if (rows.length) {
    (await pool.query(
      "SELECT lead_id, MAX(last_opened_at) AS at FROM share_links WHERE agency_id = $1 AND lead_id = ANY($2::uuid[]) AND revoked_at IS NULL GROUP BY lead_id",
      [actor.agency_id, rows.map((r) => r.id)]
    )).rows.forEach((r) => opened.set(r.lead_id, r.at));
  }
  const canAssign = (isManagerOrOwner(actor) || isTeamLead(actor)) && allowsFeature(actor, "assignLeads");
  const canNudge = (isManagerOrOwner(actor) || isTeamLead(actor)) && hasMultiBrokerScope(actor);
  const recommendedBrokers = canAssign ? await recommendedForAgency(pool, actor, new Set()) : [];
  return {
    intent: "crm_opened_no_followup",
    headline: en ? `Offer link opened · ${total} without follow-up` : `فتحوا العرض ومحدش تابع · ${total}`,
    windowLabel: en ? "Offer link opened (grouped by client)" : "فتح رابط العرض (مجمّع حسب الليد)",
    cards: [
      ...(canNudge ? await HelperAnswers.byBroker(pool, actor, { queue: "opened-no-followup" }, { title: en ? "Opened, no follow-up" : "فتح العرض من غير متابعة", en, now: new Date() }) : []),
      {
        kind: "stuck_leads",
        queue: "opened-no-followup",
        total,
        recommendedBrokers,
        canAssign,
        canNudge,
        items: rows.map((l) => ({
          ref: `L-${String(l.ref).padStart(4, "0")}`,
          name: l.name || null,
          stage: l.stage,
          version: Number(l.version || 1),
          assignee: l.assignee_name || null,
          assigneeId: l.assigned_broker_id || null,
          ...(opened.get(l.id) ? { note: `${en ? "Opened" : "فتح العرض"} ${new Date(opened.get(l.id)).toLocaleString(en ? "en-GB" : "ar-EG-u-nu-latn", { timeZone: "Africa/Cairo", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}` } : {}),
          createdAt: opened.get(l.id) ? new Date(opened.get(l.id)).toISOString() : null,
          lastAutoReminderAt: lastAutoReminderAt(l)
        }))
      }
    ],
    actions: [],
    links: [{ label: en ? "Sent offers" : "الروابط المرسلة", screen: "Links", params: { opened: true } }],
    aiUsed: false
  };
}

async function runApproachingSla(pool, actor, now, en) {
  const rules = await LeadRules.getRules(pool, actor.agency_id);
  // The same list the app opens on tap: GET /leads?queue=approaching-sla (services/leads.js).
  const { rows, total } = await Leads.listLeads(pool, actor, { queue: "approaching-sla", limit: 10, offset: 0 }, { now });
  const canAssign = (isManagerOrOwner(actor) || isTeamLead(actor)) && allowsFeature(actor, "assignLeads");
  const canNudge = (isManagerOrOwner(actor) || isTeamLead(actor)) && hasMultiBrokerScope(actor);
  const recommendedBrokers = canAssign ? await recommendedForAgency(pool, actor, new Set()) : [];
  return {
    intent: "crm_approaching_sla",
    headline: !total
      ? (en ? "No lead is close to the reply limit" : "مفيش ليدز قربت على وقت الرد")
      : rules.enabled
      ? (en ? `${total} lead(s) close to the reply limit` : `${total} ليد قربوا على وقت الرد`)
      : (en ? `${total} lead(s) waiting 40–59 min` : `${total} ليد مستنيين من 40 لـ 59 دقيقة`),
    windowLabel: rules.enabled ? (en ? "Agency SLA deadline" : "حسب قاعدة SLA") : (en ? "Waiting 40–59 min" : "انتظار 40–59 دقيقة"),
    cards: !total ? [] : [
      ...(canNudge ? await HelperAnswers.byBroker(pool, actor, { queue: "approaching-sla" }, { title: en ? "Near the deadline" : "قربوا على الميعاد", en, now: now }) : []),
      {
        kind: "stuck_leads",
        queue: "approaching-sla",
        total,
        recommendedBrokers,
        canAssign,
        canNudge,
        items: rows.map((l) => {
          const ts = rules.enabled ? l.response_due_at : l.created_at;
          return {
            ref: `L-${String(l.ref).padStart(4, "0")}`,
            name: l.name || null,
            stage: l.stage,
            version: Number(l.version || 1),
            assignee: l.assignee_name || null,
            assigneeId: l.assigned_broker_id || null,
            createdAt: ts ? new Date(ts).toISOString() : null,
            lastAutoReminderAt: lastAutoReminderAt(l)
          };
        })
      }
    ],
    actions: [],
    links: !total ? [] : [{ label: en ? "More details" : "تفاصيل أكتر", screen: "LeadsList", params: { queue: "approaching-sla" } }],
    aiUsed: false
  };
}

async function runStuckBrokers(pool, actor, routeInfo, now, en) {
  if (!isManagerOrOwner(actor) && !isTeamLead(actor)) {
    return {
      intent: "clarify",
      notForRole: true,
      headline: en ? "Team next-step rankings are limited to managers and team leads." : "ترتيب البروكرز متاح للمديرين وقادة الفرق بس.",
      windowLabel: en ? "Access scope" : "الصلاحيات",
      cards: [],
      actions: [],
      links: [{ label: en ? "My leads" : "الليدز بتوعي", screen: "LeadsList", params: {} }],
      aiUsed: false
    };
  }
  if (!hasMultiBrokerScope(actor)) {
    return {
      intent: "clarify",
      headline: en ? "Team next-step rankings require adding teammates to your workspace." : "ترتيب البروكرز متاح لما تضيف أعضاء للفريق.",
      windowLabel: en ? "Personal workspace" : "مساحة عمل فردية",
      cards: [],
      actions: [],
      links: [
        { label: en ? "My Stats" : "إحصائياتي", screen: "Dashboard", params: {} },
        { label: en ? "Plan" : "الباقة", screen: "Plan", params: {} }
      ],
      aiUsed: false
    };
  }
  const range = resolveRange(routeInfo.windowInfo, now, 30);
  const allRows = await Dash.brokerActivity(pool, actor.agency_id, { since: range.since, until: range.until });
  let scopedIds = null;
  if (isTeamLead(actor) && !isManagerOrOwner(actor)) {
    const { rows: mem } = await pool.query("SELECT id FROM brokers WHERE agency_id = $1 AND (id = $2 OR team_lead_id = $2)", [actor.agency_id, actor.id]);
    scopedIds = new Set(mem.map((r) => r.id));
  }
  const active = allRows
    .filter((b) => b.active !== false && (!scopedIds || scopedIds.has(b.id)))
    .sort((a, b) => Number(b.noNextStep || 0) - Number(a.noNextStep || 0) || Number(b.open || 0) - Number(a.open || 0) || a.name.localeCompare(b.name));
  const total = active.reduce((n, b) => n + Number(b.noNextStep || 0), 0);
  const stuck = active.filter((b) => Number(b.noNextStep) > 0).slice(0, 8);
  return {
    intent: "crm_stuck_brokers",
    headline: en ? `${total} open lead(s) without next step` : `${total} ليد مفتوح بدون خطوة جاية`,
    windowLabel: en ? "Open leads now" : "الليدز المفتوحة دلوقتي",
    cards: stuck.length ? [{
      kind: "bar_breakdown",
      title: en ? "Without a next step, by broker" : "من غير خطوة جاية لكل بروكر",
      rows: stuck.map((b) => ({ key: String(b.id), label: b.name, count: Number(b.noNextStep), link: { screen: "LeadsList", params: { broker: b.id } } }))
    }] : [],
    actions: [],
    links: isManagerOrOwner(actor) ? [{ label: en ? "Open Dashboard" : "لوحة الأداء", screen: "Dashboard", params: dates(range) }] : [],
    aiUsed: false
  };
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

async function runClientMatches(pool, actor, routeInfo, text, en) {
  const lang = en ? "en" : "ar";
  const Card = require("../domain/leadCard");
  const LeadRequests = require("./leadRequests");
  const open = await require("./leadScope").open(pool, actor);
  const { rows } = await pool.query(
    `SELECT s.filters, l.id, l.ref, l.name, l.agency_id, l.assigned_broker_id, b.name AS broker_name, b.team_lead_id AS assignee_team_lead_id
       FROM saved_searches s JOIN leads l ON l.id = s.lead_id AND l.agency_id = s.agency_id
       LEFT JOIN brokers b ON b.id = l.assigned_broker_id AND b.agency_id = l.agency_id
      WHERE ${Vis.leads("l")} AND s.agency_id = $1 AND s.fulfilled_at IS NULL AND l.stage NOT IN ${Stages.CLOSED_SQL}
      ORDER BY l.last_activity_at DESC, s.id LIMIT 300`,
    [actor.agency_id]
  );
  const mine = rows.filter((r) => Authz.canViewLead(actor, r, open)).map((r) => ({ ...r, filters: SearchLink.sanitizeFilters(r.filters) }));
  let fits = () => true;
  let label = "";
  let unit = null;
  if (routeInfo.unitCode) {
    const code = String(routeInfo.unitCode).replace(/-/g, "").toUpperCase();
    unit = (await pool.query(`SELECT l.id, l.code FROM listings l WHERE ${Vis.units("l")} AND l.agency_id = $1 AND upper(replace(l.code, '-', '')) = $2 LIMIT 1`, [actor.agency_id, code])).rows[0] || null;
    label = unit?.code || routeInfo.unitCode;
    const Fx = require("./fx");
    const fx = await Fx.loadRates(pool, actor.agency_id);
    const ok = new Set();
    if (unit) {
      for (const r of mine) {
        const { sql, params } = Search.buildSearchQuery(actor.agency_id, { filters: r.filters }, { onlyIds: [unit.id], limit: 1, fx });
        if ((await pool.query(sql, params)).rows.length) ok.add(r);
      }
    }
    fits = (r) => ok.has(r);
  } else {
    // "مين من الليدز" is the question, not a place to look for.
    const asked = require("../domain/franco").toArabic(text).replace(/مين\s+(?:(?:من\s+)?(?:ال)?(?:ليدز|عملاء)|بيدور(?:\s+(?:على|علي))?|طالب)\s*/, "");
    const want = Q.fallbackParse(asked)?.filters || {};
    const keys = (f) => (f.places || []).map((p) => `${p.kind}:${p.key}`);
    // A range the request leaves empty is no constraint; the asked range and the request's range must overlap.
    const overlap = (rMin, rMax, wMin, wMax) => (rMax ?? Infinity) >= (wMin ?? 0) && (rMin ?? 0) <= (wMax ?? Infinity);
    const all = (need, have) => !need.length || need.some((k) => have.includes(k));
    fits = (r) =>
      all(want.property_types || [], r.filters.property_types || []) && all(keys(want), keys(r.filters)) && (!want.listing_type || r.filters.listing_type === want.listing_type)
      && (!(want.property_types || []).length || (r.filters.property_types || []).length) && (!keys(want).length || keys(r.filters).length)
      && overlap(r.filters.bedrooms_min, r.filters.bedrooms_max, want.bedrooms_min, want.bedrooms_max) && overlap(r.filters.price_min, r.filters.price_max, want.price_min, want.price_max);
    label = Card.requestSummary(SearchLink.sanitizeFilters(want), lang);
  }
  const byLead = new Map();
  for (const r of mine) if (fits(r) && !byLead.has(r.id)) byLead.set(r.id, r);
  const hits = [...byLead.values()];
  const items = [];
  for (const r of hits.slice(0, 5)) {
    items.push({
      ref: Card.refLabel(r.ref),
      name: r.name || null,
      brokerName: r.broker_name || null,
      brokerId: r.assigned_broker_id || null,
      wants: Card.requestSummary(r.filters, lang),
      matchCount: (await LeadRequests.currentMatches(pool, actor.agency_id, r.filters, { limit: 1 })).total
    });
  }
  const total = hits.length;
  const subject = unit || !routeInfo.unitCode ? label : routeInfo.unitCode;
  return {
    intent: "crm_client_matches",
    headline: routeInfo.unitCode && !unit
      ? (en ? `No unit with code ${routeInfo.unitCode}.` : `مفيش وحدة بالكود ${routeInfo.unitCode}.`)
      : total
        ? (routeInfo.unitCode ? (en ? `${total} client(s) whose request fits ${subject}` : `${total} ليد طلبه يناسب ${subject}`) : (en ? `${total} client(s) want ${subject || "this"}` : `${total} ليد طالب ${subject || "ده"}`))
        : (en ? "No client has a saved request like that." : "مفيش ليد عنده طلب زي كده."),
    windowLabel: en ? "Open client requests" : "طلبات الليدز المفتوحة",
    understood: { job: "client_matches", market: null, appliedFilters: label ? [label] : [], exclusions: [], unsupportedFilters: [] },
    cards: [{ kind: "client_matches", title: en ? "Clients who want this" : "الليدز اللي طالبين ده", total, queue: null, items }, ...brokerBars(items, en)],
    actions: [],
    links: [{ label: en ? "Client requests" : "طلبات الليدز", screen: "ClientRequests", params: {} }],
    aiUsed: false
  };
}

async function runOwnerPerformance(pool, actor, { route, rosterKind, subjects, windows, leadActivity, selectedBroker, sameAction, askedText }, en) {
  const answer = (headline, windowLabel, cards = [], intent = route) => ({
    intent, headline, windowLabel, cards, actions: [], links: [], aiUsed: false
  });
  const clarify = (enText, arText) => answer(en ? enText : arText, "", [], "clarify");
  if (!isManagerOrOwner(actor)) {
    return {
      ...clarify("Agency performance comparisons are available to agency owners and managers.", "مقارنات أداء الشركة متاحة لصاحب الشركة والمديرين."),
      notForRole: true
    };
  }
  if (route === "crm_performance_compare" && !windows.length) {
    return clarify("Which periods or people should I compare? Try this month vs last month, or the last 3 months.", "تحب تقارن مين أو أنهي فترة؟ جرب الشهر ده مقابل الشهر اللي فات، أو آخر ٣ شهور.");
  }

  const { rows: roster } = await pool.query(
    "SELECT id, name, lower(role) AS role, team_lead_id, is_active FROM brokers WHERE agency_id = $1 ORDER BY name",
    [actor.agency_id]
  );
  const teams = roster.filter((b) => b.role === "team_lead");
  if (route === "crm_roster_count") {
    const brokers = roster.filter((b) => b.role === "broker" || b.role === "agent");
    const members = rosterKind === "teams" ? teams : brokers;
    const label = rosterKind === "teams" ? (en ? "Active teams" : "الفرق النشطة") : (en ? "Active brokers" : "البروكرز النشطين");
    const active = members.filter((b) => b.is_active).length;
    return {
      ...answer(`${label} · ${active}`, en ? "Current roster" : "الفريق الحالي", [
        { kind: "metric_row", items: [{ label, value: active }, ...(members.length > active ? [{ label: en ? "Total on roster" : "الإجمالي المسجل", value: members.length }] : [])] }
      ]),
      links: [{ label: en ? "Team" : "الفريق", screen: "Team", params: {} }]
    };
  }

  const scopes = [];
  for (const subject of subjects) {
    if (!subject || /^(?:(?:our |the )?agency(?: performance)?|company|الشركه|المكتب|شركتنا|مكتبنا)$/.test(subject)) {
      scopes.push(hasMultiBrokerScope(actor) ? { label: en ? "Agency" : "الشركة", ids: null } : { label: actor.name, ids: [actor.id] });
      continue;
    }
    if (!hasMultiBrokerScope(actor)) return clarify("Named scopes require a team workspace.", "اختيار بروكر أو فريق محتاج مساحة عمل فيها فريق.");
    const team = /^(?:team|فريق|تيم)\s+/.test(subject);
    const name = subject.replace(/^(?:team|فريق|تيم|broker|بروكر|وسيط)\s+/, "");
    const people = team ? teams : roster.filter((b) => b.role !== "data_entry");
    const matches = Router.pickBrokers(people, name, selectedBroker);
    // Two people fit the name: buttons to pick one, not a list to retype from.
    if (matches.length > 1) return buildDisambiguateResponse({ queryText: askedText, rawBroker: name, matches, en, sameAction });
    if (matches.length !== 1) {
      const near = !matches.length && didYouMean({ people, raw: name, queryText: askedText, en, sameAction });
      if (near) return near;
      const choices = matches.map((b) => b.name).join(en ? ", " : "، ");
      return choices
        ? clarify(`Which "${name}" do you mean? ${choices}`, `تقصد أنهي "${name}"؟ ${choices}`)
        : clarify(`I couldn't find "${name}". Use their roster name.`, `ملقتش "${name}". اكتب الاسم المسجل في الفريق.`);
    }
    const [match] = matches;
    scopes.push({
      label: team ? (en ? `${match.name}'s team` : `فريق ${match.name}`) : match.name,
      ids: team ? roster.filter((b) => b.id === match.id || b.team_lead_id === match.id).map((b) => b.id) : [match.id]
    });
  }

  if (leadActivity) {
    const [scope] = scopes;
    const [window] = windows;
    // "How many leads": the open load now, and how many of the current ones arrived in the period. No all-time total.
    const assigned = leadActivity === "assigned";
    const filter = { kind: leadActivity, ids: scope.ids, from: new Date(window.from).toISOString(), to: new Date(window.to).toISOString() };
    const counts = await Evidence.totals(pool, actor, filter);
    if (assigned) {
      const open = await Evidence.totals(pool, actor, { kind: "open", ids: scope.ids });
      const person = scope.ids?.length === 1 ? { broker: scope.ids[0] } : null;
      const leadsLabel = en ? `${scope.label}'s leads` : `ليدز ${scope.label}`;
      return {
        ...answer(`${scope.label} · ${open.n} ${en ? "open leads" : "ليد مفتوح"}`, en ? window.labelEn : window.labelAr, [{
          kind: "metric_row",
          items: [
            { label: en ? "Open now" : "مفتوحة دلوقتي", value: open.n, evidence: { kind: "open", ids: scope.ids } },
            { label: en ? "New in this period" : "جديدة في الفترة", value: counts.total, evidence: filter }
          ]
        }]),
        links: person ? [
          { label: leadsLabel, screen: "LeadsList", params: person },
          ...(counts.total ? [{ label: en ? "New in this period" : "الجديدة في الفترة", screen: "LeadsList", params: { ...person, period: { days: "custom", from: filter.from, to: filter.to } } }] : [])
        ] : []
      };
    }
    const created = leadActivity === "created";
    const label = created ? (en ? "Leads added" : "الليدز اللي اتضافت") : (en ? "Completed follow-ups" : "المتابعات اللي خلصت");
    return answer(`${scope.label} · ${counts.n} ${label}`, en ? window.labelEn : window.labelAr, [{
      kind: "metric_row",
      items: [
        { label, value: counts.n, evidence: filter },
        ...(!created ? [{ label: en ? "Distinct leads" : "عدد الليدز", value: counts.clients, evidence: { ...filter, kind: "followed_up_leads" } }] : [])
      ]
    }]);
  }

  const periods = [...windows].sort((a, b) => a.from - b.from);
  const cards = [];
  const metrics = [
    ["deals", en ? "Closed deals" : "الصفقات المقفولة"],
    ["value", en ? "Deal value" : "قيمة الصفقات", "EGP"],
    ["commission", en ? "Recorded commission" : "العمولة المسجلة", "EGP"]
  ];
  const dates = (period) => dayRange(period.from, new Date(period.to.getTime() - 1), en);
  for (const scope of scopes) {
    let previous;
    let previousPeriod;
    const points = [];
    for (const period of periods) {
      const filter = { kind: "deals", ids: scope.ids, from: period.from.toISOString(), to: period.to.toISOString() };
      const total = await Evidence.totals(pool, actor, filter);
      const title = `${scope.label} · ${dates(period)}`;
      cards.push({
        kind: "metric_row", title,
        ...(previousPeriod && { comparisonLabel: comparisonDates(previousPeriod, en) }),
        items: metrics.map(([key, label, unit]) => withDelta({ label, value: Number(total[key]), evidence: filter, ...(unit && { unit }) }, Number(total[key]), previous && Number(previous[key])))
      });
      points.push({ label: period.labelEn === period.labelAr ? period.labelEn : dates(period), value: total.deals });
      previous = total;
      previousPeriod = period;
    }
    if (points.length >= 3) {
      const chart = Charts.trendCard({ title: `${scope.label} · ${en ? "Closed deals" : "الصفقات المقفولة"}`, points, en });
      chart.direction = "flat";
      chart.directionLabel = "";
      chart.changePct = null;
      chart.summary = `${chart.title} · ${points.map(({ label, value }) => `${label}: ${value}`).join(" · ")}`;
      cards.push(chart);
    }
  }
  // One subject over two periods: say which way it went.
  let verdict = null;
  if (scopes.length === 1 && periods.length === 2) {
    const [before, after] = cards.map((c) => c.items[0].value);
    const diff = after - before;
    verdict = en
      ? `${after} closed deals vs ${before} · ${diff ? `${Math.abs(diff)} ${diff > 0 ? "more" : "fewer"}` : "same"}`
      : `${after} صفقة مقابل ${before} · ${diff ? `${diff > 0 ? "أكتر" : "أقل"} بـ${Math.abs(diff)}` : "زي بعض"}`;
  }
  // Open the compared dates. One broker or the whole agency opens the deals themselves, so the numbers match;
  // the Deals screen has no filter for a team or several people, so those open the dashboard.
  const span = { from: periods[0].from.toISOString(), to: periods[periods.length - 1].to.toISOString() };
  const [only] = scopes;
  const link = scopes.length === 1 && (!only.ids || only.ids.length === 1)
    ? { label: en ? "View deals" : "شوف الصفقات", screen: "Deals", params: { ...span, closedOnly: true, ...(only.ids && { brokerId: only.ids[0], brokerRole: "closer" }) } }
    : { label: en ? "Open dashboard" : "افتح لوحة الأداء", screen: "Dashboard", params: span };
  return {
    ...answer(verdict || (en ? "Closed deal performance" : "أداء الصفقات المقفولة"), en ? "Cairo dates" : "التواريخ بتوقيت القاهرة", cards),
    links: [link]
  };
}

function clientLookupAnswer(rows, selection, safeMode, lang) {
  const en = lang === "en";
  const lead = selection ? rows.find((r) => r.id === selection) : rows.length === 1 ? rows[0] : null;
  const ref = lead && `L-${String(lead.ref).padStart(4, "0")}`;
  return {
    intent: "lead_lookup", modeUsed: safeMode, aiUsed: false, cards: [],
    headline: lead ? [lead.name || ref, stageLabel(lead.stage, lang), lead.assignee_name].filter(Boolean).join(" · ")
      : rows.length && !selection ? (en ? "Which client do you mean?" : "تقصد أنهي عميل؟")
        : (en ? "No matching client is available." : "ملقيناش عميل مطابق."),
    ...(lead ? { links: [{ screen: "Lead", label: en ? "Open client" : "افتح الليد", params: { ref } }] } : {}),
    ...(!lead && rows.length && !selection ? {
      awaitingSelection: true,
      choices: rows.slice(0, 10).map((r) => ({
        id: r.id,
        label: [r.name, stageLabel(r.stage, lang), r.assignee_name, `L-${String(r.ref).padStart(4, "0")}`].filter(Boolean).join(" · ")
      }))
    } : {})
  };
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

async function queryInner(pool, { AI, actor, agency = null, text, mode = "auto", previousContext = null, homeContext = null, now = new Date(), voicePaid = false, freeAi = false, noAi = false, selection = null, actionId = null }) {
  // No credits or read-only: the fixed answers still run, the AI never does (every AI call throws and the quick reader answers).
  if (noAi) AI = { generateWithCascade: async () => { throw Object.assign(new Error("no credits"), { code: "PLAN_QUOTA_EXCEEDED" }); } };
  const en = langOf(actor) === "en";
  const lang = en ? "en" : "ar";
  const safeMode = Router.MODES.includes(mode) ? mode : "auto";
  const originalText = await guideWording(pool, actor, String(text || "").trim().slice(0, 500));
  const askedText = selection === "unit:find" ? `وحدات: ${originalText}` : selection === "unit:clients" ? `ليدز: ${originalText}` : originalText;
  const cleanText = Router.splitForcePrefix(askedText).text; // "وحدات:" / "ليدز:" prefix cut off
  const selectedBroker = freeAi && typeof selection === "string" && selection.startsWith("broker:") ? selection.slice(7) : null;
  if (!cleanText) return { error: "empty" };
  if (freeAi && /^(?:delete|erase|merge|امسح|احذف|ادمج)(?:\s|$)/.test(Router.normalize(cleanText))) {
    return { intent: "clarify", modeUsed: safeMode, headline: en ? "Search cannot delete or merge records." : "الحذف والدمج مش متاحين من البحث.", cards: [], aiUsed: false };
  }
  // "Add lead": no write here. The app opens its own new-client form from this link (screen NewLead, see the app contract note).
  const newLead = /^(?:add (?:a )?(?:new )?(?:lead|client)|(?:ضيف|أضف|اضف|ضيفلي) (?:ليد|عميل)(?: جديد)?)(?:\s+(?:named|اسمه|اسمها)\s+([\p{L}][\p{L}\p{M} '\-]{0,79}))?[.!؟?]*$/iu.exec(cleanText);
  if (freeAi && safeMode === "auto" && !ViewGuard.active() && !Authz.isDataEntry(actor) && newLead) {
    return {
      intent: "open_form", modeUsed: safeMode, aiUsed: false, cards: [],
      headline: en ? "Open the new client form." : "افتح فورم الليد الجديد.",
      links: [{ screen: "NewLead", label: en ? "New lead" : "ليد جديد", params: newLead[1] ? { name: newLead[1].trim() } : {} }]
    };
  }
  if (freeAi && !ViewGuard.active() && safeMode === "auto" && !Authz.isDataEntry(actor)) {
    const preview =(await require("./helperCommands").preview(pool, actor, cleanText, { en, selection })) ||
      (await require("./leadCommand").fixedPreview(pool, actor, cleanText, { en, selection }));
    if (preview) return { ...preview, modeUsed: safeMode };
    const openLead = /^(?:(?:open|show)(?: me)?(?: the)? (?:lead|client)(?: card(?: for)?)?|(?:افتح|وريني) (?:ملف(?: (?:العميل|الليد))?|العميل|الليد))\s+(.+)$/i.exec(cleanText);
    // "show the lead pipeline" is a fixed question, not a client named "pipeline".
    if (openLead && !HelperQuestions.read(Router.normalize(cleanText))) {
      const q = openLead[1].trim().replace(/[؟?]+$/, "");
      const rows = /\p{L}/u.test(q) && !/^L-\d+$/i.test(q)
        ? await Leads.findByName(pool, actor, q)
        : (await Leads.listLeads(pool, actor, { q, limit: 10, nameLookup: true }, { now })).rows;
      return clientLookupAnswer(rows, selection, safeMode, lang);
    }
    // "هات/فين/العميل/ليد <name>" or a bare L-ref. Falls through when nobody matches: "فين" may mean something else.
    const asked = /^(?:(?:(?:هات|فين)\s+)?(?:العميل|الليد|ليد)|هات|فين)\s+(.+?)[؟?]*$|^(L-\d+)$/i.exec(cleanText);
    if (asked && !HelperQuestions.read(Router.normalize(cleanText))) {
      const q = (asked[1] || asked[2]).trim();
      const rows = /^L-\d+$/i.test(q)
        ? (await Leads.listLeads(pool, actor, { q, limit: 10, nameLookup: true }, { now })).rows
        : await Leads.findByName(pool, actor, q);
      if (rows.length) return clientLookupAnswer(rows, selection, safeMode, lang);
    }
    if (/^(?:assign|reassign|remind me|nudge|log (?:a |the )?call|cancel (?:the |a )?(?:viewing|showing)|schedule (?:a |the )?(?:viewing|showing|follow[ -]?up)|عين|فكرني|حدد معاينه|الغي معاينه|خلصت متابعه|كلمت(?!\s+كام))(?:\s|$)/.test(Router.normalize(cleanText))) {
      return {
        intent: "clarify", modeUsed: safeMode, aiUsed: false, cards: [],
        headline: en ? "Open the lead to make this update." : "افتح الليد عشان تعمل التعديل ده.",
        links: [{ screen: "LeadsList", label: en ? "More details" : "تفاصيل أكتر", params: {} }]
      };
    }
  }

  const dashboardQuestion = Router.normalize(cleanText);
  if (safeMode !== "unit" && Authz.isDataEntry(actor) && HelperQuestions.readWithSpelling(dashboardQuestion)) {
    return { intent: "clarify", modeUsed: safeMode, notForRole: true,
      headline: en ? "Your role does not see lead reports." : "دورك مش بيشوف تقارير الليدز.", cards: [], actions: [], links: [], aiUsed: false };
  }
  const fallbackChoices = [
    { id: "question:funnel", label: en ? "Open lead funnel" : "الفانل بتاع الليدز المفتوحة", key: "funnel" },
    { id: "question:day", label: en ? "My day" : "ورايا إيه النهارده؟", key: "day" },
    { id: "question:followups_late", label: en ? "Overdue follow-ups" : "المتابعات المتأخرة", key: "followups_late" }
  ];
  const newLeadChoices = [
    { id: "question:new_stage", label: en ? "Currently in New" : "لسه في مرحلة جديد", key: "stage", stage: "new" },
    { id: "question:new_today", label: en ? "Added today" : "اتضافوا النهارده", key: "new_leads", window: "today" },
    { id: "question:new_week", label: en ? "Added in the last 7 days" : "اتضافوا آخر 7 أيام", key: "new_leads", window: "custom", when: "last 7 days" }
  ];
  const mine = /(?:^|\s)(?:my|عندي|بتوعي|عليا)(?:\s|$)/.test(dashboardQuestion);
  const chosen = freeAi && !Authz.isDataEntry(actor) && [...fallbackChoices, ...newLeadChoices].find((choice) => choice.id === selection);
  const respond = async (question) => ({ ...(await HelperAnswers.answer(pool, actor, { ...question, mine: question.mine || homeContext?.scope === "me" }, { en, now, stageLabel: (stage) => stageLabel(stage, lang) })), modeUsed: safeMode });
  if (chosen) return respond({ ...chosen, mine });
  const dateOnly = dashboardQuestion.replace(/^(?:طب|طيب|what about)\s+/, "").replace(/[؟?]$/, "");
  if (freeAi && !Authz.isDataEntry(actor) && previousContext?.job === "helper_arrivals" &&
      Date.parse(previousContext.expiresAt) > now.getTime() && /^(?:الاسبوع اللي فات|last week|الاسبوع ده|this week|امبارح|yesterday|النهارده|today)$/.test(dateOnly)) {
    const question = HelperQuestions.read(`جالنا كام ليد ${dateOnly}`);
    if (question?.window) return respond({ ...question, mine: previousContext.mine === true });
  }
  const explicitDates = Router.extractTimeWindow(dashboardQuestion, now);
  const queueText = dashboardQuestion.replace(/^(?:show|what are|which are)\s+/, "").replace(/[؟?]$/, "");
  const liveTabs = {
    "today's calls": "calls_today", "today’s calls": "calls_today", "calls due today": "calls_today",
    "overdue calls": "overdue_calls", "what calls are overdue": "overdue_calls",
    "showings left today": "viewings_today", "معاينات باقي النهارده": "viewings_today", "overdue viewings": "overdue_viewings", "overdue showings": "overdue_viewings", "مكالمات النهارده": "calls_today",
    "مكالمات متاخره": "overdue_calls", "مكالمات متأخرة": "overdue_calls"
  };
  if (safeMode !== "unit" && !Authz.isDataEntry(actor) && Object.hasOwn(liveTabs, queueText)) {
    const tab = liveTabs[queueText];
    const scope = homeContext?.scope;
    const member = Authz.isTeamLead(actor) && scope !== "me";
    const own = scope === "me" || (!Authz.isManager(actor) && !member);
    const filter = member ? { teamLeadId: "members" } : own ? { brokerId: actor.id } : {};
    const service = require("./leads");
    const count = await service.listLeads(pool, actor, { ...filter, ...service.HOME_CALL_TABS[tab], countOnly: true }, { now });
    const names = {
      calls_today: ["Today’s calls", "مكالمات النهارده"], overdue_calls: ["Overdue calls", "مكالمات متأخرة"],
      viewings_today: ["Today’s showings", "معاينات النهارده"], overdue_viewings: ["Overdue showings", "معاينات متأخرة"]
    };
    return {
      intent: "crm_leads", modeUsed: safeMode, headline: names[tab][en ? 0 : 1] + ": " + count.total,
      cards: [
        ...(own ? [] : await HelperAnswers.byBroker(pool, actor, { ...filter, ...service.HOME_CALL_TABS[tab] }, { tab, title: names[tab][en ? 0 : 1], en, now })),
        ...(tab === "overdue_viewings" ? await HelperAnswers.lateShowings(pool, actor, filter, { en, now }) : [])
      ],
      actions: [], aiUsed: false,
      links: count.total > 0 ? [{ label: `${names[tab][en ? 0 : 1]} · ${count.total}`,
        // Overdue showings open the calendar's own list, which has each showing's date.
        ...(tab === "overdue_viewings"
          ? HelperAnswers.lateCalendar(actor, names[tab][en ? 0 : 1], { own })
          : { screen: "LeadsList", params: { tab, label: names[tab][en ? 0 : 1], ...(member ? { team: "members" } : own ? { broker: actor.id } : {}) } }) }] : []
    };
  }
  if (safeMode !== "unit" && Authz.isTeamLead(actor) &&
      /\bteam\b|(?:فريقي|الفريق)/.test(dashboardQuestion) &&
      /commission|financial|revenue|money|target|عمول|فلوس|تارجت/.test(dashboardQuestion)) {
    return {
      intent: "clarify", modeUsed: safeMode, notForRole: true,
      headline: en ? "Your personal finances and targets are available in Me." : "فلوسك وأهدافك الشخصية موجودة في أنا.",
      cards: [], actions: [], links: [], aiUsed: false
    };
  }
  if (safeMode !== "unit" &&
      /^(?:show )?(?:(?:my|team|agency) )?cold[- ]call (?:outputs?|leads|units)(?:\s+(?:in|for|over|last|past).*)?[؟?]?$/.test(dashboardQuestion)) {
    const asked = /^team /.test(dashboardQuestion) ? "team" : /^(?:show )?my /.test(dashboardQuestion) ? "me" : homeContext?.scope;
    const scope = asked === "team" && Authz.isTeamLead(actor) ? "team"
      : asked !== "me" && Authz.isManager(actor) ? "agency" : "me";
    const dates = explicitDates || homeContext;
    const range = Router.resolveInterval({ from: dates?.from, to: dates?.to, now, days: 7 });
    if (range.error) return { error: range.error };
    const filters = { scope, from: range.from.toISOString(), to: range.to.toISOString() };
    const summary = await require("./homePerformance").coldOutputs(pool, actor, scope, filters);
    return {
      intent: "crm_cold_calls", modeUsed: safeMode, headline: en ? "Cold-call outputs" : "نتائج قوائم المكالمات",
      windowLabel: answerDates(range, en),
      cards: [{ kind: "bar_breakdown", title: en ? "Cold-call outputs" : "نتائج قوائم المكالمات", rows: [["lead_created", en ? "Leads" : "ليدز", summary.leads], ["unit_created", en ? "Units" : "وحدات", summary.units]]
        .map(([kind, label, count]) => ({ key: kind, label, count, link: { screen: "ColdCallOutputs", params: { ...filters, kind } } })) }],
      actions: [], aiUsed: false,
      links: [
        { label: (en ? "Leads: " : "ليدز: ") + summary.leads, screen: "ColdCallOutputs", params: { ...filters, kind: "lead_created" } },
        { label: (en ? "Units: " : "وحدات: ") + summary.units, screen: "ColdCallOutputs", params: { ...filters, kind: "unit_created" } }
      ]
    };
  }
  const cashQuestion = /^(?:show )?(?:agency )?money (received|paid)(?:\s+(?:in|for|over|last|past).*)?[؟?]?$/.exec(dashboardQuestion);
  const commissionQuestion = /^(?:show )?(?:(agency) booked commission|(my) deal commission share|booked commission)(?:\s+(?:in|for|over|last|past).*)?[؟?]?$/.exec(dashboardQuestion);
  if (safeMode !== "unit" && (cashQuestion || commissionQuestion) && !Authz.isDataEntry(actor)) {
    const dates = explicitDates || homeContext;
    const resolved = Router.resolveInterval({ from: dates?.from, to: dates?.to, now, days: 7 });
    if (resolved.error) return { error: resolved.error };
    const range = { from: resolved.from.toISOString(), to: resolved.to.toISOString() };
    const Performance = require("./homePerformance");
    const agency = Authz.isAgencyOwner(actor) && (Boolean(cashQuestion || commissionQuestion?.[1]) ||
      (homeContext?.scope !== "me" && !commissionQuestion?.[2]));
    const allowed = cashQuestion || commissionQuestion?.[1] ? agency
      : homeContext?.scope !== "team" || Boolean(commissionQuestion?.[2]);
    if (!allowed) return { intent: "clarify", modeUsed: safeMode, notForRole: true,
      headline: en ? "This report is available to the agency owner." : "التقرير ده متاح لمالك الشركة.",
      cards: [], actions: [], links: [], aiUsed: false };
    const metric = cashQuestion?.[1];
    const figure = metric ? (await Performance.cashActivity(pool, actor, range))[metric] :
      await (agency ? Performance.bookedCommission(pool, actor, range) : Performance.personalCommission(pool, actor, range));
    const title = metric === "received" ? (en ? "Money received" : "فلوس اتحصلت")
      : metric === "paid" ? (en ? "Money paid" : "فلوس اتدفعت")
      : agency ? (en ? "Booked commission · Resale & leases" : "عمولة الريسيل والإيجارات")
      : (en ? "My deal commission share" : "حصتي في عمولة الصفقات");
    const value = figure.missing.length
      ? [figure.original.join(" + "), en ? "EGP estimate incomplete" : "تحويل الجنيه ناقص"].filter(Boolean).join(" · ")
      : figure.display;
    return {
      intent: "crm_commissions", modeUsed: safeMode, headline: title + ": " + value,
      windowLabel: answerDates(resolved, en),
      cards: [{ kind: "metric_row", items: [{ label: title, value }] }], actions: [], aiUsed: false,
      links: [{ label: en ? "View matching records" : "شوف السجلات", screen: metric ? "CashActivity" : "Deals",
        params: metric ? { ...range, metric } : { ...range, closedOnly: true, bookedOnly: agency, shareOnly: !agency } }]
    };
  }
  const closingQuestion = /^(?:how many )?(?:sales (?:did )?(?:(?:my team|i|we) )?close|leases (?:did )?(?:(?:my team|i|we) )?sign|(?:my team|i|we) closed (?:deals|sales)|(?:sales|deals) closed|leases signed)(?:\s+(?:in|for|over)\s+.*)?[؟?]?$/.test(dashboardQuestion);
  if (safeMode !== "unit" && !Authz.isDataEntry(actor) && closingQuestion) {
    const asked = /\bmy team\b/.test(dashboardQuestion) ? "team" : /\bi\b/.test(dashboardQuestion) ? "me" : homeContext?.scope;
    const scope = asked === "team" && Authz.isTeamLead(actor) ? "team"
      : asked !== "me" && Authz.isManager(actor) ? "agency" : "me";
    const dates = explicitDates || homeContext;
    const resolved = Router.resolveInterval({ from: dates?.from, to: dates?.to, now, days: 7 });
    if (resolved.error) return { error: resolved.error };
    const range = { from: resolved.from.toISOString(), to: resolved.to.toISOString() };
    const metric = /\bleases\b/.test(dashboardQuestion) ? "leases" : "sales";
    const series = await require("./homePerformance").closingSeries(pool, actor, scope, range);
    const caption = metric === "leases" ? (en ? "Leases signed" : "عقود الإيجار الموقعة") : (en ? "Sales closed" : "المبيعات المقفولة");
    return {
      intent: "crm_deals", modeUsed: safeMode, headline: caption + ": " + series[metric].total,
      windowLabel: answerDates(resolved, en),
      cards: [Charts.trendCard({ title: caption, en, points: series[metric].values.map((value, i) => ({ label: Router.addCairoDaysYmd(Stages.cairoDay(resolved.from), i), value })) })].filter(Boolean),
      actions: [], aiUsed: false,
      links: [{ label: en ? "View matching deals" : "شوف الصفقات", screen: "Deals",
        params: { ...range, closedOnly: true, closingScope: scope, dealType: metric === "leases" ? "rent" : "sale" } }]
    };
  }
  if (safeMode !== "unit" && Authz.isManager(actor) &&
      /^(?:show )?(?:agency )?(?:(?:new )?leads by stage|lead pipeline|(?:ليدز|الليدز) حسب المرحل[هة])/.test(dashboardQuestion)) {
    const dates = explicitDates || (/new leads|ليدز جديد/.test(dashboardQuestion) && homeContext?.scope === "agency" ? homeContext : null);
    const created = dates?.from && dates?.to ? Router.resolveInterval({ from: dates.from, to: dates.to, now }) : null;
    if (created?.error) return { error: created.error };
    const counts = await HelperAnswers.countPipeline(pool, actor, { created, now });
    const stages = (created ? Stages.STAGES : Stages.STAGES.filter((s) => !Stages.isClosed(s))).map((stage) => ({ stage, count: counts[stage] }));
    const total = stages.reduce((sum, r) => sum + r.count, 0);
    return {
      intent: "crm_leads",
      modeUsed: safeMode,
      headline: `${created ? (en ? "New agency leads by stage" : "ليدز الشركة الجديدة حسب المرحلة") : (en ? "Open agency leads by stage" : "ليدز الشركة المفتوحة حسب المرحلة")} · ${total}`,
      windowLabel: created ? answerDates(created, en) : HelperAnswers.closedSummary(counts, en),
      cards: [{ kind: "bar_breakdown", layout: "stages", title: en ? "Leads by stage" : "الليدز حسب المرحلة", rows: stages.map(({ stage, count }) => ({
        key: stage, label: stageLabel(stage, lang), count,
        link: { screen: "LeadsList", params: { tab: stage, ...(created ? { period: { days: "custom", from: created.since.toISOString(), to: created.until.toISOString() } } : {}) } }
      })) }],
      actions: [],
      links: created ? [] : HelperAnswers.bottleneckLinks(counts, { en }),
      ...(created ? {} : { suggestions: HelperAnswers.allStagesSuggestion({ en, own: false }) }),
      aiUsed: false
    };
  }

  // Personal questions must keep the viewer's scope even when a legacy queue also matches.
  const fixedQuestion = safeMode !== "unit" && !Authz.isDataEntry(actor) && HelperQuestions.readWithSpelling(dashboardQuestion);
  const helper = fixedQuestion && (fixedQuestion.mine || Router.classifyAssistantQuery({ text: cleanText, now }).route !== "crm_leads") && fixedQuestion;
  if (helper && helper.key === "showings") {
    const route = { route: "crm_viewings", next: helper.next, windowInfo: Router.extractTimeWindow(helper.when || "today", now) };
    if (helper.mine) route.brokerId = actor.id;
    if (helper.person) {
      if (!Authz.isManager(actor) && !Authz.isTeamLead(actor)) return { intent: "clarify", modeUsed: safeMode, notForRole: true, headline: en ? "You can see your own showings only." : "تقدر تشوف معايناتك انت بس.", cards: [], actions: [], links: [], aiUsed: false };
      const { rows: team } = await pool.query("SELECT id, name FROM brokers WHERE agency_id = $1 AND is_active AND ($2::uuid IS NULL OR id = $2 OR team_lead_id = $2)", [actor.agency_id, Authz.isManager(actor) ? null : actor.id]);
      const matches = Router.pickBrokers(team, helper.person, selectedBroker);
      const near = !matches.length && didYouMean({ people: team, raw: helper.person, queryText: cleanText, en, sameAction: freeAi });
      if (near) return { ...near, modeUsed: safeMode };
      if (matches.length !== 1) {
        return matches.length
          ? { ...buildDisambiguateResponse({ queryText: cleanText, rawBroker: helper.person, matches, en, sameAction: freeAi }), modeUsed: safeMode }
          : { intent: "clarify", modeUsed: safeMode, headline: en ? `No one called "${helper.person}" in the team.` : `مفيش حد في الفريق بالاسم "${helper.person}".`, cards: [], actions: [], links: [], aiUsed: false };
      }
      route.brokerId = matches[0].id;
      route.brokerName = matches[0].name;
    }
    return { ...(await runExecutiveReport(pool, actor, route, now, en, cleanText)), modeUsed: safeMode };
  }
  // "How many calls did Mona make today": one person's calls, named like a showings question (a manager or team lead only).
  if (helper && helper.key === "calls_made" && helper.person) {
    if (!Authz.isManager(actor) && !Authz.isTeamLead(actor)) return { intent: "clarify", modeUsed: safeMode, notForRole: true, headline: en ? "You can see your own calls only." : "تقدر تشوف مكالماتك انت بس.", cards: [], actions: [], links: [], aiUsed: false };
    const { rows: team } = await pool.query("SELECT id, name FROM brokers WHERE agency_id = $1 AND is_active AND ($2::uuid IS NULL OR id = $2 OR team_lead_id = $2)", [actor.agency_id, Authz.isManager(actor) ? null : actor.id]);
    const matches = Router.pickBrokers(team, helper.person, selectedBroker);
    const near = !matches.length && didYouMean({ people: team, raw: helper.person, queryText: cleanText, en, sameAction: freeAi });
    if (near) return { ...near, modeUsed: safeMode };
    if (matches.length !== 1) {
      return matches.length
        ? { ...buildDisambiguateResponse({ queryText: cleanText, rawBroker: helper.person, matches, en, sameAction: freeAi }), modeUsed: safeMode }
        : { intent: "clarify", modeUsed: safeMode, headline: en ? `No one called "${helper.person}" in the team.` : `مفيش حد في الفريق بالاسم "${helper.person}".`, cards: [], actions: [], links: [], aiUsed: false };
    }
    return { ...(await HelperAnswers.answer(pool, actor, { ...helper, person: undefined, brokerId: matches[0].id, personName: matches[0].name }, { en, now, stageLabel: (s) => stageLabel(s, lang) })), modeUsed: safeMode };
  }
  if (helper) {
    if (freeAi && helper.key === "new_leads" && !helper.window) {
      return { intent: "clarify", modeUsed: safeMode, headline: en ? "Do you mean leads in New, or leads added recently?" : "تقصد الليدز اللي لسه في مرحلة جديد ولا اللي اتضافوا قريب؟", cards: [], awaitingSelection: true, choices: newLeadChoices.map(({ id, label }) => ({ id, label })), aiUsed: false };
    }
    const found = await HelperAnswers.answer(pool, actor, { ...helper, mine: helper.mine || homeContext?.scope === "me" }, { en, now, stageLabel: (s) => stageLabel(s, lang) });
    return { ...found, modeUsed: safeMode };
  }

  if (safeMode !== "unit" && !Authz.isDataEntry(actor) &&
      /^(?:(?:which|what) leases (?:have )?expired|(?:show )?expired leases|عقود الايجار المنتهيه)[؟?]?$/.test(Router.normalize(cleanText))) {
    const leases = await require("./leases").list(pool, actor, { expired: true, now });
    return {
      intent: "crm_leases", modeUsed: safeMode,
      headline: !leases.length
        ? (en ? "No expired leases to review" : "مفيش عقود إيجار منتهية محتاجة مراجعة")
        : en ? "Expired leases to review: " + leases.length : "عقود إيجار منتهية للمراجعة: " + leases.length,
      windowLabel: en ? "Now" : "دلوقتي",
      cards: [{ kind: "metric_row", items: [{ label: en ? "Expired leases" : "عقود منتهية", value: leases.length, tone: leases.length ? "warn" : "ok" }] }], actions: [],
      links: [{ label: en ? "View expired leases" : "شوف العقود المنتهية", screen: "Leases", params: { expired: true } }],
      aiUsed: false
    };
  }

  const francoWords = cleanText.toLowerCase().match(/[a-z0-9']+/g) || [];
  if (freeAi && francoWords.some((word) => /\d/.test(word) && Object.hasOwn(Franco.LEXICON, word))) {
    return { intent: "clarify", modeUsed: safeMode, headline: en ? "Write your question in Arabic or English." : "اكتب سؤالك بالعربي أو بالإنجليزي.", cards: [], actions: [], links: [], aiUsed: false };
  }
  // A follow-up never crosses markets: a locked mode drops the other market's result, and Auto drops a Primary-locked one.
  const before = ["resale", "primary"].includes(previousContext?.mode) ? previousContext.mode : previousContext?.market;
  if ((["resale", "primary"].includes(safeMode) && before && before !== safeMode) || (safeMode === "auto" && previousContext?.mode === "primary")) previousContext = null;
  const routeInfo = Router.classifyAssistantQuery({ text: askedText, mode: safeMode, now, previousContext, allowFranco: !freeAi });
  routeInfo.selectedBroker = selectedBroker;
  routeInfo.sameAction = freeAi;
  let homePeriod = null;
  // No date in the words: period answers follow the period picked on Home. Snapshots (open, late, roster) stay "now".
  if (!explicitDates && homeContext?.from && homeContext?.to) {
    const picked = Router.resolveInterval({ from: homeContext.from, to: homeContext.to, now });
    if (!picked.error) {
      const label = answerDates({ since: picked.from, until: picked.to }, en);
      const period = { from: picked.from, to: picked.to, since: picked.from, until: picked.to, labelEn: label, labelAr: label };
      if (PERIOD_ROUTES.has(routeInfo.route) && !routeInfo.windowInfo && !routeInfo.leadsOf) routeInfo.windowInfo = period;
      if (routeInfo.leadActivity === "assigned") routeInfo.windows = [period];
      homePeriod = period;
    }
  }
  const nameOnly = /^[\p{L}\p{M}'-]+(?:\s+[\p{L}\p{M}'-]+){1,5}$/u.test(cleanText);
  const canLookupName = freeAi && safeMode === "auto" && !ViewGuard.active() && !Authz.isDataEntry(actor) && nameOnly
    && !HelperQuestions.safeSignals(dashboardQuestion).length;
  if (canLookupName && routeInfo.route === "clarify" && routeInfo.clarifyKind === "unknown_question") {
    const rows = await Leads.findByName(pool, actor, cleanText);
    if (rows.length) return clientLookupAnswer(rows, selection, safeMode, lang);
  }
  if (Authz.isDataEntry(actor) && routeInfo.route !== "unit_search" && routeInfo.route !== "crm_stale_units") {
    return {
      intent: "clarify",
      modeUsed: safeMode,
      headline: en ? "Try searching units by code or compound." : "جرّب تدور بكود الوحدة أو الكمبوند.",
      windowLabel: "",
      cards: [],
      actions: [],
      links: [{ label: en ? "Units list" : "قائمة الوحدات", screen: "UnitsList", params: {} }],
      aiUsed: false
    };
  }

  const moneyAsk = safeMode !== "unit" && !Authz.isDataEntry(actor) ? readMoneyQuestion(Router.normalize(cleanText)) : null;
  if (moneyAsk) {
    const Money = require("./dealMoney");
    // Follows Home's period, else this month. Cash still with brokers is a balance, so no period applies to it.
    const range = homePeriod;
    const summary = await Money.monthlySummary(pool, actor, now, range);
    const agencyScope = summary.scope === "agency";
    if (!agencyScope && (moneyAsk === "company" || moneyAsk === "brokers")) {
      return { intent: "clarify", modeUsed: safeMode, notForRole: true,
        headline: en ? "Company money is limited to managers." : "فلوس الشركة للمديرين وصاحب الشركة بس.",
        cards: [], actions: [], links: [], aiUsed: false };
    }
    // "284000.00 EGP" reads as "284,000 ج.م".
    const pretty = (text) => String(text).replace(/(\d+)(\.\d+)? (EGP|USD|EUR)/g, (_, whole, cents = "", code) =>
      `${Number(whole).toLocaleString("en-US")}${/^\.0*$/.test(cents) ? "" : cents} ${!en && code === "EGP" ? "ج.م" : code}`);
    const show = (figure) => {
      const amount = figure.original.join(" + ") || "0 EGP";
      if (figure.egp.missing.length) return `${pretty(amount)} · ${en ? "EGP estimate incomplete" : "تقدير الجنيه ناقص"}`;
      return pretty(!figure.original.length || amount === figure.egp.display ? amount : `${amount} ≈ ${figure.egp.display}`);
    };
    const month = now.toISOString();
    const when = moneyAsk === "cash" ? (en ? "Now" : "دلوقتي") : range ? range.labelAr : (en ? "This month" : "الشهر ده");
    // The owner's totals open the entries behind them, over the same days.
    const days = range ? { from: new Date(range.from).toISOString(), to: new Date(range.to).toISOString() }
      : (({ start }) => ({ from: start.toISOString(), to: month }))(require("./targets").monthOf(now));
    const cashLink = (metric, label) => Authz.isAgencyOwner(actor) && summary[metric].original.length
      ? [{ label, screen: "CashActivity", params: { metric, ...days } }] : [];
    const overview = [{ label: en ? "Open money" : "افتح الفلوس", screen: "Deals", params: { showMoneyOverview: true } }];
    const answer = (headline, items, links, charts = []) => ({ intent: "crm_commissions", modeUsed: safeMode, headline,
      windowLabel: when, cards: [...(items.length ? [{ kind: "metric_row", items }] : []), ...charts], actions: [], links, aiUsed: false });

    if (moneyAsk === "brokers") {
      const people = await Money.byBroker(pool, actor, "paid", now, range);
      if (!people.length) return answer(en ? "Nothing paid to brokers in this period" : "لسه مفيش فلوس اتدفعت للبروكرز في الفترة دي", [], overview);
      const ids = new Set(people.map((p) => p.id)).size;
      return answer(en ? `Paid to ${ids} broker(s)` : `اتدفع لـ ${ids} بروكر`,
        people.map((p) => ({ label: p.name, value: pretty(p.total) })), cashLink("paid", en ? "Payout entries" : "تفاصيل المدفوعات"));
    }
    if (moneyAsk === "cash") {
      const people = agencyScope ? await Money.byBroker(pool, actor, "with_brokers", now, range) : [];
      const held = summary.with_brokers;
      if (!held.original.length) return answer(en ? "No client money is waiting to be handed over" : "مفيش فلوس عملاء لسه متسلمتش للشركة", [], []);
      return answer(`${agencyScope ? (en ? "Still with brokers" : "لسه مع البروكرز") : (en ? "Still with you" : "لسه معاك")}: ${show(held)}`,
        people.map((p) => ({ label: p.name, value: pretty(p.total) })), overview);
    }
    if (moneyAsk === "company") {
      const left = !summary.received.egp.missing.length && !summary.paid.egp.missing.length
        ? BigInt(summary.received.egp.totalMinor) - BigInt(summary.paid.egp.totalMinor) : null;
      const net = left === null ? null : pretty(`${Number(left) / 100} EGP`);
      return answer(net === null ? (en ? "Company money" : "فلوس الشركة") : (en ? `Left for the company: ${net}` : `الباقي للشركة: ${net}`), [
        { label: en ? "Collected" : "اتحصل", value: show(summary.received) },
        { label: en ? "Paid to brokers and partners" : "اتدفع للبروكرز والشركا", value: show(summary.paid) }
      ], [...cashLink("received", en ? "Collection entries" : "تفاصيل التحصيل"), ...cashLink("paid", en ? "Payout entries" : "تفاصيل المدفوعات")]);
    }
    const items = [];
    const charts = [];
    for (const [key, label] of [
      ["received", en ? "Agency collections" : "تحصيل الشركة"],
      ["paid", summary.scope === "personal" ? (en ? "Paid to you" : "اتدفع لك") : (en ? "Agency payouts" : "مدفوعات الشركة")]
    ]) {
      const figure = summary[key];
      if (!figure) continue;
      items.push({ label, value: show(figure), tone: "neutral" });
      for (const currency of Object.keys(figure.amounts).slice(0, 3)) {
        const weeks = figure.weekly.filter((row) => row.currency === currency);
        // Week-of-month bars only make sense for a calendar month with more than one week of entries.
        if (range || weeks.length < 2 || weeks.some((row) => Number(row.amount) > Number.MAX_SAFE_INTEGER)) continue;
        const monthName = new Intl.DateTimeFormat(en ? "en-EG" : "ar-EG-u-nu-latn", { month: "long", timeZone: "UTC" }).format(new Date(summary.from));
        const lastDay = new Date(Date.parse(summary.to) - 86400000).getUTCDate();
        charts.push({
          kind: "bar_breakdown", title: `${label} · ${currency}`,
          rows: weeks.map((row) => ({ key: `${currency}-${row.week}`,
            label: `\u200e${row.week * 7 + 1}–${Math.min(row.week * 7 + 7, lastDay)}\u200e ${monthName}`,
            count: Number(row.amount), valueLabel: pretty(`${row.amount} ${currency}`) }))
        });
      }
    }
    const held = summary.with_brokers;
    if (held.original.length) {
      items.push({ label: agencyScope ? (en ? "Collections still with brokers" : "تحصيل لسه مع البروكرز") :
        (en ? "Collections still with you" : "تحصيل لسه معاك"), value: show(held) });
    }
    const main = agencyScope ? summary.received : summary.paid;
    return answer(`${agencyScope ? (en ? "Collected" : "حصّلنا") : (en ? "Paid to you" : "اتدفع لك")}: ${show(main)}`, items,
      agencyScope && cashLink("received", "x").length ? [...cashLink("received", en ? "Collection entries" : "تفاصيل التحصيل"), ...cashLink("paid", en ? "Payout entries" : "تفاصيل المدفوعات")] : overview, charts);
  }

  if (safeMode === "auto" && !Authz.isDataEntry(actor) &&
      /^(?:when (?:will i get paid|is my next payout)|عمولتي هتنزل امتي|هاقبض امتي)[؟?]?$/.test(Router.normalize(cleanText))) {
    const payouts = await require("./dealMoney").upcomingPayouts(pool, actor);
    const headline = payouts.length ? (en ? "Your upcoming payouts" : "عمولاتك اللي جاية") :
      (en ? "You have no open payouts" : "مفيش عمولات مفتوحة ليك");
    const items = payouts.map((row) => ({
      label: row.ref,
      value: `${en ? "Eligible" : "جاهز للصرف"} ${row.eligible} · ${row.scheduledOn || (en ? "No payout date set" : "ميعاد الصرف لسه متحددش")}`
    }));
    return { intent: "crm_commissions", modeUsed: safeMode, headline, windowLabel: "", cards: items.length ? [{ kind: "metric_row", items }] : [],
      actions: [], links: [{ label: en ? "Open deals" : "افتح الصفقات", screen: "Deals", params: {} }], aiUsed: false };
  }

  const targetQuestion = /^(?:how far (?:am i|are we) from (?:my|our) (?:monthly )?target|(?:my|team|agency) target progress|فاضل(?:ل?ي|نا) كام علي التارجت)[؟?]?$/.exec(Router.normalize(cleanText));
  if (safeMode === "auto" && targetQuestion && !Authz.isDataEntry(actor)) {
    if (Authz.isTeamLead(actor) && /team|agency|are we|فاضلنا/.test(targetQuestion[0])) {
      return { intent: "clarify", modeUsed: safeMode, notForRole: true,
        headline: en ? "You can view your personal target in Me." : "تقدر تشوف هدفك الشخصي في أنا.",
        cards: [], actions: [], links: [], aiUsed: false };
    }
    const group = /team|agency|are we|فاضلنا/.test(targetQuestion[0]);
    const Targets = require("./targets");
    const goal = await Targets.summary(pool, actor, { group, now });
    const { start } = Targets.monthOf(now);
    const whose = goal.scope === "agency" ? (en ? "Agency targets" : "أهداف الشركة")
      : goal.scope === "team" ? (en ? "Team targets" : "أهداف الفريق") : (en ? "Your targets" : "أهدافك");
    const noTarget = group && !goal.target_deals && !goal.target_commission;
    const short = [
      ...(goal.target_deals > goal.deals ? [`${goal.target_deals - goal.deals} ${en ? "deal(s)" : "صفقة"}`] : []),
      ...(goal.target_commission > goal.commission ? [`${(goal.target_commission - goal.commission).toLocaleString("en-US")} ${en ? "EGP" : "ج.م"}`] : [])
    ].join(en ? " and " : " و");
    const title = !group ? whose : noTarget ? (en ? "No company target set yet" : "لسه مفيش تارجت للشركة")
      : short ? (en ? `${short} to go` : `فاضل ${short}`) : (en ? "Target reached" : "التارجت اتحقق");
    return { intent: "crm_commissions", modeUsed: safeMode, headline: title,
      windowLabel: en ? "This month" : "الشهر ده", aiUsed: false, actions: [],
      cards: [{ kind: "metric_row", items: [
        { label: en ? "Deals signed" : "الصفقات الموقعة", value: goal.target_deals ? `${goal.deals} / ${goal.target_deals}` : goal.deals },
        { label: group ? (en ? "Deal commission" : "عمولة الصفقات") : (en ? "Commission brought" : "العمولة اللي جبتها"), value: goal.target_commission ? `${goal.commission.toLocaleString("en-US")} / ${goal.target_commission.toLocaleString("en-US")}` : goal.commission, unit: "EGP" },
        { label: en ? "Days left" : "الأيام المتبقية", value: goal.daysLeft }
      ] },
      ...[["deals", en ? "Deals" : "الصفقات", goal.deals, goal.target_deals], ["commission", en ? "Commission" : "العمولة", goal.commission, goal.target_commission]]
        .filter(([, , , target]) => target > 0)
        .map(([key, label, count, target]) => ({ kind: "bar_breakdown", title: label, rows: [{ key, label, count, goal: target, valueLabel: `${count.toLocaleString("en-US")} / ${target.toLocaleString("en-US")}` }] }))], links: [...(noTarget ? [{ label: en ? "Set targets" : "حدد التارجت", screen: "Team", params: {} }] : []), { label: en ? "Open deals" : "افتح الصفقات", screen: "Deals",
        params: { from: start.toISOString(), to: now.toISOString(), closedOnly: true,
          ...(goal.scope === "personal" && Authz.isManager(actor) ? { brokerId: actor.id, brokerRole: "participant" } : {}) } }] };
  }

  if (freeAi && routeInfo.route === "unit_search" && !routeInfo.budgetBump) {
    const { filters } = Q.fallbackParse(cleanText, { allowFranco: false });
    const hasUnitClue = filters.code || filters.listing_type || filters.area_scope || filters.property_types?.length || filters.places?.length ||
      [filters.price_min, filters.price_max, filters.area_min, filters.area_max, filters.bedrooms_min, filters.bedrooms_max].some((value) => value != null);
    const place = filters.place_terms?.[0];
    const knownPlace = !hasUnitClue && place && (await pool.query(
      `SELECT 1 FROM listings l WHERE l.agency_id = $1 AND ${Vis.units("l")}
        AND (lower(l.compound) = lower($2) OR lower(l.district) = lower($2) OR lower(l.city) = lower($2)) LIMIT 1`,
      [actor.agency_id, place]
    )).rows.length;
    if (!hasUnitClue && !knownPlace) {
      if (canLookupName) {
        const rows = await Leads.findByName(pool, actor, cleanText);
        if (rows.length) return clientLookupAnswer(rows, selection, safeMode, lang);
      }
      const languageHint = Franco.toArabic(cleanText) !== cleanText;
      const headline = languageHint
        ? (en ? "Write your question in Arabic or English." : "اكتب سؤالك بالعربي أو بالإنجليزي.")
        : (en ? "What would you like to look up? For units, mention an area, type, or budget." : "تحب تدور على إيه؟ لو بتدور على وحدة، اكتب المنطقة أو النوع أو الميزانية.");
      return { intent: "clarify", modeUsed: safeMode, headline, cards: [], actions: [], links: [], aiUsed: false };
    }
  }
  if (safeMode !== "unit" && /^(?:my due cold calls|which cold calls are due|cold calls due now|مكالماتي المستحقه|مكالماتي دلوقتي)[؟?]?$/.test(dashboardQuestion)) {
    const due = await require("./coldCallResults").dueCallsFor(pool, actor, now);
    return {
      intent: "crm_cold_calls", modeUsed: safeMode,
      headline: (en ? "My due cold calls: " : "مكالماتي دلوقتي: ") + (due?.due ?? 0),
      cards: [{ kind: "metric_row", items: [{ label: en ? "Due calls" : "مكالمات جه وقتها", value: due?.due ?? 0 }] }], actions: [],
      links: due?.due ? [{ label: en ? "Start calling" : "ابدأ الاتصال", screen: "ColdCallSheet", params: { id: "all-due" } }] : [],
      aiUsed: false
    };
  }

  // Cold-call campaigns: answered from the Results data (no AI), before the general CRM routes.
  if (safeMode === "auto" || safeMode === "reports") {
    const campaign = await require("./coldCallResults").askCampaign(pool, actor, cleanText, { en, now });
    if (campaign) return campaign;
  }

  if (routeInfo.route === "clarify") {
    if (routeInfo.clarifyKind === "switch_market") {
      const primary = routeInfo.market === "primary";
      return {
        intent: "clarify",
        modeUsed: safeMode,
        headline: primary
          ? (en ? "You're searching Resale. Switch to Primary for this." : "انت بتدور في الريسيل. حوّل لبرايمري عشان السؤال ده.")
          : (en ? "You're searching Primary. Switch to Resale for this." : "انت بتدور في البرايمري. حوّل للريسيل عشان السؤال ده."),
        windowLabel: en ? "Choose market" : "اختر السوق",
        understood: { job: "clarify_market", market: null, appliedFilters: [], exclusions: [], unsupportedFilters: [] },
        cards: [],
        actions: [{ kind: "pivot_mode", mode: routeInfo.market, label: primary ? (en ? "Switch to Primary" : "حوّل لبرايمري") : (en ? "Switch to Resale" : "حوّل للريسيل") }],
        links: [],
        nextContext: null,
        aiUsed: false
      };
    }
    if (routeInfo.clarifyKind === "owner_date") {
      return { intent: "clarify", headline: en ? "Which dates should I use?" : "تحب أحسب الصفقات من أنهي يوم لحد أنهي يوم؟", windowLabel: "", cards: [], actions: [], links: [], aiUsed: false };
    }
    if (routeInfo.clarifyKind === "unknown_question") {
      if (freeAi && !ViewGuard.active() && !Authz.isDataEntry(actor) && (safeMode === "auto" || safeMode === "reports")) {
        // Send only vocabulary we own, with all other words removed before the provider sees them.
        const signals = HelperQuestions.safeSignals(dashboardQuestion);
        let ordered = fallbackChoices;
        let aiUsed = false;
        // Capped, slow or failing AI leaves the fixed choices (lib/ai.js helper gate: 3 s deadline, concurrency and per-minute caps).
        if (signals.length && AI?.generateWithCascade) {
          try {
            const out = await AI.generateWithCascade({
              contents: `Pick the closest option for these approved CRM keywords: ${JSON.stringify(signals)}. Reply with only one of: funnel, day, followups_late, unknown.`,
              operationType: "assistant",
              ctx: { pool, broker: actor, free: true, helper: { brokerId: actor.id, agencyId: actor.agency_id, actionId } }
            });
            const best = fallbackChoices.find((choice) => choice.key === out.text.trim());
            if (best) {
              ordered = [best, ...fallbackChoices.filter((choice) => choice !== best)];
              aiUsed = true;
            }
          } catch {
            // Fixed choices stay available when the model is off or unavailable.
          }
        }
        return { intent: "clarify", modeUsed: safeMode, headline: en ? "Which of these did you mean?" : "كنت تقصد أنهي سؤال؟", understood: { job: "clarify_question", market: null, appliedFilters: [] }, cards: [], awaitingSelection: true, choices: ordered.map(({ id, label }) => ({ id, label })), aiUsed };
      }
      return {
        intent: "clarify",
        modeUsed: safeMode,
        headline: en ? "I didn't get that one. Try one of these:" : "مفهمتش السؤال ده. جرّب واحدة من دول:",
        windowLabel: en ? "Clarification needed" : "وضّح طلبك",
        understood: { job: "clarify_question", market: null, appliedFilters: [], exclusions: [], unsupportedFilters: [] },
        cards: [],
        actions: [],
        links: [],
        aiUsed: false
      };
    }
    if (routeInfo.clarifyKind === "units_or_clients") {
      if (freeAi) return {
        intent: "clarify", clarifyKind: "units_or_clients", modeUsed: safeMode, aiUsed: false, cards: [], awaitingSelection: true,
        headline: en ? "Do you want units or matching clients?" : "تحب أدوّر على وحدات، ولا أعرض الليدز اللي طالبين ده؟",
        choices: [
          { id: "unit:find", label: en ? "Find units" : "دوّر على وحدات" },
          { id: "unit:clients", label: en ? "Show clients" : "اعرض الليدز" }
        ]
      };
      return {
        intent: "clarify",
        clarifyKind: "units_or_clients",
        modeUsed: safeMode,
        headline: en ? "Do you want to find units, or see which clients want this?" : "تحب أدوّر على وحدات، ولا أعرض الليدز اللي طالبين ده؟",
        windowLabel: en ? "Clarification needed" : "وضّح طلبك",
        understood: { job: "clarify_units_or_clients", market: null, appliedFilters: [], exclusions: [], unsupportedFilters: [] },
        cards: [],
        actions: [],
        links: [],
        suggestions: [
          { label: en ? "Find units" : "دوّر على وحدات", q: `وحدات: ${cleanText}` },
          { label: en ? "Show clients" : "اعرض الليدز", q: `ليدز: ${cleanText}` }
        ],
        aiUsed: false
      };
    }
    if (routeInfo.clarifyKind === "off_topic") {
      return {
        intent: "clarify",
        modeUsed: safeMode,
        headline: en ? "That's outside what I do. I help with units, clients and numbers — try one of these:" : "دي مش من شغلي للأسف. أنا بساعدك في الوحدات والليدز والأرقام — جرّب واحدة من دول:",
        windowLabel: "",
        understood: { job: "off_topic", market: null, appliedFilters: [], exclusions: [], unsupportedFilters: [] },
        cards: [],
        actions: [],
        links: [],
        aiUsed: false
      };
    }
    if (routeInfo.clarifyKind === "missing_context") {
      return {
        intent: "clarify",
        modeUsed: safeMode,
        headline: en ? "Write the full search or report first — there is no active search to refine." : "اكتب البحث أو التقرير كامل الأول — مفيش بحث شغال نعدّل عليه.",
        windowLabel: en ? "Need full question" : "سياق ناقص",
        understood: { job: "clarify_context", market: null, appliedFilters: [], exclusions: [], unsupportedFilters: [] },
        cards: [],
        actions: [],
        links: [],
        nextContext: null,
        aiUsed: false
      };
    }
    if (routeInfo.clarifyKind === "switch_mode_reports") {
      return {
        intent: "clarify",
        modeUsed: safeMode,
        headline: en ? "This looks like a CRM / team question — switch to Reports or Auto." : "ده سؤال تقارير / ليدز — حوّل لوضع التقارير أو التلقائي.",
        windowLabel: en ? "Mode mismatch" : "تغيير الوضع",
        understood: { job: "clarify_mode", market: "primary", appliedFilters: [], exclusions: [], unsupportedFilters: [] },
        cards: [],
        actions: [
          { kind: "pivot_mode", mode: "reports", label: en ? "Switch to Reports" : "حوّل للتقارير" },
          { kind: "pivot_mode", mode: "auto", label: en ? "Ask in Auto" : "اسأل في التلقائي" }
        ],
        links: [],
        aiUsed: false
      };
    }
    return {
      intent: "clarify",
      modeUsed: safeMode,
      headline: en ? "Which market would you like to search?" : "تحب تدور في أي سوق؟",
      windowLabel: en ? "Choose market" : "اختر السوق",
      understood: { job: "clarify_market", market: null, appliedFilters: [], exclusions: routeInfo.exclusions || [], unsupportedFilters: [] },
      cards: [],
      actions: [
        { kind: "pivot_mode", mode: "resale", label: en ? "Search Resale units" : "دور في الريسيل" },
        { kind: "pivot_mode", mode: "primary", label: en ? "Search Primary developer projects" : "دور في مشاريع المطورين (برايمري)" }
      ],
      links: [],
      aiUsed: false
    };
  }

  if (routeInfo.route === "crm_owner_priorities" && !isManagerOrOwner(actor) && !isTeamLead(actor)) {
    return respond({ key: "day", mine: true });
  }
  if (routeInfo.route === "crm_owner_priorities") {
    const home = await require("./today").home(pool, actor, now);
    // The Home tiles in their order (services/today.js homeTiles); the lead queues among them.
    const queueByTile = { unassigned: "unassigned", waiting: "waiting-over-1h", overdue_calls: "overdue" };
    const tiles = home.tiles ? [...home.tiles.urgent, ...home.tiles.rest] : [];
    const priorities = tiles.filter((t) => t.count > 0 && Object.hasOwn(queueByTile, t.key)).slice(0, 3);
    const queues = await Promise.all(priorities.map((t) => runCrmLeads(pool, actor, queueByTile[t.key], en, now)));
    const active = queues.filter((result) => result.cards[0].total > 0);
    return {
      modeUsed: safeMode, intent: "crm_owner_priorities", aiUsed: false,
      headline: active.length ? (en ? "Lead queues that need attention" : "ليدز محتاجة تدخلك") : (en ? "No urgent lead queues right now" : "مفيش قوائم ليدز عاجلة دلوقتي"),
      windowLabel: en ? "Current queues" : "القوائم الحالية",
      // Each broker chart names its queue: the app draws it inside that queue's row; older builds show it below, by title.
      cards: active.flatMap((result) => result.cards.map((c) => (c.kind === "bar_breakdown" ? { ...c, queue: result.cards[0].queue, title: `${result.headline.split(" · ")[0]} ${en ? "by broker" : "حسب البروكر"}` } : c))),
      actions: [], links: active.flatMap((result) => result.links)
    };
  }
  if (routeInfo.route === "crm_performance_compare" || routeInfo.route === "crm_roster_count" || routeInfo.route === "crm_owner_lead_activity") {
    return { modeUsed: safeMode, ...(await runOwnerPerformance(pool, actor, { ...routeInfo, askedText }, en)) };
  }
  if (routeInfo.route === "crm_leads") {
    const ownOnly = homeContext?.scope === "me";
    const r = await runCrmLeads(pool, actor, routeInfo.queueHint, en, null, ownOnly);
    if (!ownOnly && (routeInfo.groupWaiting || routeInfo.queueHint === "overdue") && (isManagerOrOwner(actor) || isTeamLead(actor))) {
      const grouped = await Leads.queueByBroker(pool, actor, { queue: routeInfo.queueHint }, { now });
      if (grouped.byBroker.length > 1) {
        r.cards.unshift({
          kind: "bar_breakdown",
          title: routeInfo.queueHint === "overdue"
            ? (en ? "Overdue follow-ups by broker" : "المتابعات المتأخرة لكل بروكر")
            : (en ? "First contact overdue by broker" : "ليدز مستنية أول تواصل لكل بروكر"),
          rows: grouped.byBroker.map((item) => ({ key: item.id, label: item.name, count: item.count }))
        });
      }
    }
    return { modeUsed: safeMode, ...withSummaries(r, en) };
  }
  if (routeInfo.route === "crm_opened_no_followup") {
    const r = await runOpenedNoFollowup(pool, actor, en);
    return { modeUsed: safeMode, ...r };
  }
  if (routeInfo.route === "crm_approaching_sla") {
    const r = await runApproachingSla(pool, actor, now, en);
    return { modeUsed: safeMode, ...r };
  }
  if (routeInfo.route === "crm_stuck_brokers") {
    const r = await runStuckBrokers(pool, actor, routeInfo, now, en);
    return { modeUsed: safeMode, ...r };
  }
  if (routeInfo.route === "crm_discipline" || routeInfo.route === "crm_broker" || routeInfo.route === "crm_team") {
    const r = await runDisciplineOrBroker(pool, actor, routeInfo, now, en, cleanText);
    return { modeUsed: safeMode, ...withSummaries(r, en) };
  }
  if (routeInfo.route === "crm_client_matches") {
    return { modeUsed: safeMode, ...(await runClientMatches(pool, actor, routeInfo, cleanText, en)) };
  }
  if (routeInfo.route === "crm_prices") {
    // Budget: stated in the question (local parser, no AI) or carried from the search before.
    const budget = Q.fallbackParse(cleanText)?.filters?.price_max || (previousContext?.market !== "primary" && Number(previousContext?.maxPrice)) || null;
    return { modeUsed: safeMode, ...(await runPrices(pool, actor, routeInfo, en, budget, cleanText)) };
  }
  if (routeInfo.route === "compare") {
    return { modeUsed: safeMode, ...(await runCompare(pool, actor, previousContext, routeInfo, en)) };
  }
  if (routeInfo.route.startsWith("crm_")) {
    const r = await runExecutiveReport(pool, actor, routeInfo, now, en, cleanText);
    return { modeUsed: safeMode, ...withSummaries(r, en) };
  }

  if (routeInfo.route === "inventory_count") {
    // One market per count: Resale unless the question names the other.
    const marketLock = routeInfo.market || "resale";
    const searchCtx = ViewGuard.active() ? { lang } : { pool, AI, broker: actor, agency, lang, voicePaid, allowFranco: !freeAi, actionId };
    const unitText = Router.normalize(cleanText)
      .replace(/^(?:how many|count|total)\s+/i, "")
      .replace(/\b(?:available|do we have|we have|are there|in stock|in inventory)\b/gi, " ")
      .replace(/^(?:كام|كم|عدد)\s+/, "")
      .replace(/(?<=^|\s)(?:متاحه|متاح|عندنا|موجوده|موجود|في المخزون)(?=\s|[؟?!.,]|$)/g, " ")
      .replace(/[؟?!.,]+$/g, "")
      .replace(/\s+/g, " ")
      .trim() || cleanText;
    const found = await Search.search({ pool, AI, agencyId: actor.agency_id, text: unitText, ctx: searchCtx, pageSize: 20, market: marketLock, allowDrop: true, neverCharge: freeAi });
    const rows = Array.isArray(found.rows) ? found.rows : [];
    const total = found.total || 0; // a count is never cut at the 100 units the list can page through
    const ignored = found.ignoredTerms || []; // words no unit matched: the count is without them, and it says so
    const appliedFilters = buildUnitAppliedFilters(found.parsed?.filters, marketLock, en);
    const unapplied = [...(found.parsed?.meta?.unapplied || []), ...ignored];
    const reading = found.parsed?.filters ? String(formatInterpretation(found.parsed, lang) || "").replace(/\*/g, "") : "";
    const f = found.parsed?.filters ? SearchLink.encodeFilters(found.parsed.filters) : null;
    const photos = rows.length
      ? (await pool.query("SELECT DISTINCT ON (listing_id) listing_id, url FROM listing_images WHERE listing_id = ANY($1::uuid[]) AND agency_id = $2 AND (role IS NULL OR role NOT IN ('document', 'unrelated')) ORDER BY listing_id, position", [rows.map((r) => r.id), actor.agency_id])).rows
      : [];
    const photoOf = new Map(photos.map((p) => [p.listing_id, Storage.photoUrl(p.url)]));
    const thumbOf = new Map(photos.map((p) => [p.listing_id, Storage.thumbUrl(p.url)]));
    const items = rows.map((r) => unitDto(r, actor.id, photoOf, thumbOf));
    return {
      intent: "inventory_count",
      modeUsed: safeMode,
      headline: (en ? `${total} matching available unit(s)` : `عندنا ${total} وحدة متاحة مطابقة`) + (ignored.length ? (en ? ` (counted without: ${ignored.join(", ")})` : ` (من غير: ${ignored.join("، ")})`) : ""),
      windowLabel: reading,
      understood: {
        job: "inventory_count",
        market: found.parsed?.filters?.market || marketLock,
        appliedFilters,
        filters: structuredUnitFilters(found.parsed?.filters),
        exclusions: routeInfo.exclusions || [],
        unsupportedFilters: unapplied
      },
      cards: [{
        kind: "metric_row",
        items: [{ label: en ? "Available units" : "وحدات متاحة", value: total, tone: total ? "ok" : "neutral" }]
      }],
      units: { status: items.length ? "results" : "none", total, marketLock, reading, f, items },
      actions: total === 0 && marketLock !== "primary" ? [{ kind: "pivot_mode", mode: "primary", label: en ? "Search Primary projects" : "دور في مشاريع المطورين (برايمري)" }] : [],
      links: [{ label: en ? "Open all units" : "كل الوحدات", screen: "UnitsList", params: {} }],
      aiUsed: found.source === "ai"
    };
  }

  if (routeInfo.route === "primary") {
    const data = await ProjectSearch.fromQuery(pool, actor, { q: cleanText }, { AI, paidByCaller: true, voicePaid }).catch(() => null);
    // 1-3 projects that all have priced unit offers: the code-built answer line says it all, so the AI call is skipped (cost).
    const complete = Boolean(data) && data.total_projects >= 1 && data.total_projects <= 3 && data.projects?.length === data.total_projects
      && data.projects.every((p) => p.offers_total > 0 && p.offers?.length > 0 && p.offers.every((o) => o.price > 0));
    // No Ask call follows a complete list, so it is a search and is charged as one.
    if (complete && !freeAi && !ViewGuard.active()) await require("./aiCharge").chargeSearch(pool, actor, cleanText, { voicePaid });
    const out = complete || noAi ? {} : await Assistant.ask(pool, actor, cleanText, { channel: "web" /* the table allows web, telegram, whatsapp only */, results: data, voicePaid, freeAi }).catch((err) => ({ error: err?.code || "ai" }));
    let local = data ? AnswerLine.line(data, lang) : "";
    // «مشاريع جديدة» names nothing to match on: say how many there are, not that there are none.
    if (data && !data.total_projects && !data.chips?.length) {
      const all = (await ProjectSearch.browse(pool, actor, {})).total_projects;
      if (all) local = en ? `You have ${all} developer project(s). Open Projects, or ask by area or developer.` : `عندنا ${all} مشروع مطورين. افتح المشاريع، أو اسأل بالمنطقة أو المطور.`;
    }
    const answerText = out.answer || local || (en ? "No matching project information found in your catalogue." : "مفيش معلومات مطابقة في كتالوج المشاريع.");
    const aiUsed = Boolean(out.answer && !out.error && out.question_id);
    // The app reads the project list again with the words as typed: part of this same action, so free.
    if ((aiUsed || complete) && !ViewGuard.active()) await require("./aiCharge").recordSearch(pool, actor, String(text).trim(), { free: true });
    return {
      intent: "primary",
      modeUsed: safeMode,
      headline: en ? "Primary & Developer Projects" : "مشاريع المطورين (برايمري)",
      windowLabel: data?.total_projects ? (en ? `${data.total_projects} matching project(s)` : `${data.total_projects} مشروع مطابق`) : "",
      understood: {
        job: "project_info",
        market: "primary",
        appliedFilters: [en ? "Market: Primary projects" : "السوق: مشاريع المطورين"],
        exclusions: routeInfo.exclusions || [],
        unsupportedFilters: []
      },
      cards: [{
        kind: "text_answer",
        answer: answerText,
        dataDates: out.dates ? Assistant.datesLine(out.dates, lang) : null,
        found: Boolean(out.found ?? data?.total_projects),
        source: aiUsed ? "ai" : "local",
        logId: data?.log_id || null
      }],
      projects: data && (data.total_projects > 0 || data.total_incomplete > 0) ? { ...data, answer_line: local } : null,
      actions: [],
      links: [{ label: en ? "Projects" : "المشاريع", screen: "Projects", params: {} }],
      aiUsed
    };
  }

  // Default & `resale` lock: strictly unit search without mixing Primary project Q&A.
  // One market per search. Only a unit code looks in both, since it names one unit.
  const byCode = /\b[a-z]{1,6}-?[a-z]?\d{2,}\b|\b[a-z]{1,6}-[a-z0-9]*\d[a-z0-9]*\b/i.test(cleanText);
  const marketLock = routeInfo.market || (byCode ? null : safeMode === "primary" ? "primary" : "resale");
  const searchCtx = ViewGuard.active() ? { lang } : { pool, AI, broker: actor, agency, lang, voicePaid, allowFranco: !freeAi, actionId };
  let searchText = cleanText;
  let parsedOverride = null;
  if (routeInfo.budgetBump) {
    searchText = routeInfo.budgetBump.baseQuery || cleanText;
    const decoded = routeInfo.budgetBump.f ? SearchLink.decodeFilters(routeInfo.budgetBump.f) : null;
    const baseMax = decoded
      ? (decoded.price_max != null ? Number(decoded.price_max) : Number(routeInfo.budgetBump.baseMaxPrice || 0))
      : Number(routeInfo.budgetBump.baseMaxPrice || 0);
    if (!decoded || !(baseMax > 0)) {
      return {
        intent: "clarify",
        modeUsed: safeMode,
        headline: en
          ? "Your previous search did not set a maximum budget — include the full budget (e.g. \"under 6 million\")."
          : "البحث اللي فات مكانش فيه حد أقصى للميزانية — اكتب الميزانية الجديدة كاملة (مثلاً: \"بحد أقصى 6 مليون\").",
        windowLabel: en ? "Missing budget baseline" : "مفيش ميزانية سابقة",
        cards: [],
        actions: searchText ? [{ kind: "change_search", label: en ? "Edit search" : "تعديل البحث", query: searchText }] : [],
        links: [],
        nextContext: null,
        aiUsed: false
      };
    }
    decoded.price_max = Math.round(baseMax + routeInfo.budgetBump.delta);
    parsedOverride = { intent: "search", transcript: searchText, language: lang, filters: decoded, meta: {} };
  }
  const found = await Search.search({
    pool,
    AI,
    agencyId: actor.agency_id,
    text: searchText,
    ctx: searchCtx,
    neverCharge: freeAi,
    pageSize: 20,
    market: marketLock,
    allowDrop: selection === "unit:drop",
    ...(parsedOverride ? { parsedOverride } : {})
  });
  const rows = Array.isArray(found.rows) ? found.rows : [];
  const photos = rows.length
    ? (await pool.query("SELECT DISTINCT ON (listing_id) listing_id, url FROM listing_images WHERE listing_id = ANY($1::uuid[]) AND agency_id = $2 AND (role IS NULL OR role NOT IN ('document', 'unrelated')) ORDER BY listing_id, position", [rows.map((r) => r.id), actor.agency_id])).rows
    : [];
  const photoOf = new Map(photos.map((p) => [p.listing_id, Storage.photoUrl(p.url)]));
  const thumbOf = new Map(photos.map((p) => [p.listing_id, Storage.thumbUrl(p.url)]));
  const items = rows.map((r) => unitDto(r, actor.id, photoOf, thumbOf));
  const reading = found.parsed?.filters ? String(formatInterpretation(found.parsed, lang) || "").replace(/\*/g, "") : "";
  const f = found.parsed?.filters ? SearchLink.encodeFilters(found.parsed.filters) : null;
  const aiUsed = found.source === "ai";
  const effectiveMarketLock = found.parsed?.filters?.market || marketLock || null;
  const appliedFilters = buildUnitAppliedFilters(found.parsed?.filters, effectiveMarketLock, en);
  const guesses = (found.parsed?.meta?.guesses || []).map((g) => ({ typed: g.typed, as: g.as }));
  const unapplied = found.parsed?.meta?.unapplied || [];
  const ignoredTerms = found.ignoredTerms || [];
  const sort = found.parsed?.filters?.sort || null;
  const total = Math.min(found.total || 0, Search.SNAPSHOT_MAX);
  const effectiveMaxPrice = found.parsed?.filters?.price_max ?? null;
  const searchNextContext = {
    job: "find_units",
    market: effectiveMarketLock,
    maxPrice: effectiveMaxPrice,
    f,
    originalQuery: searchText,
    unitCodes: rows.slice(0, 5).map((r) => r.code).filter(Boolean)
  };
  const understood = {
    job: "find_units",
    market: effectiveMarketLock,
    appliedFilters,
    filters: structuredUnitFilters(found.parsed?.filters),
    exclusions: routeInfo.exclusions || [],
    unsupportedFilters: unapplied
  };

  let counts;
  if (found.status === "results" || found.status === "none") {
    counts = { active: found.total || 0, sold: 0, archived: 0 };
    const others = Search.SEARCH_STATUSES.filter((x) => x !== "active");
    (await Promise.all(others.map((other) => Search.countByStatus(pool, actor.agency_id, found.parsed, other, found.fx)))).forEach((n, i) => (counts[others[i]] = n));
  }

  if (!items.length && found.status !== "ask") {
    return {
      intent: "unit_search",
      modeUsed: safeMode,
      headline: effectiveMarketLock === "resale" ? (en ? "No matching Resale units found" : "مفيش وحدات ريسيل مطابقة دلوقتي") : effectiveMarketLock === "primary" ? (en ? "No matching Primary units found" : "مفيش وحدات برايمري مطابقة دلوقتي") : (en ? "No matching units found" : "مفيش وحدات مطابقة دلوقتي"),
      windowLabel: reading,
      understood,
      units: { status: "none", total: 0, counts, statusCounts: counts, marketLock: effectiveMarketLock, sort, relaxed: Boolean(found.relaxed), reading, f, guesses, unapplied, ignoredTerms, items: [] },
      cards: [],
      suggestPrimary: effectiveMarketLock !== "primary",
      actions: effectiveMarketLock !== "primary" ? [{ kind: "pivot_mode", mode: "primary", label: en ? "Search Primary projects" : "دور في مشاريع المطورين (برايمري)" }] : [],
      links: [{ label: en ? "Unit filters" : "فلاتر الوحدات", screen: "UnitsList", params: {} }],
      nextContext: searchNextContext,
      aiUsed
    };
  }

  return {
    intent: "unit_search",
    modeUsed: safeMode,
    headline: found.status === "ask" ? (en ? "Part of this search wasn't understood" : "فيه جزء من البحث مش مفهوم") : en
      ? `${found.total || items.length} ${effectiveMarketLock === "resale" ? "Resale " : effectiveMarketLock === "primary" ? "Primary " : ""}unit(s) found`
      : `لقينا ${found.total || items.length} وحدة${effectiveMarketLock === "resale" ? " ريسيل" : effectiveMarketLock === "primary" ? " برايمري" : ""}`,
    windowLabel: reading,
    understood,
    units: {
      status: found.status === "ask" ? "ask" : "results",
      total,
      counts,
      statusCounts: counts,
      marketLock: effectiveMarketLock,
      sort,
      relaxed: Boolean(found.relaxed),
      reading,
      f,
      guesses,
      unapplied,
      ignoredTerms,
      ...(found.ask ? { ask: found.ask } : {}),
      items
    },
    cards: [],
    suggestPrimary: safeMode === "resale",
    actions: safeMode === "resale" ? [{ kind: "pivot_mode", mode: "primary", label: en ? "Check Primary projects too?" : "تشوف مشاريع برايمري كمان؟" }] : [],
    nextContext: searchNextContext,
    ...(freeAi && found.status === "ask" && selection !== "unit:drop" ? {
      awaitingSelection: true,
      choices: [{ id: "unit:drop", label: en ? "Search without those terms" : "ابحث من غير الكلمات دي" }]
    } : {}),
    aiUsed
  };
}

const { hidesAvatar } = require("../domain/avatars");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Adds `avatarUrl` (null when unset) to every broker named in the answer's cards; only this agency's brokers are looked up. */
async function withAvatars(pool, actor, answer) {
  const refs = [];
  for (const c of answer?.cards || []) {
    for (const i of c.items || []) if (i.assigneeId || i.brokerId) refs.push([i, i.assigneeId || i.brokerId]);
    for (const r of c.recommendedBrokers || []) refs.push([r, r.id]);
    for (const r of c.rows || []) if (UUID.test(r.key || "")) refs.push([r, r.key]);
    if (c.kind === "broker_scorecard" && c.broker?.id) refs.push([c.broker, c.broker.id]);
  }
  if (!refs.length || !actor?.agency_id) return answer;
  const { rows } = await pool.query("SELECT id, role, avatar_path FROM brokers WHERE agency_id = $1 AND id = ANY($2::uuid[])", [actor.agency_id, [...new Set(refs.map(([, id]) => id))]]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const [o, id] of refs) {
    const b = byId.get(id);
    o.avatarHidden = hidesAvatar(b?.role);
    o.avatarUrl = o.avatarHidden ? null : require("../lib/supabase").photoUrl(b?.avatar_path);
  }
  // Your own lead keeps your name but carries no holder id, so no app build offers "ask for update" from yourself.
  for (const c of answer.cards) if (c.kind === "stuck_leads") for (const i of c.items || []) if (i.assigneeId === actor.id) i.assigneeId = null;
  return answer;
}

/** Every answer carries follow-up chips (domain/assistantSuggestions), so no reply is a dead end. */
async function query(pool, params) {
  // The request language wins over the profile language for the answer text.
  if (params.lang === "en" || params.lang === "ar") params = { ...params, actor: { ...params.actor, preferred_lang: params.lang } };
  const r = await withAvatars(pool, params.actor, await queryInner(pool, params));
  if (r?.nextContext) r.nextContext.mode = Router.MODES.includes(params.mode) ? params.mode : "auto";
  const actor = params.actor;
  if (!r || r.error || r.intent === "lead_command" || r.awaitingSelection) return r;
  const role = Authz.isDataEntry(actor) ? "data_entry" : isManagerOrOwner(actor) ? "manager" : isTeamLead(actor) ? "team_lead" : "broker";
  const suggestions = Suggest.suggestionsFor({
    intent: r.notForRole ? "not_for_role" : r.intent,
    kind: r.intent === "unit_search" && r.units?.status === "none" ? "none" : undefined,
    role,
    lang: langOf(actor),
    solo: !hasMultiBrokerScope(actor),
    context: r.nextContext
  });
  const en = langOf(actor) === "en";
  const dealsContext = r.nextContext?.job === "deals_report" ? r.nextContext : null;
  if (dealsContext && r.intent === "crm_deals") {
    const followups = [];
    if (dealsContext.window?.key !== "last_month") {
      followups.push({ label: en ? "Last month" : "الشهر اللي فات", q: en ? "Last month" : "الشهر اللي فات" });
    }
    if (role === "manager" && hasMultiBrokerScope(actor) && !dealsContext.market && !dealsContext.areaQuery && !dealsContext.brokerQuery) {
      followups.push({ label: en ? "Closed deals by broker" : "الصفقات المقفولة لكل بروكر", q: en ? "Closed deals by broker" : "الصفقات المقفولة لكل بروكر" });
    }
    suggestions.splice(0, 1, ...followups);
  }
  if (r.intent === "crm_team" && isManagerOrOwner(actor) &&
      Router.classifyAssistantQuery({ text: params.text, mode: params.mode }).rankDeals &&
      Router.extractTimeWindow(params.text)?.key === "this_month") {
    suggestions.unshift({
      label: en ? "Compare with last month" : "قارن بالشهر اللي فات",
      q: en ? "Compare agency performance this month vs last month" : "قارن أداء الشركة الشهر ده بالشهر اللي فات"
    });
  }
  const again = String(params.text || "").trim();
  return { ...r, ...(!en && r.headline && { headline: rtlSafe(r.headline) }), suggestions: r.clarifyKind === "units_or_clients" ? r.suggestions : [...(r.suggestions || []), ...suggestions].filter((s) => s.q !== again).slice(0, 3) };
}

module.exports = { query, withAvatars };
