// domain/leadCard.js — How a lead reads: reference, display name, the card, timeline lines (pure, both languages)
// A lead with no name is "Client ••5678", never an invented name. Notes stay internal: they are on the
// broker's card only, never in a client copy or a public page.
"use strict";

const Phone = require("./phone");
const Stages = require("./leadStages");
const Describe = require("./describe");
const Places = require("./places");

const { L } = require("../lib/copy");

/** 42 → "L-0042". */
const refLabel = (ref) => `L-${String(ref).padStart(4, "0")}`;

/** "L-0042", "l-42", "ل-42", "#L42" → 42; anything else → null. */
function parseRef(text) {
  const m = Phone.toAsciiDigits(String(text || "")).trim().match(/^#?(?:L|ل)\s*-?\s*0*(\d{1,7})$/i);
  return m && Number(m[1]) > 0 ? Number(m[1]) : null;
}

/** The lead's name, or "Client ••5678" / "ليد ••5678". */
function displayName(lead, lang) {
  const name = String(lead?.name || "").trim();
  if (name) return name;
  return L(lang, `ليد ••${Phone.last4(lead?.phone_e164)}`, `Client ••${Phone.last4(lead?.phone_e164)}`);
}

/** One line for lists: "L-0042 · Ahmed · 🆕 New". */
function listLine(lead, lang) {
  return `${refLabel(lead.ref)} · ${displayName(lead, lang)} · ${Stages.stageLabel(lead.stage, lang)}`;
}

/** A client request (canonical search filters) in one line: "Villa · sale · New Cairo or Sheikh Zayed · up to 9M EGP · 3 bedrooms". */
function requestSummary(f, lang = "ar") {
  if (!f) return "";
  const en = lang === "en";
  const parts = [];
  const types = (f.property_types || []).map((t) => (Describe.TYPE_LABELS[t] ? Describe.TYPE_LABELS[t][en ? 1 : 0] : t));
  if (types.length) parts.push(types.join(en ? " or " : " أو "));
  if (f.listing_type) parts.push(f.listing_type === "rent" ? L(lang, "إيجار", "rent") : L(lang, "بيع", "sale"));
  const title = (x) => (en ? x.replace(/\b[a-z]/g, (c) => c.toUpperCase()) : x);
  const places = [...(f.places || []).map((p) => Places.placeName(p.kind, p.key)?.[en ? "en" : "ar"]).filter(Boolean).map(title), ...(f.area_scope?.names || []), ...(f.place_terms || [])];
  if (places.length) parts.push(places.join(en ? " or " : " أو "));
  const cur = f.currency || "EGP";
  if (f.price_min && f.price_max) parts.push(L(lang, `من ${Describe.money(f.price_min, lang, cur)} لـ ${Describe.money(f.price_max, lang, cur)}`, `${Describe.money(f.price_min, lang, cur)} to ${Describe.money(f.price_max, lang, cur)}`));
  else if (f.price_max) parts.push(L(lang, `لحد ${Describe.money(f.price_max, lang, cur)}`, `up to ${Describe.money(f.price_max, lang, cur)}`));
  else if (f.price_min) parts.push(L(lang, `من ${Describe.money(f.price_min, lang, cur)}`, `from ${Describe.money(f.price_min, lang, cur)}`));
  if (f.max_installment) parts.push(L(lang, `قسط شهري لحد ${Describe.money(f.max_installment, lang, cur)}`, `monthly installment up to ${Describe.money(f.max_installment, lang, cur)}`));
  if (f.max_down_payment) parts.push(L(lang, `مقدم لحد ${Describe.money(f.max_down_payment, lang, cur)}`, `down payment up to ${Describe.money(f.max_down_payment, lang, cur)}`));
  if (f.bedrooms_min || f.bedrooms_max) {
    const a = f.bedrooms_min;
    const b = f.bedrooms_max;
    const n = a && b && a !== b ? `${a}-${b}` : a || b;
    parts.push(L(lang, `${n} غرف`, `${n} bedrooms`));
  }
  if (f.area_min || f.area_max) parts.push(`${f.area_min || ""}${f.area_min && f.area_max ? "-" : ""}${f.area_max || ""} ${L(lang, "م²", "m²")}`);
  if (f.delivery_ready) parts.push(L(lang, "استلام فوري", "ready to move"));
  return parts.join(" · ");
}

const when = (d) => (d ? Stages.toCairoLocal(d).replace("T", " ") : "");

/**
 * The broker's card for a lead (WhatsApp text and the web header).
 * @param {Object} opts - { lang, assigneeName, request (one-line summary), now }
 */
function card(lead, { lang = "ar", assigneeName = null, request = null } = {}) {
  const lines = [`👤 ${displayName(lead, lang)} · ${refLabel(lead.ref)}`];
  lines.push(`📱 ${(lead.phones?.length ? lead.phones : [lead.phone_e164]).map((p) => Phone.displayPhone(p)).join(" · ")}`);
  lines.push(`${Stages.kindLabel(lead.kind, lang)} · ${Stages.stageLabel(lead.stage, lang)}${lead.stage === "lost" && lead.lost_reason ? ` (${lead.lost_reason})` : ""}`);
  if (lead.hot_at) lines.push(L(lang, "🔥 ليد مهتم جداً", "🔥 Hot client"));
  if (request) lines.push(`🔎 ${request}`);
  if (lead.follow_up_status === "open" && lead.next_follow_up_at) {
    const what = lead.follow_up_kind === "viewing" ? L(lang, "معاينة", "Showing") : L(lang, "متابعة", "Follow-up");
    lines.push(`⏰ ${what}: ${when(lead.next_follow_up_at)}${lead.follow_up_note ? ` · ${lead.follow_up_note}` : ""}`);
  } else if (!Stages.isClosed(lead.stage)) {
    lines.push(L(lang, "⏰ مفيش خطوة جاية", "⏰ No next step"));
  }
  if (assigneeName) lines.push(L(lang, `🧑‍💼 مع: ${assigneeName}`, `🧑‍💼 With: ${assigneeName}`));
  else if (lead.assigned_broker_id === null) lines.push(L(lang, "🧑‍💼 مش متسلم لحد", "🧑‍💼 Unassigned"));
  if (lead.notes) lines.push(`📝 ${lead.notes}`);
  return lines.join("\n");
}

function routingExplanation(d, lang) {
  if (!d?.to_name) return null;
  if (d.routing_reason === "team_lead_fallback") {
    return L(lang, `اتسلم لـ ${d.to_name}، التيم ليد، عشان مفيش بروكر متاح في الفريق`, `Assigned to ${d.to_name}, the team lead, because no team broker was available`);
  }
  if (!Number.isInteger(d.open_leads)) return null;
  if (d.routing_reason === "fewest_open_team") {
    return L(lang, `اتسلم لـ ${d.to_name} عشان عنده أقل عدد ليدز مفتوحة بين المتاحين في الفريق (${d.open_leads})`, `Assigned to ${d.to_name}: fewest open leads among available team brokers (${d.open_leads})`);
  }
  return d.routing_reason === "fewest_open"
    ? L(lang, `اتسلم لـ ${d.to_name} عشان عنده أقل عدد ليدز مفتوحة بين المتاحين (${d.open_leads})`, `Assigned to ${d.to_name}: fewest open leads among available brokers (${d.open_leads})`)
    : null;
}

/** An offer event in words (services/leadOffers.js). */
function offerLine(d, lang) {
  const what = [Describe.money(d.amount, lang, d.currency), d.code].filter(Boolean).join(" · ");
  if (d.action === "accepted") return L(lang, `🤝 العرض اتقبل: ${what}`, `🤝 Offer accepted: ${what}`);
  if (d.action === "declined") return L(lang, `✖️ العرض اترفض: ${what}`, `✖️ Offer declined: ${what}`);
  return d.by === "owner" ? L(lang, `💬 المالك عرض ${what}`, `💬 The owner offered ${what}`) : L(lang, `💬 العميل عرض ${what}`, `💬 The client offered ${what}`);
}

/** One timeline line for an event row ({ kind, data, broker_name, created_at, undone_at }). */
function timelineLine(ev, lang) {
  const d = ev.data || {};
  const who = ev.broker_name ? ` · ${ev.broker_name}` : "";
  const text = (() => {
    switch (ev.kind) {
      case "created":
        return L(lang, "🆕 اتسجل", "🆕 Added");
      case "inquiry":
        return d.colleague ? L(lang, "📨 زميل حاول يسجله تاني", "📨 A colleague tried to add them again") : L(lang, "📨 سأل تاني", "📨 Asked again");
      case "assigned": {
        const explanation = routingExplanation(d, lang);
        const note = d.handover_note ? ` — ${d.handover_note}` : "";
        if (explanation) return `🧑‍💼 ${explanation}${note}`;
        return (d.to_name ? L(lang, `🧑‍💼 اتسلم لـ ${d.to_name}`, `🧑‍💼 Assigned to ${d.to_name}`) : L(lang, "🧑‍💼 رجع للمجموعة", "🧑‍💼 Back to the unassigned pool")) + note;
      }
      case "stage":
        return `➡️ ${Stages.stageLabel(d.to, lang)}${d.lost_reason ? ` (${d.lost_reason})` : ""}`;
      case "note":
        return `📝 ${d.text || ""}`;
      case "contacted":
        return `${L(lang, "📞 اتكلمنا", "📞 Contacted")}${d.outcome && d.outcome !== "answered" ? `: ${Stages.callOutcomeLabel(d.outcome, lang)}` : ""}`;
      case "follow_up_set":
        return `⏰ ${d.kind === "viewing" ? L(lang, "معاينة", "Showing") : L(lang, "متابعة", "Follow-up")} ${when(d.at)}`;
      case "follow_up_done":
        if (d.came === false) return L(lang, "✖️ العميل مجاش المعاينة", "✖️ Did not come to the showing");
        if (d.reaction) {
          const why = require("../services/showingReason").REASONS[d.reaction];
          if (why) return `${L(lang, "✔️ اتعاين", "✔️ Showing done")}: ${L(lang, ...why)}`;
        }
        return L(lang, "✔️ المتابعة خلصت", "✔️ Follow-up done");
      case "follow_up_cancelled":
        return `✖️ ${L(lang, "مكالمة المتابعة اتلغت", "Follow-up call cancelled")}${d.at ? ` (${when(d.at)})` : ""}`;
      case "request_set":
        return L(lang, "🔎 الطلب اتحدث", "🔎 Request updated");
      case "match_sent":
        return L(lang, `📤 اتبعتله ${d.code || "وحدة"}`, `📤 Sent ${d.code || "a unit"}`);
      case "share_opened":
        return L(lang, `👀 فتح ${d.code || "الرابط"}`, `👀 Opened ${d.code || "the link"}`);
      case "payment_offer":
        return L(lang, `📄 اتبعتله عرض سداد${d.code ? ` ${d.code}` : ""}`, `📄 Payment offer sent${d.code ? ` ${d.code}` : ""}`);
      case "offer":
        return offerLine(d, lang);
      case "deal":
        return d.ref ? L(lang, `🤝 صفقة D-${String(d.ref).padStart(4, "0")}${d.unit_code ? ` · ${d.unit_code}` : ""}`, `🤝 Deal D-${String(d.ref).padStart(4, "0")}${d.unit_code ? ` · ${d.unit_code}` : ""}`) : L(lang, "💰 صفقة", "💰 Deal");
      case "exported":
        return L(lang, "📦 اتصدّرت بياناته", "📦 Data exported");
      case "merged":
        return d.from_ref
          ? L(lang, `🔗 اتدمج معاه ${refLabel(d.from_ref)}${d.from_name ? ` (${d.from_name})` : ""}`, `🔗 Merged with ${refLabel(d.from_ref)}${d.from_name ? ` (${d.from_name})` : ""}`)
          : L(lang, "🔗 رقم إضافي اتضاف", "🔗 Another number added");
      case "flag":
        return `🙋 ${L(lang, "محتاج مدير", "Needs manager")}: ${d.text || ""}`;
      case "flag_handled":
        return `✅ ${L(lang, "المدير خلّص", "Manager handled")}${d.reply ? `: ${d.reply}` : ""}`;
      case "undo":
        return L(lang, "↩️ تراجع", "↩️ Undone");
      default:
        return ev.kind;
    }
  })();
  return `${when(ev.created_at)} ${text}${who}${ev.undone_at ? L(lang, " (اتلغى)", " (undone)") : ""}`;
}

/**
 * F16: what tells two clients with the same name apart: "…4567 · 3 days ago" (last contact; "not contacted yet"
 * when none).
 */
function whoHint(lead, lang = "ar", now = new Date()) {
  const digits = String((lead.phones || [])[0] || "").replace(/\D/g, "");
  const parts = digits ? [`…${digits.slice(-4)}`] : [];
  const at = lead.last_contact_at ? new Date(lead.last_contact_at) : null;
  if (!at) parts.push(lead.last_call_outcome ? L(lang, "اتجرب ومردش", "tried, no answer") : L(lang, "لسه محدش كلمه", "not contacted yet"));
  else {
    const days = Math.max(0, Math.floor((now - at) / 86400000));
    const ago = days === 2 ? "من يومين" : days >= 3 && days <= 10 ? `من ${days} أيام` : `من ${days} يوم`;
    parts.push(days === 0 ? L(lang, "النهارده", "today") : days === 1 ? L(lang, "امبارح", "yesterday") : L(lang, ago, `${days} days ago`));
  }
  return parts.join(" · ");
}

module.exports = { refLabel, parseRef, displayName, listLine, requestSummary, card, timelineLine, offerLine, routingExplanation, whoHint };
