// domain/tips.js — Daily unused-feature tips shown on Home after First Steps closes (no I/O).
// Both the website and the mobile app draw the exact same list from here.
"use strict";

const ALL_KINDS = ["solo", "broker", "team_lead", "manager", "owner", "data_entry"];
const MAX_SKIPS = 3;

const TIP_HREFS = {
  search: "/app/search",
  search_primary: "/app/search?mode=primary",
  unit_new: "/app/units/new",
  import: "/app/import",
  notifications_setup: "/app/settings#push",
  fx_rates: "/app/settings#fx",
  unit_share: "/app/units",
  units: "/app/units",
  compare: "/app/compare",
  leads: "/app/leads",
  team_rules: "/app/team#rules",
  owners: "/app/owners",
  ai_credits: "/app/usage#ai-limits",
  agency_logo: "/app/settings#brand",
  profile_photo: "/app/settings#profile-photo",
  units_no_photos: "/app/units?missingPhotos=1",
  units_missing: "/app/units/confirm?tab=details",
  map: "/app/map",
  support: "/app/support"
};

/** Each tip: id, who (account kinds), ready flag (null = always), target (null = awareness only), AR/EN copy. */
const TIPS = [
  {
    id: "search_shortcuts",
    who: ["solo", "broker", "team_lead", "manager", "owner"],
    ready: null,
    target: "search",
    arTitle: "اختصارات البحث",
    arBody: "دوس على خانة «بحث» وشوف الأسئلة الجاهزة والأخيرة بدل ما تكتب من الأول.",
    enTitle: "Search shortcuts",
    enBody: "Tap the Search bar to pick ready-made and recent questions instead of typing from scratch."
  },
  {
    id: "resale_primary",
    who: ["solo", "broker", "team_lead", "manager"],
    ready: null,
    target: "search_primary",
    arTitle: "ريسيل ولا برايمري؟",
    arBody: "البحث بيطلع ريسيل افتراضياً. اكتب أو قول «برايمري» لمشاريع المطورين.",
    enTitle: "Resale or primary?",
    enBody: "Search shows resale by default. Type or say \"primary\" for developer projects."
  },
  {
    id: "voice_search_add",
    who: ["solo", "broker", "team_lead", "data_entry"],
    ready: null,
    target: "search",
    arTitle: "ابحث أو ضيف بالصوت",
    arBody: "دوس على المايك واتكلم عشان تلاقي وحدة أو تملا البيانات.",
    enTitle: "Voice search & add",
    enBody: "Tap the mic and speak to find or add a unit."
  },
  {
    id: "import_excel_wa",
    who: ["solo", "manager", "owner", "data_entry"],
    ready: null,
    target: "import",
    arTitle: "تحميل من إكسيل أو واتساب",
    arBody: "عندك وحدات كتير؟ ارفع شيت إكسيل أو شات واتساب وراجعها قبل الحفظ.",
    enTitle: "Import Excel or WhatsApp",
    enBody: "Have lots of units? Upload a sheet or chat and review before saving."
  },
  {
    id: "alerts_quiet",
    who: ALL_KINDS,
    ready: "no_notifications",
    target: "notifications_setup",
    arTitle: "فعّل التنبيهات وساعات الهدوء",
    arBody: "يوصلك تنبيه أول ما ينزل ليد جديد أو ييجي ميعاد متابعة، من غير إزعاج بالليل.",
    enTitle: "Alerts & quiet hours",
    enBody: "Get alerted for new leads and follow-ups without getting buzzed at night."
  },
  {
    id: "safe_data_edits",
    who: ["solo", "broker", "team_lead", "manager"],
    ready: null,
    target: null,
    arTitle: "تعديل البيانات بأمان",
    arBody: "أي أمر بيغيّر بيانات بيسألك تأكد الأول قبل ما يحفظ.",
    enTitle: "Safe data edits",
    enBody: "Any command that changes data asks you to confirm before saving."
  },
  {
    id: "unit_link_flyer",
    who: ["solo", "broker", "team_lead"],
    ready: "has_unit",
    target: "unit_share",
    arTitle: "لينك وفلاير للعميل",
    arBody: "افتح أي وحدة وابعت لينك فيه الصور والتفاصيل، واعرف امتى العميل فتحه.",
    enTitle: "Unit link & flyer",
    enBody: "Open any unit to share a link with photos and details, and see when it's opened."
  },
  {
    id: "payment_offers",
    who: ["solo", "broker", "team_lead"],
    ready: "has_unit_for_sale",
    target: "units",
    arTitle: "حاسبة وعرض سداد",
    arBody: "من صفحة أي وحدة للبيع، افتح «حاسبة السداد» وابعت جدول PDF أو إكسيل على واتساب.",
    enTitle: "Payment offers",
    enBody: "On a unit for sale, open \"Payment calculator\" and send a PDF or Excel plan on WhatsApp."
  },
  {
    id: "client_shortlist",
    who: ["solo", "broker", "team_lead"],
    ready: "has_units_2",
    target: "compare",
    arTitle: "قارن وحدات للعميل",
    arBody: "اختار من 2 لـ 5 وحدات وابعتهم في لينك واحد؛ العميل يختار اللي عجبه ويرد عليك.",
    enTitle: "Client shortlist",
    enBody: "Pick 2 to 5 units in one link so the client can mark favourites or ask for a showing."
  },
  {
    id: "owner_confirm",
    who: ["solo", "broker", "team_lead", "data_entry"],
    ready: "has_unit",
    target: "units",
    arTitle: "تأكيد المالك بضغطة",
    arBody: "ابعت للمالك لينك خاص يأكد منه الوحدة والسعر من غير مكالمات طويلة.",
    enTitle: "Owner confirmation",
    enBody: "Send the owner a private link to confirm the unit and price in one tap."
  },
  {
    id: "saved_searches",
    who: ["solo", "broker", "team_lead"],
    ready: null,
    target: "search",
    arTitle: "حفظ البحث",
    arBody: "لقيت فلتر بتستخدمه كتير؟ احفظه عشان ترجعله بضغطة من «بحث».",
    enTitle: "Saved searches",
    enBody: "Save filters you repeat often so you can open them in one tap from Search."
  },
  {
    id: "track_refusal",
    who: ["solo", "broker", "team_lead"],
    ready: "has_lead",
    target: "leads",
    arTitle: "متنساش سبب الرفض",
    arBody: "لو العميل رفض وحدة، سجّل السبب عشان يظهرلك لو الوحدة اتعرضت عليه تاني.",
    enTitle: "Track why they said no",
    enBody: "Save the reason a client skips a unit so you see it if it comes up again."
  },
  {
    id: "ask_manager",
    who: ["broker", "team_lead"],
    ready: "has_lead",
    target: "leads",
    arTitle: "محتاج مديرك؟",
    arBody: "افتح صفحة الليد ودوس «اطلب مساعدة» بدل ما تنسخ التفاصيل على واتساب.",
    enTitle: "Ask your manager",
    enBody: "Open the client and tap \"Ask for help\" instead of copying details to WhatsApp."
  },
  {
    id: "team_numbers_search",
    who: ["owner", "manager", "team_lead"],
    ready: null,
    target: "search",
    arTitle: "أرقامك من البحث",
    arBody: "اسأل في «بحث» عن المتابعات المتأخرة أو شغل الفريق عشان توصلك الخلاصة فوراً.",
    enTitle: "Team numbers in Search",
    enBody: "Ask Search for late follow-ups or team status to get a quick summary."
  },
  {
    id: "lead_routing",
    who: ["owner", "manager"],
    ready: null,
    target: "team_rules",
    arTitle: "توزيع الليدز وقاعدة الرد",
    arBody: "ظبّط توزيع الليدز بالدور وإيه اللي يحصل لو بروكر اتأخر في الرد.",
    enTitle: "Lead routing & rules",
    enBody: "Rotate new leads automatically and decide what happens on late replies."
  },
  {
    id: "vip_owners",
    who: ["owner"],
    ready: "has_owner",
    target: "owners",
    arTitle: "مُلّاك VIP (سريين)",
    arBody: "علّم أي مالك كـ VIP عشان رقمه وبياناته تفضل مخفية وتبان ليك إنت بس.",
    enTitle: "VIP private owners",
    enBody: "Mark an owner as VIP so their phone and details stay hidden from the team."
  },
  {
    id: "ai_credits",
    who: ["owner"],
    ready: "has_brokers_2",
    target: "ai_credits",
    arTitle: "رصيد الذكاء الاصطناعي",
    arBody: "اختار الرصيد يبقى مشترك للفريق ولا بحد لكل بروكر من صفحة الاستهلاك.",
    enTitle: "AI credit caps",
    enBody: "Choose whether AI credits are shared or capped per broker on the Usage page."
  },
  {
    id: "agency_logo",
    who: ["owner", "solo"],
    ready: "no_logo",
    target: "agency_logo",
    arTitle: "لوجو الشركة",
    arBody: "ارفع اللوجو عشان يظهر على لينكات الوحدات والفلايرز وجداول السداد.",
    enTitle: "Brand your links",
    enBody: "Upload your logo so it appears on unit links, flyers and payment PDFs."
  },
  {
    id: "profile_photo",
    who: ALL_KINDS,
    ready: "no_avatar",
    target: "profile_photo",
    arTitle: "صورتك الشخصية",
    arBody: "ضيف صورتك عشان تظهر جنب اسمك وعلى اللينكات وعروض السداد اللي بتبعتها.",
    enTitle: "Profile photo",
    enBody: "Add your photo so it shows next to your name and on shared client links."
  },
  {
    id: "photo_order",
    who: ["data_entry", "solo", "manager"],
    ready: "has_missing_photos",
    target: "units_no_photos",
    arTitle: "رتّب الصور",
    arBody: "اسحب صور الوحدة عشان ترتبها — أول صورة هي الغلاف اللي بيشوفه العميل.",
    enTitle: "Cover photo order",
    enBody: "Drag unit photos into order — the first one becomes the client cover photo."
  },
  {
    id: "missing_details",
    who: ["data_entry"],
    ready: "has_missing_details",
    target: "units_missing",
    arTitle: "فلتر البيانات الناقصة",
    arBody: "افتح قائمة البيانات الناقصة عشان تكمّل السعر أو المساحة أو المكان بسرعة.",
    enTitle: "Missing details filter",
    enBody: "Open the missing-details list to fill in price, area or location fast."
  },
  {
    id: "use_map",
    who: ALL_KINDS,
    ready: "has_unit",
    target: "map",
    arTitle: "الخريطة",
    arBody: "افتح الخريطة عشان تشوف الوحدات والمشاريع حسب المكان وتقارن المناطق بسرعة.",
    enTitle: "Explore on the map",
    enBody: "Open the map to browse units and projects by location and compare areas fast."
  },
  {
    id: "fx_rates",
    who: ["solo", "manager", "owner"],
    ready: "no_fx_rates",
    target: "fx_rates",
    arTitle: "ظبّط أسعار العملات",
    arBody: "لو بتتعامل بالدولار أو اليورو، حدّد أسعار التحويل عشان الإجماليات والمقارنات تبقى دقيقة.",
    enTitle: "Set exchange rates",
    enBody: "If you price or close deals in USD or EUR, set your rates so totals and comparisons stay accurate."
  },
  {
    id: "support_suggestions",
    who: ALL_KINDS,
    ready: null,
    target: "support",
    arTitle: "الدعم والاقتراحات",
    arBody: "عندك مشكلة أو فكرة جديدة؟ ابعتلنا من «الدعم والاقتراحات» مع سكرين شوت لو محتاج وهيجيلك إشعار أول ما نرد.",
    enTitle: "Support & suggestions",
    enBody: "Have a question or an idea? Message us from Support & Suggestions with a screenshot and get notified when we reply."
  }
];

const BY_ID = new Map(TIPS.map((t) => [t.id, t]));

/** Simple deterministic day hash so the same tip stays put all day until retired or flipped. */
function dayIndex(dayStr, len) {
  let h = 0;
  const s = String(dayStr || "");
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return len ? h % len : 0;
}

/**
 * buildTips({ kind, checklistOpen, ready, used, state, today, firstUnitCode }, lang)
 * → { open, paused, skips, items, index }
 */
function buildTips({ kind, checklistOpen = false, ready = {}, used = {}, state = {}, today = "", firstUnitCode = null } = {}, lang = "ar") {
  const paused = Boolean(state?.paused);
  const skips = Number(state?.skips || 0);
  if (paused || checklistOpen) return { open: false, paused, skips, items: [], index: 0 };
  const seen = new Set(Array.isArray(state?.seen) ? state.seen : []);
  const en = lang === "en";
  const items = TIPS
    .filter((t) => t.who.includes(kind) && !seen.has(t.id) && !used[t.id] && (!t.ready || Boolean(ready[t.ready])))
    .map((t) => {
      const isShareUnit = t.target === "unit_share" && firstUnitCode;
      const href = isShareUnit
        ? `/app/units/${encodeURIComponent(firstUnitCode)}?highlight=share`
        : t.target ? TIP_HREFS[t.target] : null;
      return {
        id: t.id,
        title: en ? t.enTitle : t.arTitle,
        body: en ? t.enBody : t.arBody,
        target: t.target,
        href,
        ...(isShareUnit ? { unitCode: firstUnitCode } : {})
      };
    });
  if (!items.length) return { open: false, paused: false, skips, items: [], index: 0 };
  const kept = state?.shownDay === today && state?.shownId ? items.findIndex((i) => i.id === state.shownId) : -1;
  const index = kept >= 0 ? kept : dayIndex(today, items.length);
  return { open: true, paused: false, skips, items, index };
}

/** Apply one user action to brokers.onboarding.tips state (pure). */
function applyTipAction(state = {}, action, tipId, today = "") {
  const prev = {
    seen: Array.isArray(state?.seen) ? [...state.seen] : [],
    skips: Number(state?.skips || 0),
    paused: Boolean(state?.paused),
    shownDay: state?.shownDay || "",
    shownId: state?.shownId || ""
  };
  if (action === "reopen") return { next: { ...prev, paused: false, skips: 0 }, event: null };
  if (action === "try") return { next: { ...prev, skips: 0 }, event: "daily_tip_try" };
  if (action === "got_it") {
    if (tipId && BY_ID.has(tipId) && !prev.seen.includes(tipId)) prev.seen.push(tipId);
    return { next: { ...prev, skips: 0, shownDay: today, shownId: "" }, event: "daily_tip_got_it" };
  }
  if (action === "dismiss") {
    const skips = prev.skips + 1;
    const paused = skips >= MAX_SKIPS;
    return { next: { ...prev, skips, paused, shownDay: today, shownId: "" }, event: "daily_tip_dismiss", pausedNow: paused };
  }
  return { next: prev, event: null };
}

module.exports = { TIPS, BY_ID, TIP_HREFS, MAX_SKIPS, buildTips, applyTipAction };
