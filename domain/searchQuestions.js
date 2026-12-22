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
  { id: "units", ar: "وحدات ريسيل", en: "Resale units", mode: "resale", items: [
    q("شقة ٣ غرف في {area}", "3 bedroom apartment in {area}", ALL, "وحدات مطابقة بالصور", "Matching units with photos", { ...short, also: [["شقة 3 اوض في {area}", "3 bed apartment in {area}"], ["عايز شقة ٣ غرف في {area}", "3br apartment in {area}"], ["شقق تلات غرف في {area}", "apartments with 3 bedrooms in {area}"]] }),
    q("فيلا للبيع في {area}", "villa for sale in {area}", ALL, "فلل للبيع هناك", "Villas for sale there", { ...short, also: [["", "villas for sale in {area}"]] }),
    q("شقة للإيجار في {area}", "apartment for rent in {area}", ALL, "شقق للإيجار هناك", "Apartments for rent there", { ...short, also: [["شقق ايجار في {area}", "apartments for rent in {area}"], ["عايز شقة ايجار في {area}", "rent an apartment in {area}"], ["شقة إيجار {area}", "flat for rent in {area}"]] }),
    q("شقق استلام فوري في {area}", "ready apartments in {area}", ALL, "ريسيل جاهز للسكن، اللي بالتقسيط الأول", "Ready resale units, installment ones first", { ...short, also: [["شقق جاهزة على السكن في {area}", "ready to move apartments in {area}"], ["شقق استلام فورى {area}", "ready flats in {area}"], ["شقة جاهزة في {area}", ""]] }),
    q("الأسعار في {area}", "prices in {area}", SALES, "متوسط الأسعار وسعر المتر", "Average prices and price per metre", { ...short, also: [["اسعار {area}", "average prices in {area}"]] }),
    q("شقة في {area} تحت ٩ مليون", "apartment in {area} under 9 million", ALL, "وحدات في حدود الميزانية", "Units within the budget", { also: [["شقة في {area} لحد ٩ مليون", "apartment in {area} below 9 million"], ["شقة في {area} أقل من ٩ مليون", "apartment in {area} up to 9 million"], ["شقة في {area} ميزانية ٩ مليون", "apartment in {area} max 9m"]] }),
    q("شقق الأرخص الأول", "apartments cheapest first", ALL, "الوحدات مترتبة من الأرخص", "Units sorted from the cheapest", { also: [["ارخص شقق", "apartments lowest price first"], ["أرخص شقة عندنا", "sort apartments by price"]] }),
    q("كام شقة متاحة", "how many apartments", SALES, "عدد الشقق المتاحة", "How many apartments are available", { also: [["كام شقة عندنا متاحة", "how many apartments do we have"]] }),
    q("كام فيلا في {area}", "how many villas in {area}", SALES, "عدد الفلل هناك", "How many villas are there", { also: [["كام فيلا متاحة في {area}", "how many villas do we have in {area}"]] }),
    q("الوحدات اللي متحدثتش", "stale units", ALL, "وحدات محتاجة تأكيد", "Units that need confirming", { also: [["وحدات قديمة", "units not updated"], ["الوحدات اللي محتاجة تحديث", "outdated units"]] })
  ] },
  { id: "primary", ar: "برايمري", en: "Primary", mode: "primary", items: [
    q("مشاريع برايمري", "primary projects", SALES, "مشاريع المطورين", "Developer projects", { ...short, also: [["المشاريع البرايمري", "off plan projects"], ["مشاريع من المطور", "latest primary projects"], ["ايه الجديد برايمري", "show new primary projects"]] }),
    q("مشاريع برايمري في {area}", "primary projects in {area}", SALES, "مشاريع المطورين في المنطقة", "Developer projects in that area", { ...short, also: [["مشاريع من المطور في {area}", "off plan projects in {area}"], ["المشاريع البرايمري اللي في {area}", "new primary projects in {area}"]] })
  ] },
  { id: "day", ar: "يومي", en: "My day", items: [
    q("مكالمات النهارده", "calls today", SALES, "العملاء اللي ميعاد مكالمتهم النهارده", "Clients due a call today", { ...short, also: [["هكلم مين النهارده", "who should I call today"], ["متابعات النهارده", "follow-ups today"], ["", "calls for today"]] }),
    q("مكالمات متأخرة", "overdue calls", SALES, "مكالمات ميعادها فات", "Calls whose time has passed", { ...short, also: [["متابعات متأخرة", "overdue follow-ups"], ["عملاء متأخرين", "overdue leads"], ["المكالمات المتأخرة", "late calls"], ["مكالمات فاتت", "missed calls"]] }),
    q("ملخص النهارده", "today's summary", SALES, "مكالماتك ومعايناتك وليدز وصفقات النهارده", "Today's calls, showings, leads and deals", { ...short, also: [["ملخص اليوم", "today summary"], ["تقرير النهارده", "summary of today"]] }),
    q("ايه اللي محتاج تدخلي", "what needs my attention", "ot", "الحاجات المستنية قرارك", "Things waiting for your decision", short),
    q("ورايا ايه النهارده", "my day", SALES, "مكالمات ومعاينات النهارده مع بعض", "Today's calls and showings together", { also: [["عندي ايه النهارده", "what do I have today"], ["شغلي النهارده", "my tasks today"], ["مطلوب مني ايه النهارده", "today's tasks"]] }),
    q("عملت كام مكالمة النهارده", "how many calls did I make today", SALES, "عدد مكالماتك النهارده", "Your calls today", { also: [["كام مكالمة عملت النهارده", "how many calls have I made today"], ["انا عملت كام مكالمة النهارده", ""]] }),
    q("كلمت كام عميل النهارده", "how many clients did I call today", SALES, "عدد العملاء اللي كلمتهم", "Clients you called today", { also: [["كلمت كام ليد النهارده", "how many clients have I called today"], ["كام عميل كلمت النهارده", "clients I called today"], ["اتكلمت كام عميل النهارده", ""]] })
  ] },
  { id: "showings", ar: "المعاينات", en: "Showings", items: [
    q("معاينات النهارده", "showings today", SALES, "معاينات النهارده بالميعاد والعميل", "Today's showings with time and client", { ...short, also: [["معاينات بكرة", "showings tomorrow"], ["معايناتي", "my showings"], ["مواعيد المعاينة النهارده", "today's showings"], ["عندنا معاينات ايه النهارده", "viewings today"], ["معايناتنا النهارده", "today's viewings"]] }),
    q("المعاينة الجاية امتى", "next showing", SALES, "أقرب معاينة جاية", "Your next showing", { ...short, also: [["امتى المعاينة الجاية", "when is the next showing"], ["", "next viewing"]] }),
    q("معاينات متأخرة", "overdue showings", SALES, "معاينات فاتت من غير نتيجة", "Past showings with no result", { ...short, also: [["المعاينات المتأخرة", "missed showings"], ["معاينات فاتت", "overdue viewings"], ["معاينات من غير نتيجة", ""]] }),
    q("مين عنده معاينات النهارده", "who has a showing today", SALES, "مين عنده معاينات", "Who has showings", { also: [["مين عنده معاينة النهارده", "who has viewings today"], ["مين طالع معاينات النهارده", "who has showings today"], ["", "who is doing showings today"]] }),
    q("{name} عنده معاينات النهارده", "does {name} have showings today", "ot", "معاينات الشخص ده", "That person's showings", { also: [["معاينات {name} النهارده", "{name} showings today"], ["{name} عنده معاينة النهارده", "does {name} have a viewing today"]] })
  ] },
  { id: "leads", ar: "الليدز", en: "Leads", items: [
    q("ليدز جديدة النهارده", "new leads today", SALES, "الليدز اللي اتضافت", "Leads added", { ...short, also: [["ليدز جديدة الأسبوع ده", "new leads this week"], ["جالنا كام ليد النهارده", "how many new leads today"], ["العملاء الجداد النهارده", "new clients today"], ["مين جالنا النهارده", "how many new clients today"], ["ليدز النهارده", ""]] }),
    q("ليدز مستنيين أكتر من ساعة", "leads waiting over 1h", SALES, "ليدز جديدة محدش كلمها من ساعة", "New leads not called for an hour", { ...short, also: [["مين مستني رد", "waiting for a reply"], ["ليدز محدش رد عليهم من ساعة", "not called for over an hour"], ["عملاء مستنيين رد", "leads waiting more than an hour"], ["ليدز مستنية أكتر من ساعة", "leads waiting for a reply"], ["", "delayed first reply"]] }),
    q("الليدز حسب المرحلة", "lead pipeline", SALES, "عدد الليدز في كل مرحلة", "How many leads in each stage", { ...short, also: [["العملاء واقفين فين", "leads by stage"], ["كل مرحلة فيها كام ليد", "pipeline"]] }),
    q("فتحوا اللينك ومحدش تابع", "viewed offer without follow-up", SALES, "عملاء فتحوا العرض ومحدش كلمهم", "Clients who opened the offer with no follow-up", { ...short, also: [["كام ليد فتح اللينك ومحدش تابع", "opened offer link with no follow-up"], ["كام واحد فتح اللينك ومحدش كلمه", "who opened the offer link with no follow-up"], ["مين فتح العرض ومحدش كلمه", "viewed the offer without follow-up"], ["مين فتح اللينك ومحدش تابعه", "opened the offer without follow-up"], ["فتحوا العرض ومحدش كلمهم", "viewed offers without follow-up"], ["عملاء شافوا العرض ومحدش تابع", "links opened with no follow-up"]] }),
    q("مين من الليدز عايز شقة في {area}", "which clients want an apartment in {area}", SALES, "العملاء اللي طلبهم يناسب المنطقة", "Clients whose request fits that area", { ...short, also: [["مين بيدور على شقة في {area}", "who is looking for an apartment in {area}"], ["مين طالب شقة في {area}", "who wants an apartment in {area}"], ["مين من العملاء عايز شقة في {area}", ""]] }),
    q("{client}", "{client}", SALES, "كارت العميل", "The client's card", { also: [["العميل {client}", "open client {client}"], ["ليد {client}", "open lead {client}"], ["هات {client}", "show client {client}"], ["وريني العميل {client}", "show me client {client}"], ["افتح ملف العميل {client}", "open lead card for {client}"], ["فين العميل {client}", ""]] }),
    q("ليدز مهتمين", "interested leads", SALES, "الليدز في المرحلة دي", "Leads at that stage", { also: [["ليدز اتكلمنا معاهم", "contacted leads"], ["ليدز في مرحلة المعاينة", "leads in viewing stage"], ["ليدز في التفاوض", "leads in negotiation"], ["ليدز في الحجز", "reserved leads"], ["ليدز مقفولين", "won leads"], ["ليدز ضايعين", "lost leads"], ["مين مهتم", "hot leads"], ["مين في التفاوض", "negotiating leads"], ["المهتمين", "interested clients"], ["الليدز المهتمة", "show interested leads"]] }),
    q("ليدز قربوا على وقت الرد", "leads about to breach response time", SALES, "ليدز قرب يعدي وقت الرد عليها", "Leads close to the reply limit", { also: [["مين قرب يتأخر", "close to sla"], ["ليدز قربوا يعدوا وقت الرد", "about to breach leads"], ["", "leads approaching sla"]] }),
    q("ليدز من غير بروكر", "unassigned leads", SALES, "ليدز محدش ماسكها", "Leads nobody holds", { also: [["ليدز محدش ماسكها", "leads without a broker"], ["ليدز مش متوزعة", "not assigned leads"], ["عملاء من غير بروكر", "leads with no broker"], ["", "unallocated leads"]] }),
    q("عملاء لسه محدش كلمهم", "uncontacted leads", SALES, "ليدز متكلمتش", "Leads never called", { also: [["مين لسه محدش كلمه", "not contacted leads"], ["عملاء محدش اتصل بيهم", "never contacted"], ["ليدز محدش كلمها", "leads not called yet"], ["ليدز لسه محدش تواصل معاها", "leads nobody called"], ["", "clients with no contact yet"]] }),
    q("مين عايز الوحدة {code}", "which clients want unit {code}", SALES, "العملاء المناسبين للوحدة", "Clients who fit that unit", { also: [["الوحدة {code} تناسب مين", "who wants unit {code}"], ["مين ينفع له الوحدة {code}", "matching clients for unit {code}"], ["مين مهتم بالوحدة {code}", "clients for unit {code}"], ["عملاء يناسبهم {code}", "who needs unit {code}"], ["", "which leads fit unit {code}"]] })
  ] },
  { id: "team", ar: "الفريق", en: "My team", items: [
    q("{name} عمل إيه النهارده", "what did {name} do today", "ot", "مكالماته ومعايناته وصفقاته", "Their calls, showings and deals", { ...short, also: [["{name} عمل إيه الأسبوع ده", "what did {name} do this week"], ["شغل {name} النهارده", "what has {name} done today"]] }),
    q("شغل الفريق", "team performance", "t", "أرقام الفريق", "The team's numbers", { ...short, also: [["أداء الفريق", ""]] }),
    q("قارن الفرق", "compare teams", "o", "الفرق جنب بعض", "Teams side by side", { ...short, also: [["مقارنة الفرق", "compare the teams"]] }),
    q("ترتيب البروكرز", "broker ranking", "ot", "البروكرز مترتبين بالصفقات", "Brokers ranked by deals", { ...short, also: [["مين قفل أكتر", "who closed the most deals"], ["مين أحسن بروكر", "best brokers"], ["ترتيب الفريق", "top brokers"], ["", "rank brokers"]] }),
    q("مين متأخر في التحديث", "who is not updating", "ot", "مين بقاله فترة من غير تحديث", "Who has not updated lately", { ...short, also: [["مين مبيحدثش", "who is late updating"]] }),
    q("مين أبطأ واحد بيرد", "slowest response time", "ot", "وقت الرد لكل واحد", "Reply time per person", { ...short, also: [["وقت الرد الأسبوع ده", "response time this week"], ["مين رد النهارده", "who replied today"], ["", "slowest broker"], ["", "who replies slowest"], ["", "slowest to respond"]] }),
    q("أداء {name} الشهر ده", "how is {name} doing this month", "ot", "أرقام الشخص ده", "That person's numbers", { also: [["شغل {name} الشهر ده", "{name} performance this month"], ["أرقام {name} الشهر ده", "{name} stats this month"], ["", "how did {name} do this month"]] }),
    q("{name} عمل كام مكالمة النهارده", "how many calls did {name} do today", "ot", "عدد مكالماته", "Their calls"),
    q("ليدز {name}", "leads of {name}", "ot", "الليدز اللي معاه", "The leads they hold", { also: [["عملاء {name}", ""]] }),
    q("ليدز من غير خطوة جاية", "leads with no next step", "ot", "ليدز من غير متابعة", "Leads with nothing scheduled"),
    q("{name} عنده كام ليد", "how many leads does {name} have", "o", "عدد الليدز معاه", "How many leads they hold", { also: [["كام ليد مع {name}", ""]] }),
    q("{name} ضاف كام ليد الأسبوع ده", "how many leads did {name} add this week", "o", "عدد اللي ضافهم", "How many they added", { also: [["{name} دخل كام ليد الأسبوع ده", ""], ["{name} سجل كام ليد الأسبوع ده", ""]] }),
    q("{name} خلص كام متابعة النهارده", "how many follow-ups did {name} do today", "o", "عدد المتابعات اللي خلصها", "Follow-ups they finished", { also: [["", "how many follow ups did {name} finish today"]] }),
    q("كام بروكر عندنا", "how many brokers", "o", "عدد البروكرز", "Number of brokers", { also: [["كام تيم عندنا", "how many teams"], ["عندنا كام بروكر", "how many brokers do we have"], ["عدد البروكرز", "broker count"]] }),
    q("قارن أداء {name} الشهر ده بالشهر اللي فات", "compare {name} performance this month with last month", "o", "مقارنة صفقات الشهرين", "Closed deals, month against month", { also: [["قارن {name} الشهر ده بالشهر اللي فات", "compare {name} this month vs last month"], ["{name} الشهر ده مقارنة بالشهر اللي فات", "{name} this month compared to last month"]] }),
    q("أداء {name} آخر ٣ شهور", "{name} performance last 3 months", "o", "صفقاته شهر بشهر", "Their deals month by month", { also: [["شغل {name} آخر تلات شهور", "{name} last three months performance"]] })
  ] },
  { id: "deals", ar: "صفقاتي وفلوسي", en: "Deals and my money", items: [
    q("صفقات الشهر ده", "deals this month", SALES, "عدد الصفقات وقيمتها", "Number and value of deals", { ...short, also: [["صفقات الشهر اللي فات", "deals last month"], ["قفلنا كام صفقة الشهر ده", "how many deals this month"], ["كام صفقة الشهر ده", "this month's deals"], ["الصفقات الشهر ده", "closed deals this month"]] }),
    q("عمولتي الشهر ده", "my commission this month", MINE, "نصيبك من العمولات", "Your commission share", { ...short, also: [["عمولتي كام الشهر ده", "my commissions this month"]] }),
    q("عمولتي هتنزل امتى", "when is my next payout", MINE, "المبالغ الجاية ومواعيدها", "Coming payouts and their dates", short),
    q("فاضلي كام على التارجت", "how far am I from my target", MINE, "وصلت لكام من التارجت", "Progress against your target", short),
    q("صفقات في {area}", "deals in {area}", SALES, "صفقات المنطقة دي", "Deals in that area", { also: [["الصفقات في {area}", "closed deals in {area}"], ["", "how many deals in {area}"]] }),
    q("صفقات ريسيل الشهر ده", "resale deals this month", SALES, "صفقات الريسيل بس", "Resale deals only", { also: [["صفقات الريسيل الشهر ده", "this month's resale deals"]] }),
    q("{name} قفل كام صفقة الشهر ده", "how many deals did {name} close this month", "o", "صفقات الشخص ده", "That person's deals", { also: [["صفقات {name} الشهر ده", "deals closed by {name} this month"]] }),
    q("كسبنا كام الشهر ده", "profit this month", SALES, "العمولة المكتسبة (للبروكر نصيبه بس)", "Commission earned (a broker sees their share)", { also: [["أرباح الشهر ده", "how much did we make this month"], ["دخلنا كام الشهر ده", "earnings this month"]] }),
    q("اتدفع لي كام الشهر ده", "how much was I paid this month", MINE, "اللي اتدفع لك", "What was paid to you")
  ] },
  { id: "money", ar: "فلوس الشركة", en: "Company money", items: [
    q("الشركه اخدت كام", "how much did the company get", "o", "المتحصل، والمدفوع، والباقي للشركة", "Collected, paid out, and what is left", { ...short, also: [["الشركة دخلها كام", "how much did the agency get"]] }),
    q("البروكرز اخدو كام", "how much did the brokers get", "o", "اتدفع لكل بروكر كام", "What each broker was paid", { ...short, also: [["الفريق اخد كام", "how much did the team get"], ["الموظفين اخدو كام", "how much did the staff get"], ["البروكرز قبضوا كام", "how much were brokers paid"]] }),
    q("فلوس مع البروكرز", "cash with brokers", SALES, "فلوس عملاء لسه متسلمتش للشركة", "Client money not handed over yet", { ...short, also: [["كام فلوس مع الوسطاء", "how much cash is with the brokers"], ["فلوس لسه مع البروكرز", ""]] }),
    q("عمولات المطورين", "developer commissions", "o", "المستحق على المطورين والمتأخر", "What developers owe and what is late", { ...short, also: [["مستحقات المطورين", "developer commission due"]] }),
    q("حصلنا كام الشهر ده", "how much did we collect this month", "o", "تحصيل الشهر ومدفوعاته", "This month's collections and payouts"),
    q("فاضلنا كام على التارجت", "how far are we from our target", "o", "تارجت الشركة", "The company target")
  ] },
  { id: "reports", ar: "التقارير", en: "Reports", items: [
    q("ملخص الشهر", "month summary", "o", "أرقام الشركة الشهر ده", "The company's month", { ...short, also: [["إحصائياتي الشهر ده", "my stats this month"], ["ملخص الشهر ده", ""]] }),
    q("أحسن مصدر للليدز", "best lead source", "o", "الليدز والصفقات من كل مصدر", "Leads and deals per source", { ...short, also: [["العملاء جايين منين", "where are leads coming from"], ["ليدز فيسبوك الشهر ده", "facebook leads this month"], ["أحسن مصدر", "top lead source"], ["أنهي مصدر بيجيب أكتر", "which source is best"], ["مصادر الليدز", "lead sources"]] }),
    q("ليه بنخسر الصفقات", "why are we losing deals", "o", "أسباب الخسارة ونسبة القفل", "Lost reasons and win rate", { ...short, also: [["نسبة القفل", "win rate"], ["أسباب خسارة الصفقات", "why do we lose deals"]] }),
    q("ايجارات هتخلص", "leases ending soon", SALES, "عقود هتخلص (90 يوم)، والبروكر يشوف عقوده", "Leases ending (90 days); a broker sees their own", { ...short, also: [["ايجارات هتخلص خلال 30 يوم", "leases ending in 30 days"], ["العقود اللي قربت تخلص", "which leases expire soon"], ["عقود هتخلص", "leases expiring"], ["الإيجارات اللي قربت تخلص", "expiring leases"]] }),
    q("عقود الإيجار المنتهية", "expired leases", SALES, "عقود خلصت ومحتاجة مراجعة", "Leases that ended and need review"),
    q("احنا عاملين ايه النهارده", "how are we doing today", SALES, "ملخص اليوم", "Today in short", { also: [["الشركة عاملة ايه النهارده", "how did we do today"]] }),
    q("قارن أداء الشركة الشهر ده بالشهر اللي فات", "compare agency this month vs last month", "o", "صفقات الشهرين جنب بعض", "Closed deals, month against month", { also: [["قارن الشهر ده بالشهر اللي فات", "compare this month with last month"], ["مقارنة الشهر ده بالشهر اللي فات", "agency this month vs last month"]] })
  ] },
  { id: "do", ar: "اعمل حاجة", en: "Do something", command: true, items: [
    q("كلمت {client} ومردش", "called {client}, no answer", SALES, "يسجل المكالمة بعد ما تأكد", "Logs the call after you confirm", { ...short, also: [["كلمت {client} ورد", "called {client}, answered"], ["اتصلت بـ {client} ومردش", "called {client} but no answer"]] }),
    q("فكرني أكلم {client} بكرة الساعة 4", "remind me to call {client} tomorrow at 4", SALES, "يحط ميعاد مكالمة", "Books a call time", { ...short, also: [["", "remind me to call {client} tomorrow at 4pm"]] }),
    q("احجز معاينة لـ {client} الخميس الساعة 4", "book a showing for {client} thursday at 4", SALES, "يحجز المعاينة", "Books the showing", { ...short, also: [["أجل معاينة {client} الخميس الساعة 5", "reschedule the showing for {client} thursday at 5"], ["الغي معاينة {client}", "cancel the showing for {client}"], ["معاينة بتاعت {client} تمت", "mark the showing for {client} done"], ["حدد معاينة لـ {client} الخميس الساعة 4", "schedule a showing for {client} thursday at 4"], ["", "book a viewing for {client} thursday at 4"], ["", "schedule viewing for {client} thursday at 4"]] }),
    q("خلصت متابعة {client}", "mark follow-up for {client} done", SALES, "يقفل المتابعة", "Closes the follow-up", short),
    q("حول {client} لـ {name}", "assign {client} to {name}", "ot", "ينقل العميل لشخص تاني", "Moves the client to another person", { ...short, also: [["فكر {name} تتابع {client}", "nudge {name} about {client}"], ["عين {client} لـ {name}", "reassign {client} to {name}"]] }),
    q("انقل {client} إلى معاينة", "move {client} to showing", SALES, "يغير المرحلة", "Changes the stage", { also: [["خلي العميل {client} مهتم", "set {client} as negotiation"], ["خلي {client} معاينة", "set {client} to viewing"], ["غير مرحلة {client} لمعاينة", "change {client} stage to showing"], ["انقل {client} لمرحلة المعاينة", ""]] }),
    q("ضيف ملاحظة لـ {client}: كلمها الأحد", "add note to {client}: call her Sunday", SALES, "يضيف الملاحظة", "Adds the note", { also: [["اكتب ملاحظة لـ {client}: كلمها الأحد", "add a note to {client}: call her Sunday"], ["سجل ملاحظة لـ {client}: كلمها الأحد", ""], ["ملاحظة لـ {client}: كلمها الأحد", ""]] })
  ] }
];

// Sample values in a command or a budget: whatever the person says there is carried over to the question.
const SAMPLES = [["بكرة الساعة 4", "{when}"], ["الخميس الساعة 4", "{when}"], ["tomorrow at 4pm", "{when}"], ["tomorrow at 4", "{when}"], ["thursday at 4", "{when}"],
  ["كلمها الأحد", "{note}"], ["call her Sunday", "{note}"], ["٩ مليون", "{price}"], ["9 million", "{price}"], ["9m", "{price}"]];
const SLOT = {
  name: ".+?", client: ".+?", area: ".+?", code: "[A-Za-z]{1,6}-?\\d+", note: ".+",
  when: "(?=.*(?:\\d|[٠-٩]|بكر|النهارد|السبت|الأحد|الحد|الاثنين|التلات|الأربع|الخميس|الجمع|today|tomorrow|day)).+",
  price: "[\\d٠-٩][\\d٠-٩.,]*\\s*(?:مليون|ألف|الف|million|k|m)?"
};
const slotted = (text) => SAMPLES.reduce((s, [sample, slot]) => s.replace(sample, slot), text);
const loose = (literal) => literal.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&").replace(/[اأإآ]/g, "[اأإآ]").replace(/[هة]/g, "[هة]")
  .replace(/[يى]/g, "[يى]").replace(/ـ/g, "ـ?").replace(/[3٣]/g, "[3٣]").replace(/ +/g, "\\s+");
const pattern = (template) => new RegExp("^" + slotted(template).split(/\{(\w+)\}/).map((part, i) => (i % 2 ? `(?<${part}>${SLOT[part]})` : loose(part))).join("") + "$", "i");

const ALIASES = require("./searchAliases");
// The guide's own wordings are never read as something else. Ones naming a person are left out: their slot would claim any sentence; a name is checked against real people anyway.
const OWN = GROUPS.flatMap((group) => group.items).flatMap((item) => [[item.ar, item.en], ...(item.also || [])].flat())
  .filter((text) => text && !/\{(name|client)\}/.test(text)).map(pattern);
// Words a person's name never has: "how many deals" must not become Mona's deals.
const NOT_A_NAME = new Set("how many much show what who which all any my the our new hot overdue late open closed lost total كام كم مين ايه كل".split(" "));
const REWRITES = [];
for (const item of GROUPS.flatMap((group) => group.items)) {
  const [ar = [], en = []] = ALIASES[item.ar] || [];
  const extra = Array.from({ length: Math.max(ar.length, en.length) }, (_, i) => [ar[i] || "", en[i] || ""]);
  if (extra.length) item.also = [...(item.also || []), ...extra];
  for (const [list, to] of [[ar, item.ar], [en, item.en]]) for (const from of list) REWRITES.push([pattern(from), slotted(to)]);
}

/** Guide questions this sentence may be another wording of, with what it named in each slot. */
function readings(text) {
  const said = String(text || "").trim().replace(/[\s؟?!.]+$/, "");
  if (OWN.some((re) => re.test(said))) return [];
  return REWRITES.flatMap(([re, to]) => {
    const m = re.exec(said);
    const named = [m?.groups?.name, m?.groups?.client].join(" ").toLowerCase().split(/\s+/);
    return m && !named.some((word) => NOT_A_NAME.has(word)) ? [{ slots: { ...m.groups }, question: to.replace(/\{(\w+)\}/g, (all, slot) => m.groups?.[slot] ?? all) }] : [];
  });
}

module.exports = { GROUPS, readings };
