// domain/leadStages.js — The lead pipeline (Q4): stages, kinds, lawful bases and their rules (pure)
"use strict";

const Segments = require("./segments");

const STAGES = ["new", "contacted", "interested", "viewing", "negotiation", "reservation", "won", "lost", "future_opportunity", "junk"];
const SOLO_STAGES = ["new", "contacted", "viewing", "negotiation", "won", "lost"];

function visibleStages(ws, { includeJunk = false, currentStage = null } = {}) {
  if (!ws || Segments.allows(ws, "fullLeadStages")) return STAGES;
  const out = includeJunk ? [...SOLO_STAGES, "junk"] : [...SOLO_STAGES];
  if (currentStage && STAGES.includes(currentStage) && !out.includes(currentStage)) out.push(currentStage);
  return out;
}
const STAGE_LABELS = {
  new: ["🆕 جديد", "🆕 New"],
  contacted: ["📞 اتكلمنا", "📞 Contacted"],
  interested: ["👍 مهتم", "👍 Interested"],
  viewing: ["🏠 معاينة", "🏠 Showing"],
  negotiation: ["🤝 تفاوض", "🤝 Negotiation"],
  reservation: ["🏷️ حجز / EOI", "🏷️ Reservation"],
  won: ["✅ اتقفلت", "✅ Won"],
  lost: ["❌ ما تمّتش", "❌ Lost"],
  future_opportunity: ["🌱 فرصة مستقبلية", "🌱 Future opportunity"],
  junk: ["🗑️ سبام / رقم غلط", "🗑️ Junk"]
};
const CLOSED = ["won", "lost", "junk"];
/** SQL list of closed stages, e.g. `stage NOT IN ${CLOSED_SQL}`: the one definition of an open lead. */
const CLOSED_SQL = `(${CLOSED.map((x) => `'${x}'`).join(", ")})`;
const CALL_OUTCOMES = ["answered", "no_answer", "busy", "interested", "not_interested", "wrong_number", "call_later"];
const CALL_OUTCOME_LABELS = {
  answered: ["رد واتكلمنا", "Answered"],
  no_answer: ["ما ردش", "No answer"],
  busy: ["مشغول", "Busy"],
  interested: ["مهتم", "Interested"],
  not_interested: ["مش مهتم", "Not interested"],
  wrong_number: ["رقم غلط", "Wrong number"],
  call_later: ["كلّمني بعدين", "Call later"]
};
const UNREACHED_OUTCOMES = ["no_answer", "busy"];
const callOutcomeLabel = (outcome, lang) => pick(CALL_OUTCOME_LABELS, outcome, lang);
/** Never tried: a new lead nobody reached or called (a "no answer" or "busy" is a try). `p` is the SQL table prefix. */
const neverTriedSql = (p = "") => `${p}stage = 'new' AND ${p}last_contact_at IS NULL AND ${p}last_call_outcome IS NULL`;
const neverTried = (lead) => lead.stage === "new" && !lead.last_contact_at && !lead.last_call_outcome;

const KINDS = ["buyer", "tenant", "seller", "landlord"];
const KIND_LABELS = {
  buyer: ["مشتري", "Buyer"],
  tenant: ["مستأجر", "Tenant"],
  seller: ["بايع", "Seller"],
  landlord: ["مؤجر", "Landlord"]
};
// Buyers and tenants carry a request (step 7); sellers and landlords offer "➕ add their unit".
const WANTS_UNIT = ["buyer", "tenant"];

const LAWFUL_BASES = ["client_request", "consent", "existing_client"];
const BASIS_LABELS = {
  client_request: ["العميل طلب نتواصل معاه", "The lead asked to be contacted"],
  consent: ["بموافقة العميل", "The lead's consent"],
  existing_client: ["عميل حالي في الشركة", "An existing client of the agency"]
};

const FOLLOW_UP_KINDS = ["call", "viewing"];

// Q12: a common list plus Other (free text); the stored value is the English name, any other text is kept as typed.
const SOURCES = [
  ["WhatsApp", "واتساب"],
  ["Facebook", "فيسبوك"],
  ["Instagram", "إنستجرام"],
  ["TikTok", "تيك توك"],
  ["Google", "جوجل"],
  ["OLX-Dubizzle", "دوبيزل", "Dubizzle"],
  ["Property Finder", "بروبرتي فايندر"],
  ["Bayut", "بيوت"],
  ["Nawy", "نوّي"],
  ["Referral", "ترشيح"],
  ["Walk-in", "زيارة الشركة"],
  ["Call", "مكالمة واردة", "Inbound call"],
  ["Cold Call", "قوائم المكالمات"],
  ["Unit link", "لينك وحدة"]
];
const EXTRA_SOURCE_LABELS = {
  app: ["التطبيق", "App"],
  other: ["أخرى", "Other"],
  unknown: ["من غير مصدر", "No source"]
};
const sourceLabel = (source, lang) => {
  const s = String(source || "").trim();
  if (!s || s === "-" || s === "—") return lang === "en" ? "No source" : "من غير مصدر";
  const key = s.toLowerCase();
  const extra = EXTRA_SOURCE_LABELS[key];
  if (extra) return extra[lang === "en" ? 1 : 0];
  const hit = SOURCES.find((row) => row[0].toLowerCase() === key || row[1] === s);
  if (hit) return lang === "en" ? (hit[2] || hit[0]) : hit[1];
  return s;
};
const LOST_REASON_MAX = 200;
const LOST_REASONS = [
  ["price_too_high", "السعر عالي عليه", "Price too high"],
  ["budget_changed", "الميزانية اتغيّرت", "Budget changed"],
  ["bought_elsewhere", "اشترى من مكان تاني", "Bought elsewhere"],
  ["postponed", "أجّل الشرا", "Postponed purchase"],
  ["no_match", "ملقيناش حاجة مناسبة", "Couldn't find suitable property"],
  ["no_response", "مبقاش بيرد", "Stopped responding"],
  ["financing", "عنده مشكلة في التمويل", "Financing issue"],
  ["other", "سبب تاني", "Other"]
];

// Icons of the lead list filters, the same as the app's (stage filters carry theirs in the stage label).
const TAB_ICONS = { all: "📋", overdue: "⏰", due_today: "📅", upcoming: "🗓️", no_next_step: "❓", rotation: "⚡", no_answer: "📵", after_viewing: "💬", calls_today: "📞", overdue_calls: "⏰", viewings_today: "🏠", overdue_viewings: "⏰" };

const pick = (labels, key, lang) => (labels[key] ? labels[key][lang === "en" ? 1 : 0] : key);
const stageLabel = (stage, lang) => pick(STAGE_LABELS, stage, lang);
const kindLabel = (kind, lang) => pick(KIND_LABELS, kind, lang);
const basisLabel = (basis, lang) => pick(BASIS_LABELS, basis, lang);
const isClosed = (stage) => CLOSED.includes(stage);

/**
 * Checks a stage move (any stage may move to any other; lost needs a reason).
 * @returns {string|null} an error code (unknown_stage, lost_reason_required, lost_reason_too_long) or null
 */
function stageError(stage, lostReason) {
  if (!STAGES.includes(stage)) return "unknown_stage";
  if (stage === "lost") {
    const r = String(lostReason || "").trim();
    if (!r) return "lost_reason_required";
    if (r.length > LOST_REASON_MAX) return "lost_reason_too_long";
  }
  return null;
}

// One formatter for the process: building one costs far more than using it.
const CAIRO_PARTS = new Intl.DateTimeFormat("en-US", { timeZone: "Africa/Cairo", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });

/** Cairo's offset from UTC in minutes at an instant (Egypt has summer time). */
function cairoOffsetMinutes(at) {
  const p = Object.fromEntries(
    CAIRO_PARTS.formatToParts(at)
      .map((x) => [x.type, x.value])
  );
  const local = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute));
  return Math.round((local - Math.floor(at.getTime() / 60000) * 60000) / 60000);
}

/** Q5: the instant that is `hour`:00 Cairo time, `daysAhead` Cairo days after `now` (a date with no time means 10:00). */
function cairoDayAt(now, daysAhead = 0, hour = 10) {
  const shifted = new Date(now.getTime() + cairoOffsetMinutes(now) * 60000);
  const base = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate() + daysAhead, hour);
  if (hour === 0) return cairoMidnight(new Date(base).toISOString().slice(0, 10));
  const guess = new Date(base - 2 * 3600 * 1000);
  return new Date(base - cairoOffsetMinutes(guess) * 60000);
}

/** "2026-11-02T15:00" or "2026-11-02" (10:00) typed in Cairo time → the instant; null if invalid. */
function fromCairoLocal(text) {
  const m = String(text || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?$/);
  if (!m) return null;
  const base = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), m[4] === undefined ? 10 : Number(m[4]), m[5] === undefined ? 0 : Number(m[5]));
  if (Number.isNaN(base)) return null;
  const at = new Date(base - cairoOffsetMinutes(new Date(base - 2 * 3600 * 1000)) * 60000);
  return Number.isNaN(at.getTime()) ? null : at;
}

/** F9: a date or time field's default: the next round hour (Cairo) as "YYYY-MM-DDTHH:00". */
function nextHourLocal(now = new Date()) {
  return toCairoLocal(new Date(Math.floor(now.getTime() / 3600000) * 3600000 + 3600000)).slice(0, 13) + ":00";
}

/** F9: today in Cairo as "YYYY-MM-DD". */
const cairoDay = (now = new Date()) => toCairoLocal(now).slice(0, 10);

/** Days since this week's Saturday in Cairo (0 on Saturday): Egypt's week, so "this week" is Saturday to today everywhere. */
const cairoWeekBackDays = (now = new Date()) => {
  // No array destructuring: the app's jest loads this file through Babel, which would need @babel/runtime here.
  const p = cairoDay(now).split("-").map(Number);
  return (new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay() + 1) % 7;
};

/** First instant of the Cairo calendar month containing `now`. */
const cairoMonthStart = (now = new Date()) => cairoMidnight(`${cairoDay(now).slice(0, 7)}-01`);

/** First instant of the given Cairo calendar day, including on clock-change days. */
function cairoMidnight(ymd) {
  const m = String(ymd || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const check = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (Number.isNaN(check.getTime()) || check.toISOString().slice(0, 10) !== ymd) return null;
  let at = fromCairoLocal(`${ymd}T00:00`);
  if (!at) return null;
  // In spring, midnight can be skipped. In autumn, use the first instant of the day.
  const halfHour = 30 * 60 * 1000;
  while (cairoDay(at) < ymd) at = new Date(at.getTime() + halfHour);
  while (cairoDay(new Date(at.getTime() - halfHour)) === ymd) at = new Date(at.getTime() - halfHour);
  return cairoDay(at) === ymd ? at : null;
}

/** An instant → "2026-11-02T15:00" in Cairo time (for datetime-local inputs). */
function toCairoLocal(at) {
  if (!at) return "";
  const d = new Date(at);
  return new Date(d.getTime() + cairoOffsetMinutes(d) * 60000).toISOString().slice(0, 16);
}

/** Moves an instant by whole Cairo calendar days, keeping the same Cairo wall-clock time across DST changes. */
function addCairoDays(at, days = 1) {
  const src = new Date(at);
  const local = toCairoLocal(src);
  const m = local.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!m) return new Date(src.getTime() + days * 86400000);
  const day = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days)).toISOString().slice(0, 10);
  const next = fromCairoLocal(`${day}T${m[4]}:${m[5]}`);
  if (!next) return new Date(src.getTime() + days * 86400000);
  return new Date(next.getTime() + (src.getTime() % 60000));
}

/** Contacting a new lead moves it to contacted; later stages stay. */
const stageAfterContact = (stage) => (stage === "new" ? "contacted" : stage);

module.exports = {
  TAB_ICONS,
  STAGES,
  SOLO_STAGES,
  visibleStages,
  CLOSED,
  CLOSED_SQL,
  CALL_OUTCOMES,
  CALL_OUTCOME_LABELS,
  UNREACHED_OUTCOMES,
  neverTriedSql,
  neverTried,
  callOutcomeLabel,
  KINDS,
  WANTS_UNIT,
  LAWFUL_BASES,
  FOLLOW_UP_KINDS,
  SOURCES,
  sourceLabel,
  stageLabel,
  kindLabel,
  basisLabel,
  isClosed,
  LOST_REASON_MAX,
  LOST_REASONS,
  stageError,
  stageAfterContact,
  cairoOffsetMinutes,
  cairoDayAt,
  fromCairoLocal,
  toCairoLocal,
  addCairoDays,
  nextHourLocal,
  cairoDay,
  cairoMidnight,
  cairoMonthStart,
  cairoWeekBackDays
};
