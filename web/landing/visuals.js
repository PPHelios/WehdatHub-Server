"use strict";

const { PATHS } = require("../icons");

// Fictional values for the guide illustrations. Each label is Arabic followed by English.
const screens = {
  "voice-search": ["mic", "البحث في الوحدات|Search listings", "شقة ٣ نوم في التجمع لحد ٦ مليون|3-bedroom apartment in New Cairo up to EGP 6m", [
    ["units", "شقة في النرجس|Apartment in Narges", "٣ نوم، ١٤٥ م²|3 beds، 145 m²", "٥٫٦ مليون ج.م.|EGP 5.6m"],
    ["units", "شقة في البنفسج|Apartment in Banafseg", "٣ نوم، ١٥٥ م²|3 beds، 155 m²", "٥٫٩ مليون ج.م.|EGP 5.9m"]
  ]],
  "buyer-matching": ["search-check", "مطابقات طلبات العملاء|Client request matches", "طلب مريم، الشيخ زايد، ٣ نوم، لحد ٥ مليون|Mariam’s request، Sheikh Zayed، 3 beds، up to EGP 5m", [
    ["bell", "شقة جديدة مطابقة|New matching apartment", "الشيخ زايد، ٣ نوم، ١٤٠ م²|Sheikh Zayed، 3 beds، 140 m²", "٤٫٨ مليون ج.م.|EGP 4.8m"],
    ["clipboard", "طلب مريم عادل|Mariam Adel’s request", "الجراج يفضّل لو متاح|Parking preferred if available", "التنبيهات شغالة|Alerts on"]
  ]],
  "property-inventory": ["units", "ستوك المكتب|Office inventory", "وحدات البيع والإيجار|Sale and rental listings", [
    ["building", "شقة في الحي السابع|Apartment in District 7", "الشيخ زايد، ١٥٠ م²، متشطبة|Sheikh Zayed، 150 m²، finished", "متاحة للبيع|For sale"],
    ["key", "شقة في الرحاب|Apartment in Al Rehab", "١٢٠ م²، الدور التاني|120 m²، second floor", "متاحة للإيجار|For rent"],
    ["check", "شقة في النرجس|Apartment in Narges", "١٤٥ م²، متشطبة|145 m²، finished", "تم التأكيد|Confirmed"]
  ]],
  "client-sharing": ["link", "معاينة رابط العرض|Public listing preview", "شقة للبيع في التجمع|Apartment for sale in New Cairo", [
    ["bed", "٣ نوم، ١٤٥ م²|3 beds، 145 m²", "النرجس، متشطبة|Narges، finished", "٥٫٦ مليون ج.م.|EGP 5.6m"]
  ], "photo"],
  "payment-plans": ["money", "حاسبة التقسيط|Installment calculator", "سعر الوحدة ٨٬٠٠٠٬٠٠٠ ج.م.|Unit price EGP 8,000,000", [
    ["money", "المقدم ١٠٪|Down payment 10%", "مبلغ الحجز والمقدم في المثال|Upfront in this example", "٨٠٠٬٠٠٠ ج.م.|EGP 800,000"],
    ["calendar", "المبلغ المتبقي|Remaining amount", "قبل مصاريف الصيانة والاستلام|Before maintenance and handover fees", "٧٬٢٠٠٬٠٠٠ ج.م.|EGP 7,200,000"],
    ["spreadsheet", "جدول الدفعات|Payment schedule", "تنزيل جدول الدفعات إكسيل|Download the schedule to Excel", "Excel"]
  ]],
  "payment-offers": ["calculator", "خطط السداد للعميل والبحث بالميزانية|Payment plans & budget search", "مقدم ٨٠٠٬٠٠٠ ج.م.، قسط ١٠٠٬٠٠٠ ج.م. شهريًا|Down EGP 800k, installment EGP 100k/mo", [
    ["link", "لينك عرض للعميل|Client offer link", "برايمري أو ريسيل، جاهز على واتساب|Primary or resale, ready for WhatsApp", "جاهز|Ready"],
    ["spreadsheet", "جدول سداد PDF|Branded schedule PDF", "بلوجو شركتك ومع العمولة لو حابب|With your logo and optional commission", "PDF"],
    ["search-check", "بحث بالميزانية|Budget search", "وحدات تناسب المقدم والقسط|Units matching down & monthly", "٣ وحدات|3 units"]
  ]],
  "branded-ads": ["photos", "إعلان جاهز بلوجو شركتك|Branded ad preparation", "فيسبوك · إنستجرام · واتساب|Facebook · Instagram · WhatsApp", [
    ["photos", "صور بلوجو شركتك|Logo-stamped photos", "اللوجو بيتطبع مباشرة على الصور|Logo placed straight on unit photos", "جاهز|Ready"],
    ["edit", "نص إعلان قابل للتعديل|Editable ad copy", "اختار جمل الجذب واحتفظ بتعديلاتك|Toggle hooks and keep your edits", "فيسبوك|Facebook"],
    ["clipboard", "نسخ ونشر فوري|Copy & post", "من غير برامج تصميم إضافية|No extra design app needed", "خطوة واحدة|1 step"]
  ]],
  "notifications-inbox": ["bell", "صندوق الإشعارات والتنبيهات الخاصة|Notifications inbox & private alerts", "مجمّعة باليوم · فلتر غير المقروء|Day-grouped · unread filter", [
    ["bell", "اليوم · ليد جديد|Today · New lead", "اضغط تفتح ملف العميل مباشرة|Tap to open the lead straight away", "غير مقروء|Unread", "warn"],
    ["lock", "تنبيه مكالمة خاص|Private cold-call alert", "بدون إظهار بيانات العميل على القفل|Client info hidden on lock screen", "محمي|Private"],
    ["calendar", "تذكير متابعة|Follow-up reminder", "موعد مكالمة الساعة ٣:٣٠ م|Call scheduled at 3:30 pm", "اليوم|Today"]
  ]],
  "lead-follow-up": ["phone", "متابعات العملاء|Client follow-ups", "المتابعات المتأخرة واللي معادها النهارده|Overdue and due today", [
    ["phone", "ندى سامي|Nada Samy", "عايزة تشوف بديل في دور أعلى|Wants to see an alternative on a higher floor", "متأخرة|Overdue", "warn"],
    ["chat", "مروان فؤاد|Marwan Fouad", "تأكيد الميزانية قبل ترشيح وحدات|Confirm budget before shortlisting", "النهارده|Today"]
  ]],
  "viewing-calendar": ["calendar", "معاينات الأسبوع|This week’s viewings", "السبت ٩ مايو|Saturday 9 May", [
    ["calendar", "مريم عادل|Mariam Adel", "شقة في الشيخ زايد|Apartment in Sheikh Zayed", "١١:٠٠ ص|11:00 am"],
    ["calendar", "زياد هشام|Ziad Hesham", "شقة في التجمع|Apartment in New Cairo", "٣:٣٠ م|3:30 pm"],
    ["calendar", "ندى سامي|Nada Samy", "دوبلكس في الرحاب|Duplex in Al Rehab", "٦:٠٠ م|6:00 pm"]
  ], "calendar"],
  "lead-distribution": ["team", "الليدز الجديدة|New leads", "حملة فيسبوك، شقق التجمع|Facebook campaign، New Cairo apartments", [
    ["user-plus", "ليلى محمود|Laila Mahmoud", "وصلت النهارده، لسه مفيش تواصل|Arrived today، no contact yet", "من غير مسؤول|Unassigned", "warn"],
    ["leads", "مروان فؤاد|Marwan Fouad", "البروكر المسؤول، سارة علي|Assigned to Sara Ali", "تم التواصل|Contacted"]
  ]],
  "campaign-tracking": ["chart", "نتائج الحملات|Campaign results", "مقارنة حسب الليدز والمعاينات|Comparison by leads and viewings", [
    ["chart", "شقق التجمع|New Cairo apartments", "٢٠ ليد، ٤ معاينات|20 leads، 4 viewings", "٢٠٪|20%"],
    ["chart", "شقق زايد|Zayed apartments", "٥٠ ليد، ٥ معاينات|50 leads، 5 viewings", "١٠٪|10%"]
  ], "campaign"],
  "deals-commissions": ["deal", "بيانات الصفقة|Deal overview", "بيع شقة في النرجس|Apartment sale in Narges", [
    ["building", "قيمة البيع|Sale value", "إغلاق الصفقة، ٩ مايو|Closed، 9 May", "٤٬٠٠٠٬٠٠٠ ج.م.|EGP 4,000,000"],
    ["money", "عمولة المكتب|Agency commission", "٢٪ من قيمة البيع|2% of sale value", "٨٠٬٠٠٠ ج.م.|EGP 80,000"],
    ["team", "نصيب البروكر|Broker share", "٢٥٪ من عمولة المكتب|25% of agency commission", "٢٠٬٠٠٠ ج.م.|EGP 20,000"]
  ]],
  "ai-assistant": ["spark", "اسأل وحدات هب|Ask Wehdat Hub", "ورّيني شقق الإيجار في المعادي لحد ٢٥ ألف في الشهر|Show me rentals in Maadi up to EGP 25,000 per month", [
    ["units", "شقة في دجلة|Apartment in Degla", "١٢٥ م²، ٢ نوم|125 m²، 2 beds", "٢٣ ألف ج.م. شهريًا|EGP 23k / month"],
    ["units", "شقة في سرايات المعادي|Apartment in Maadi Sarayat", "١٣٠ م²، ٢ نوم|130 m²، 2 beds", "٢٥ ألف ج.م. شهريًا|EGP 25k / month"]
  ]],
  "project-questions": ["catalogue", "بحث المشروعات|Project search", "إيه أنظمة السداد المتسجلة لمشروع وادي النخيل؟|Which plans are recorded for Palm Valley?", [
    ["calendar", "أنظمة السداد|Payment plans", "المقدم ١٠٪، التقسيط على ٦ سنين|10% down، 6 years", "من بيانات المشروع|Project record"],
    ["help", "وديعة الصيانة|Maintenance deposit", "مفيش مبلغ مسجّل|Amount not recorded", "راجع المطوّر|Check with developer", "warn"]
  ]],
  "client-search": ["spark", "اسأل وحدات هب|Ask Wehdat Hub", "مين من عملائي بيدوّر على شقة ٣ نوم في زايد؟|Which of my clients want a three-bedroom apartment in Zayed?", [
    ["leads", "ندى سامي|Nada Samy", "٣ نوم في الشيخ زايد، لحد ٦ مليون|3 bedrooms in Sheikh Zayed، up to EGP 6m", "طلب محفوظ|Saved brief"],
    ["leads", "نور أحمد|Nour Ahmed", "٣ نوم في الشيخ زايد، لحد ٥ مليون|3 bedrooms in Sheikh Zayed، up to EGP 5m", "طلب محفوظ|Saved brief"]
  ]],
  "primary-resale": ["search", "المشروعات والوحدات|Projects and listings", "مصادر البحث في الشيخ زايد|Where to search in Sheikh Zayed", [
    ["catalogue", "المشروعات، وادي النخيل|Projects، Palm Valley", "نظام سداد سجّله المكتب|Payment plan added by the office", "بيانات المشروع|Project record"],
    ["units", "الوحدات، شقة في الحي السابع|Listings، Apartment in District 7", "ريسيل، ١٤٥ م²، متشطبة|Resale، 145 m²، finished", "٥٫٨ مليون ج.م.|EGP 5.8m"]
  ], "sources"],
  "daily-priorities": ["home", "أولويات النهارده|Today’s priorities", "السبت ٩ مايو|Saturday 9 May", [
    ["phone", "متابعات متأخرة|Overdue follow-ups", "ابدأ بالعملاء اللي مستنيين رد|Start with clients waiting for a reply", "٣|3", "warn"],
    ["calendar", "معاينات النهارده|Today’s viewings", "أقرب معاد الساعة ١١ صباحًا|Next appointment at 11 am", "٢|2"],
    ["bell", "مطابقات جديدة|New matches", "راجع الوحدة اللي ظهرت لطلب مريم|Check the new listing for Mariam", "١|1"]
  ]],
  "waiting-leads": ["inbox", "عملاء مستنيين أول تواصل|Clients waiting for first contact", "الليدز اللي لسه محدش تواصل معاها|Leads without recorded contact", [
    ["phone", "مروان فؤاد|Marwan Fouad", "شقة في زايد، مع سارة علي|Apartment in Zayed، Sara Ali", "وصل من ساعتين|Arrived 2 hours ago", "warn"],
    ["chat", "ندى سامي|Nada Samy", "شقة في التجمع، مع عمر حسن|Apartment in New Cairo، Omar Hassan", "وصلت امبارح|Arrived yesterday", "warn"]
  ]],
  "after-viewing": ["clipboard", "تسجيل نتيجة المعاينة|Record a viewing outcome", "مريم عادل، شقة في الشيخ زايد|Mariam Adel، Apartment in Sheikh Zayed", [
    ["check", "المعاينة تمت|Viewing completed", "عجبتها المساحة وعايزة تتفاوض على السعر|Liked the layout and wants to negotiate", "٩ مايو|9 May"],
    ["phone", "المتابعة الجاية|Next follow-up", "كلّم المالك في السعر ورد على مريم|Discuss the price with the owner and update Mariam", "١١ مايو|11 May"]
  ]],
  "stale-inventory": ["units", "وحدات محتاجة تحديث|Listings to review", "راجع السعر والتوافر مع المالك|Confirm price and availability with the owner", [
    ["building", "شقة في الحي السابع|Apartment in District 7", "آخر تأكيد من ٤٥ يوم|Last confirmed 45 days ago", "راجع التوافر|Confirm availability", "warn"],
    ["building", "دوبلكس في الرحاب|Duplex in Al Rehab", "آخر تأكيد من ٣٦ يوم|Last confirmed 36 days ago", "راجع السعر|Confirm price", "warn"]
  ]],
  "team-bottlenecks": ["team", "متابعة الفريق|Team follow-up", "نظرة على مستوى المكتب|Office-wide view", [
    ["user-plus", "ليدز من غير خطوة جاية|Leads with no next step", "راجع عملاء كريم|Review Karim’s leads", "٤ من ٦|4 of 6", "warn"],
    ["phone", "مكالمات متأخرة مع عملاء نشطين|Overdue calls with active clients", "راجع المتابعات اللي معادها عدى|Review callbacks past their due date", "٧|7", "warn"],
    ["calendar", "معاينات متأخرة ومحتاجة تحديث|Overdue viewings need updates", "الميعاد عدى ولسه مفيش نتيجة أو خطوة جاية|The appointment passed without a result or next step", "٣|3", "warn"]
  ]],
  "target-pace": ["gauge", "تارجت الصفقات|Deals target", "متابعة الشهر|This month’s progress", [
    ["deal", "الصفقات المحتسبة|Counted deals", "صفقتين من تارجت ٨|2 counted toward a target of 8", "٢٥٪|25%"],
    ["calendar", "باقي على نهاية الشهر|Time left this month", "راجع الفرص اللي لسه مفتوحة|Review deals still in progress", "١٥ يوم|15 days"]
  ], "target"]
};

const { escapeHtml } = require("../html");
function glyph(name) {
  return `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${PATHS[name]}</svg>`;
}

function visual(slug, en) {
  if (!Object.hasOwn(screens, slug)) return "";
  const [icon, title, context, rows, layout = "list"] = screens[slug];
  const t = (pair) => {
    const [ar, english = ar] = pair.split("|");
    return escapeHtml(en ? english : ar);
  };
  return `<div class="gv" lang="${en ? "en" : "ar"}" dir="${en ? "ltr" : "rtl"}">
    <div class="gv-screen gv-${layout}">
      <div class="gv-top"><strong>${t("وحدات هب|Wehdat Hub")}</strong><span>${t("بيانات للتوضيح|Sample data")}</span></div>
      <div class="gv-head"><span class="gv-icon">${glyph(icon)}</span><strong>${t(title)}</strong></div>
      <div class="gv-context">${t(context)}</div>
      ${layout === "photo" ? '<img class="gv-cover" alt="" src="/app/static/landing/interior.webp" width="640" height="320">' : ""}
      <ul class="gv-list">${rows.map(([rowIcon, label, detail, value, tone], i) => `<li>
        <div class="gv-row"><span class="gv-row-icon">${glyph(rowIcon)}</span>
          <div class="gv-row-copy"><strong>${t(label)}</strong><span>${t(detail)}</span></div>
          <bdi class="gv-value${tone === "warn" ? " gv-warn" : ""}">${t(value)}</bdi>
        </div>${layout === "target" && i === 0 ? '<progress class="gv-meter" max="100" value="25" aria-hidden="true"></progress>' : ""}
        ${layout === "campaign" ? `<progress class="gv-meter" max="100" value="${i === 0 ? 20 : 10}" aria-hidden="true"></progress>` : ""}
      </li>`).join("")}</ul>
    </div>
  </div>`;
}

module.exports = { visual, VISUAL_SLUGS: Object.keys(screens) };
