// domain/leadNextAction.js — Deterministic next-action guidance for a lead (pure, bilingual, zero AI).
// Shared by the web lead page and GET /api/v1/leads/:ref so brokers see the same next step everywhere.
"use strict";

const Stages = require("./leadStages");
const { L } = require("../lib/copy");

const VIEWING_OPEN = ["proposed", "confirmed", "reschedule"];

const STAGE_GUIDANCE = {
  contacted: { ar: ["افهم احتياج العميل", "حدّد المنطقة والميزانية والنوع وسجّلهم كطلب"], en: ["Understand requirements", "Capture area, budget, and property type as a request"] },
  viewing: { ar: ["أكّد المعاينة أو سجّل النتيجة", "لو المعاينة خلصت سجّل رأي العميل وحدّد الخطوة الجاية"], en: ["Confirm appointment or record outcome", "If the showing happened, log the outcome and next step"] },
  negotiation: { ar: ["تابع على العرض", "راجع موقف السعر وشروط الدفع وحدّد ميعاد متابعة"], en: ["Follow up on offer", "Check price/payment progress and schedule the next call"] },
  reservation: { ar: ["أكّد خطوات الحجز", "راجع الأوراق أو الدفع وحدّد ميعاد الإغلاق"], en: ["Confirm reservation progress", "Verify paperwork/payment and set the closing follow-up"] },
  future_opportunity: { ar: ["حدّد ميعاد رجوع للعميل", "سيب له تذكير لما يكون جاهز يكمّل"], en: ["Schedule reactivation", "Set a reminder for when the client is ready to resume"] }
};

function iso(v) {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * Computes the single highest-priority next action for a lead.
 * Priority:
 * 1. Overdue open follow-up
 * 2. Client asked to reschedule a viewing
 * 3. Past open viewing awaiting outcome
 * 4. Upcoming open viewing
 * 5. Upcoming open call follow-up
 * 6. New lead awaiting first contact
 * 7. Unanswered call awaiting retry
 * 8. Interested lead awaiting follow-up
 * 9. Stage-specific guidance for any other active lead without a next step
 * 10. Closure summary for won / lost / junk
 */
function forLead(lead, { viewing = null, showingAt, lang = "ar", now = new Date() } = {}) {
  if (!lead) return null;
  const nowMs = (now instanceof Date ? now : new Date(now)).getTime();

  // 10. Closed stages get a closure summary instead of a task.
  if (Stages.isClosed(lead.stage)) {
    if (lead.stage === "won") {
      return { code: "closed", tone: "ok", title: L(lang, "الصفقة اتقفلت", "Deal won"), reason: L(lang, "مفيش متابعة مطلوبة — راجع بيانات الصفقة لو محتاج", "No follow-up needed — review the deal record if needed"), action: null, at: null };
    }
    if (lead.stage === "lost") {
      return { code: "closed", tone: "muted", title: L(lang, "الليد اتقفل (ما تمّتش)", "Closed (Lost)"), reason: lead.lost_reason ? L(lang, `السبب: ${lead.lost_reason}`, `Reason: ${lead.lost_reason}`) : L(lang, "سجّل سبب الإغلاق لو هتراجعهم بعدين", "No loss reason recorded"), action: null, at: null };
    }
    return { code: "closed", tone: "muted", title: L(lang, "اتقفل بدون متابعة (سبام / رقم غلط)", "Closed without action (Junk)"), reason: L(lang, "مفيش خطوة مطلوبة", "No further action needed"), action: null, at: null };
  }

  const openFu = lead.follow_up_status === "open" && Boolean(iso(lead.next_follow_up_at));
  const fuAt = openFu ? iso(lead.next_follow_up_at) : null;
  const fuMs = fuAt ? Date.parse(fuAt) : null;
  const fuKind = openFu ? (lead.follow_up_kind === "viewing" ? "viewing" : "call") : null;

  const rawOpenViewing = viewing && VIEWING_OPEN.includes(viewing.status) ? viewing : null;
  // When showingAt is explicitly passed as null (from Leads.openShowingAt), any proposed/confirmed viewing already has its outcome recorded.
  const openViewing = rawOpenViewing && (rawOpenViewing.status === "reschedule" || showingAt === undefined || Boolean(iso(showingAt))) ? rawOpenViewing : null;
  const viewAt = openViewing ? iso(openViewing.starts_at) : iso(showingAt);
  const viewMs = viewAt ? Date.parse(viewAt) : null;

  // 1. Overdue commitment.
  if (openFu && fuMs < nowMs) {
    return {
      code: "overdue_follow_up",
      tone: "bad",
      title: fuKind === "viewing" ? L(lang, "معاينة فات ميعادها", "Overdue showing") : L(lang, "متابعة متأخرة", "Overdue follow-up"),
      reason: lead.follow_up_note || L(lang, "كلم العميل أو حدّد ميعاد جديد فوراً", "Call the client or reschedule right away"),
      action: fuKind === "viewing" ? "record_outcome" : "call",
      at: fuAt
    };
  }

  // 2. Client requested another viewing time.
  if (openViewing && openViewing.status === "reschedule") {
    return {
      code: "viewing_reschedule",
      tone: "warn",
      title: L(lang, "العميل طلب ميعاد معاينة تاني", "Client requested a new showing time"),
      reason: openViewing.client_note || L(lang, "راجع الميعاد المقترح وأكّد معاه", "Review the requested time and confirm"),
      action: "schedule_viewing",
      at: iso(openViewing.client_proposed_at) || viewAt
    };
  }

  // 3. Past open viewing awaiting an outcome.
  if (viewAt && viewMs <= nowMs) {
    return {
      code: "viewing_outcome",
      tone: "warn",
      title: L(lang, "سجّل نتيجة المعاينة", "Record viewing outcome"),
      reason: L(lang, "المعاينة فات ميعادها — سجّل حصل إيه وحدّد الخطوة الجاية", "The showing time passed — log the outcome and next step"),
      action: "record_outcome",
      at: viewAt
    };
  }

  // 4. Upcoming open viewing.
  if (viewAt && viewMs > nowMs) {
    return {
      code: "upcoming_viewing",
      tone: "accent",
      title: openViewing?.status === "confirmed" ? L(lang, "معاينة مؤكدة", "Confirmed showing") : L(lang, "معاينة محجوزة", "Upcoming showing"),
      reason: openViewing?.place || L(lang, "أكّد مع العميل قبل الميعاد", "Confirm details with the client ahead of time"),
      action: "schedule_viewing",
      at: viewAt
    };
  }

  // 5. Upcoming open call follow-up.
  if (openFu && fuMs >= nowMs) {
    return {
      code: "scheduled_follow_up",
      tone: "accent",
      title: L(lang, "متابعة مكالمة مجدولة", "Scheduled call follow-up"),
      reason: lead.follow_up_note || L(lang, "جهّز الوحدات أو النقاط اللي هتتكلم فيها", "Prepare talking points before calling"),
      action: "call",
      at: fuAt
    };
  }

  // 6. New lead awaiting first contact.
  if (lead.stage === "new" && !lead.last_contact_at && !lead.last_call_outcome) {
    return {
      code: "first_contact",
      tone: "warn",
      title: L(lang, "اتصل بالعميل أول مكالمة", "Call client (first contact)"),
      reason: L(lang, "ليد جديد لسه متواصلتش معاه", "New lead awaiting first contact"),
      action: "call",
      at: null
    };
  }

  // 7. Unanswered, busy, or callback call awaiting retry.
  if (["no_answer", "busy", "call_later"].includes(lead.last_call_outcome)) {
    const busy = lead.last_call_outcome === "busy";
    const later = lead.last_call_outcome === "call_later";
    return {
      code: "retry_no_answer",
      tone: "warn",
      title: later ? L(lang, "اتصل بالعميل تاني زي ما طلب", "Call client back as requested") : busy ? L(lang, "الخط كان مشغول — جرّب تاني", "Line was busy — retry") : L(lang, "حاول تكلمه تاني", "Retry unanswered call"),
      reason: later ? L(lang, "العميل طلب نكلمه بعدين — حدّد ميعاد مكالمة", "Client asked for a callback — schedule a time") : L(lang, "آخر مكالمة ما تمّتش — جرّب النهاردة أو بكرة وحدّد متابعة", "Last attempt didn't reach the client — retry and schedule a follow-up"),
      action: "call",
      at: null
    };
  }

  // 8. Interested client without a follow-up.
  if (lead.stage === "interested") {
    return {
      code: "interested_follow_up",
      tone: "warn",
      title: L(lang, "ابعت ترشيحات وحدّد متابعة", "Send matching properties"),
      reason: L(lang, "العميل مهتم ومفيش خطوة جاية متسجلة", "Interested client with no follow-up scheduled"),
      action: "schedule_follow_up",
      at: null
    };
  }

  // 9. Active stage without a next step.
  const guide = STAGE_GUIDANCE[lead.stage] || { ar: ["حدّد خطوة جاية", "مفيش متابعة متسجلة لليد ده"], en: ["Schedule follow-up", "No follow-up scheduled for this lead"] };
  return {
    code: "stage_guidance",
    tone: "muted",
    title: L(lang, guide.ar[0], guide.en[0]),
    reason: L(lang, guide.ar[1], guide.en[1]),
    action: "schedule_follow_up",
    at: null
  };
}

module.exports = { forLead };
