// domain/searchQuestions.js — Every question and command the search takes, grouped. The help page (/app/guide) shows all of
// them; Search shortcuts show the ones marked short. tests/api/searchQuestions.test.js asks each one as each role, so
// neither place can offer something search does not answer. Placeholders: {name} a teammate, {client}, {area}, {code}.
"use strict";

// who: o = owner/manager, t = team lead, b = broker, d = data entry.
const q = (ar, en, who, getAr, getEn, extra = {}) => ({ ar, en, who, get: [getAr, getEn], ...extra });
const short = { short: true };
const ALL = "otbd";
const SALES = "otb";
const MINE = "tb"; // own money: the owner has the company questions instead

const GROUPS = [
  { id: "units", ar: "البحث عن وحدات", en: "Search units", items: [
    q("شقة ٣ غرف في {area}", "3 bedroom apartment in {area}", ALL, "وحدات مطابقة بالصور", "Matching units with photos", short),
    q("فيلا للبيع في {area}", "villa for sale in {area}", ALL, "فلل للبيع هناك", "Villas for sale there", short),
    q("شقة للإيجار في {area}", "apartment for rent in {area}", ALL, "شقق للإيجار هناك", "Apartments for rent there", short),
    q("شقق استلام فوري في {area}", "ready apartments in {area}", ALL, "ريسيل جاهز للسكن، اللي بالتقسيط الأول", "Ready resale units, installment ones first", short),
    q("الأسعار في {area}", "prices in {area}", SALES, "متوسط الأسعار وسعر المتر", "Average prices and price per metre", short),
    q("شقة في {area} تحت ٩ مليون", "apartment in {area} under 9 million", ALL, "وحدات في حدود الميزانية", "Units within the budget"),
    q("شقق الأرخص الأول", "apartments cheapest first", ALL, "الوحدات مترتبة من الأرخص", "Units sorted from the cheapest"),
    q("كام شقة متاحة", "how many apartments", SALES, "عدد الشقق المتاحة", "How many apartments are available"),
    q("كام فيلا في {area}", "how many villas in {area}", SALES, "عدد الفلل هناك", "How many villas are there"),
    q("مشاريع جديدة", "new projects", SALES, "مشاريع المطورين", "Developer projects"),
    q("مشاريع في {area}", "projects in {area}", SALES, "مشاريع المطورين في المنطقة", "Developer projects in that area"),
    q("الوحدات اللي متحدثتش", "stale units", ALL, "وحدات محتاجة تأكيد", "Units that need confirming")
  ] },
  { id: "day", ar: "يومي", en: "My day", items: [
    q("مكالمات النهارده", "calls today", SALES, "العملاء اللي ميعاد مكالمتهم النهارده", "Clients due a call today", { ...short, also: [["هكلم مين النهارده", "who should I call today"], ["متابعات النهارده", "follow-ups today"]] }),
    q("مكالمات متأخرة", "overdue calls", SALES, "مكالمات ميعادها فات", "Calls whose time has passed", { ...short, also: [["متابعات متأخرة", "overdue follow-ups"], ["عملاء متأخرين", "overdue leads"]] }),
    q("ملخص النهارده", "today's summary", SALES, "مكالماتك ومعايناتك وليدز وصفقات النهارده", "Today's calls, showings, leads and deals", short),
    q("ايه اللي محتاج تدخلي", "what needs my attention", "ot", "الحاجات المستنية قرارك", "Things waiting for your decision", short),
    q("ورايا ايه النهارده", "my day", SALES, "مكالمات ومعاينات النهارده مع بعض", "Today's calls and showings together"),
    q("عملت كام مكالمة النهارده", "how many calls did I make today", SALES, "عدد مكالماتك النهارده", "Your calls today"),
    q("كلمت كام عميل النهارده", "how many clients did I call today", SALES, "عدد العملاء اللي كلمتهم", "Clients you called today")
  ] },
  { id: "showings", ar: "المعاينات", en: "Showings", items: [
    q("معاينات النهارده", "showings today", SALES, "معاينات النهارده بالميعاد والعميل", "Today's showings with time and client", { ...short, also: [["معاينات بكرة", "showings tomorrow"], ["معايناتي", "my showings"]] }),
    q("المعاينة الجاية امتى", "next showing", SALES, "أقرب معاينة جاية", "Your next showing", short),
    q("معاينات متأخرة", "overdue showings", SALES, "معاينات فاتت من غير نتيجة", "Past showings with no result", short),
    q("مين عنده معاينات النهارده", "who has a showing today", SALES, "مين عنده معاينات", "Who has showings"),
    q("{name} عنده معاينات النهارده", "does {name} have showings today", "ot", "معاينات الشخص ده", "That person's showings")
  ] },
  { id: "leads", ar: "الليدز", en: "Leads", items: [
    q("ليدز جديدة النهارده", "new leads today", SALES, "الليدز اللي اتضافت", "Leads added", { ...short, also: [["ليدز جديدة الأسبوع ده", "new leads this week"]] }),
    q("ليدز مستنيين أكتر من ساعة", "leads waiting over 1h", SALES, "ليدز جديدة محدش كلمها من ساعة", "New leads not called for an hour", short),
    q("الليدز حسب المرحلة", "lead pipeline", SALES, "عدد الليدز في كل مرحلة", "How many leads in each stage", short),
    q("فتحوا اللينك ومحدش تابع", "viewed offer without follow-up", SALES, "عملاء فتحوا العرض ومحدش كلمهم", "Clients who opened the offer with no follow-up", { ...short, also: [["كام ليد فتح اللينك ومحدش تابع", "opened offer link with no follow-up"], ["كام واحد فتح اللينك ومحدش كلمه", "who opened the offer link with no follow-up"]] }),
    q("مين من الليدز عايز شقة في {area}", "which clients want an apartment in {area}", SALES, "العملاء اللي طلبهم يناسب المنطقة", "Clients whose request fits that area", short),
    q("{client}", "{client}", SALES, "كارت العميل", "The client's card"),
    q("ليدز مهتمين", "interested leads", SALES, "الليدز في المرحلة دي", "Leads at that stage", { also: [["ليدز اتكلمنا معاهم", "contacted leads"], ["ليدز في مرحلة المعاينة", "leads in viewing stage"], ["ليدز في التفاوض", "leads in negotiation"], ["ليدز في الحجز", "reserved leads"], ["ليدز مقفولين", "won leads"], ["ليدز ضايعين", "lost leads"]] }),
    q("ليدز قربوا على وقت الرد", "leads about to breach response time", SALES, "ليدز قرب يعدي وقت الرد عليها", "Leads close to the reply limit"),
    q("ليدز من غير بروكر", "unassigned leads", SALES, "ليدز محدش ماسكها", "Leads nobody holds"),
    q("عملاء لسه محدش كلمهم", "uncontacted leads", SALES, "ليدز متكلمتش", "Leads never called"),
    q("مين عايز الوحدة {code}", "which clients want unit {code}", SALES, "العملاء المناسبين للوحدة", "Clients who fit that unit")
  ] },
  { id: "team", ar: "الفريق", en: "My team", items: [
    q("{name} عمل إيه النهارده", "what did {name} do today", "ot", "مكالماته ومعايناته وصفقاته", "Their calls, showings and deals", { ...short, also: [["{name} عمل إيه الأسبوع ده", "what did {name} do this week"]] }),
    q("شغل الفريق", "team performance", "t", "أرقام الفريق", "The team's numbers", short),
    q("قارن الفرق", "compare teams", "o", "الفرق جنب بعض", "Teams side by side", short),
    q("ترتيب البروكرز", "broker ranking", "ot", "البروكرز مترتبين بالصفقات", "Brokers ranked by deals", { ...short, also: [["مين قفل أكتر", "who closed the most deals"]] }),
    q("مين متأخر في التحديث", "who is not updating", "ot", "مين بقاله فترة من غير تحديث", "Who has not updated lately", short),
    q("مين أبطأ واحد بيرد", "slowest response time", "ot", "وقت الرد لكل واحد", "Reply time per person", { ...short, also: [["وقت الرد الأسبوع ده", "response time this week"], ["مين رد النهارده", "who replied today"]] }),
    q("أداء {name} الشهر ده", "how is {name} doing this month", "ot", "أرقام الشخص ده", "That person's numbers"),
    q("{name} عمل كام مكالمة النهارده", "how many calls did {name} do today", "ot", "عدد مكالماته", "Their calls"),
    q("ليدز {name}", "leads of {name}", "ot", "الليدز اللي معاه", "The leads they hold"),
    q("ليدز من غير خطوة جاية", "leads with no next step", "ot", "ليدز من غير متابعة", "Leads with nothing scheduled"),
    q("{name} عنده كام ليد", "how many leads does {name} have", "o", "عدد الليدز معاه", "How many leads they hold"),
    q("{name} ضاف كام ليد الأسبوع ده", "how many leads did {name} add this week", "o", "عدد اللي ضافهم", "How many they added"),
    q("{name} خلص كام متابعة النهارده", "how many follow-ups did {name} do today", "o", "عدد المتابعات اللي خلصها", "Follow-ups they finished"),
    q("كام بروكر عندنا", "how many brokers", "o", "عدد البروكرز", "Number of brokers", { also: [["كام تيم عندنا", "how many teams"]] }),
    q("قارن أداء {name} الشهر ده بالشهر اللي فات", "compare {name} performance this month with last month", "o", "مقارنة صفقات الشهرين", "Closed deals, month against month"),
    q("أداء {name} آخر ٣ شهور", "{name} performance last 3 months", "o", "صفقاته شهر بشهر", "Their deals month by month")
  ] },
  { id: "deals", ar: "صفقاتي وفلوسي", en: "Deals and my money", items: [
    q("صفقات الشهر ده", "deals this month", SALES, "عدد الصفقات وقيمتها", "Number and value of deals", { ...short, also: [["صفقات الشهر اللي فات", "deals last month"]] }),
    q("عمولتي الشهر ده", "my commission this month", MINE, "نصيبك من العمولات", "Your commission share", short),
    q("عمولتي هتنزل امتى", "when is my next payout", MINE, "المبالغ الجاية ومواعيدها", "Coming payouts and their dates", short),
    q("فاضلي كام على التارجت", "how far am I from my target", MINE, "وصلت لكام من التارجت", "Progress against your target", short),
    q("صفقات في {area}", "deals in {area}", SALES, "صفقات المنطقة دي", "Deals in that area"),
    q("صفقات ريسيل الشهر ده", "resale deals this month", SALES, "صفقات الريسيل بس", "Resale deals only"),
    q("{name} قفل كام صفقة الشهر ده", "how many deals did {name} close this month", "o", "صفقات الشخص ده", "That person's deals", { also: [["صفقات {name} الشهر ده", "deals closed by {name} this month"]] }),
    q("كسبنا كام الشهر ده", "profit this month", SALES, "العمولة المكتسبة (للبروكر نصيبه بس)", "Commission earned (a broker sees their share)"),
    q("اتدفع لي كام الشهر ده", "how much was I paid this month", MINE, "اللي اتدفع لك", "What was paid to you")
  ] },
  { id: "money", ar: "فلوس الشركة", en: "Company money", items: [
    q("الشركه اخدت كام", "how much did the company get", "o", "المتحصل، والمدفوع، والباقي للشركة", "Collected, paid out, and what is left", short),
    q("البروكرز اخدو كام", "how much did the brokers get", "o", "اتدفع لكل بروكر كام", "What each broker was paid", { ...short, also: [["الفريق اخد كام", "how much did the team get"], ["الموظفين اخدو كام", "how much did the staff get"]] }),
    q("فلوس مع البروكرز", "cash with brokers", SALES, "فلوس عملاء لسه متسلمتش للشركة", "Client money not handed over yet", { ...short, also: [["كام فلوس مع الوسطاء", "how much cash is with the brokers"]] }),
    q("عمولات المطورين", "developer commissions", "o", "المستحق على المطورين والمتأخر", "What developers owe and what is late", short),
    q("حصلنا كام الشهر ده", "how much did we collect this month", "o", "تحصيل الشهر ومدفوعاته", "This month's collections and payouts"),
    q("فاضلنا كام على التارجت", "how far are we from our target", "o", "تارجت الشركة", "The company target")
  ] },
  { id: "reports", ar: "التقارير", en: "Reports", items: [
    q("ملخص الشهر", "month summary", "o", "أرقام الشركة الشهر ده", "The company's month", { ...short, also: [["إحصائياتي الشهر ده", "my stats this month"]] }),
    q("أحسن مصدر للليدز", "best lead source", "o", "الليدز والصفقات من كل مصدر", "Leads and deals per source", { ...short, also: [["العملاء جايين منين", "where are leads coming from"], ["ليدز فيسبوك الشهر ده", "facebook leads this month"]] }),
    q("ليه بنخسر الصفقات", "why are we losing deals", "o", "أسباب الخسارة ونسبة القفل", "Lost reasons and win rate", { ...short, also: [["نسبة القفل", "win rate"]] }),
    q("ايجارات هتخلص", "leases ending soon", SALES, "عقود هتخلص (90 يوم)، والبروكر يشوف عقوده", "Leases ending (90 days); a broker sees their own", { ...short, also: [["ايجارات هتخلص خلال 30 يوم", "leases ending in 30 days"], ["العقود اللي قربت تخلص", "which leases expire soon"]] }),
    q("عقود الإيجار المنتهية", "expired leases", SALES, "عقود خلصت ومحتاجة مراجعة", "Leases that ended and need review"),
    q("احنا عاملين ايه النهارده", "how are we doing today", SALES, "ملخص اليوم", "Today in short"),
    q("قارن أداء الشركة الشهر ده بالشهر اللي فات", "compare agency this month vs last month", "o", "صفقات الشهرين جنب بعض", "Closed deals, month against month")
  ] },
  { id: "do", ar: "اعمل حاجة", en: "Do something", command: true, items: [
    q("كلمت {client} ومردش", "called {client}, no answer", SALES, "يسجل المكالمة بعد ما تأكد", "Logs the call after you confirm", { ...short, also: [["كلمت {client} ورد", "called {client}, answered"]] }),
    q("فكرني أكلم {client} بكرة الساعة 4", "remind me to call {client} tomorrow at 4", SALES, "يحط ميعاد مكالمة", "Books a call time", short),
    q("احجز معاينة لـ {client} الخميس الساعة 4", "book a showing for {client} thursday at 4", SALES, "يحجز المعاينة", "Books the showing", { ...short, also: [["أجل معاينة {client} الخميس الساعة 5", "reschedule the showing for {client} thursday at 5"], ["الغي معاينة {client}", "cancel the showing for {client}"], ["معاينة بتاعت {client} تمت", "mark the showing for {client} done"]] }),
    q("خلصت متابعة {client}", "mark follow-up for {client} done", SALES, "يقفل المتابعة", "Closes the follow-up", short),
    q("حول {client} لـ {name}", "assign {client} to {name}", "ot", "ينقل العميل لشخص تاني", "Moves the client to another person", { ...short, also: [["فكر {name} تتابع {client}", "nudge {name} about {client}"]] }),
    q("انقل {client} إلى معاينة", "move {client} to showing", SALES, "يغير المرحلة", "Changes the stage", { also: [["خلي العميل {client} مهتم", "set {client} as negotiation"]] }),
    q("ضيف ملاحظة لـ {client}: كلمها الأحد", "add note to {client}: call her Sunday", SALES, "يضيف الملاحظة", "Adds the note")
  ] }
];

module.exports = { GROUPS };
