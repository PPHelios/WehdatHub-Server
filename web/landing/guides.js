"use strict";

// The public feature pages. Each step shows a real app screen with made-up data
// (scripts/feature-screens/capture.test.js writes them to web/static/landing/screens).
// shot: [app path (or { ar, en }), element to open or scroll to]. Texts are [Arabic, English].
const step = (label, title, text, path, target) => ({ label, title, text, shot: [path, target] });
const page = (slug, as, name, heading, description, benefit, next, steps) => ({ slug, as, name, heading, description, benefit, next, steps });
const ask = (ar, en) => ({ ar: "ask:" + ar, en: "ask:" + en });

module.exports = [
  page("voice-search", "broker", ["بحث بالصوت", "Voice search"],
    ["العميل على التليفون؟ دوّر بصوتك", "Buyer on the phone? Search by voice"],
    ["قول المنطقة وعدد الأوض والميزانية في جملة واحدة، وشوف الوحدات المناسبة عندك.", "Say the area, bedrooms and budget in one sentence and see the listings that fit."],
    [["ردّك يبقى جاهز وإنت لسه بتتكلم", "Answer while you are still on the call"], ["من غير ما تقلّب في شيتات ولا جروبات.", "No spreadsheets and no group chats to scroll."]],
    "client-sharing", [
      step(["اسأل", "Ask"], ["قول العميل عايز إيه", "Say what the buyer wants"], ["اكتب أو سجّل صوتك: «شقة للبيع ٣ نوم لحد ٦ مليون».", "Type or record: “3-bedroom apartment for sale up to 6 million”."], "search"),
      step(["النتايج", "Results"], ["الوحدات المناسبة قدامك", "Matching listings"], ["راجع السعر والمساحة واختار اللي هتبعته.", "Check price and size, then pick what to send."], { ar: "search?q=" + encodeURIComponent("شقة للبيع ٣ نوم لحد ٦ مليون"), en: "search?q=" + encodeURIComponent("3 bedroom apartment for sale up to 6 million") }, "ol.results")
    ]),
  page("buyer-matching", "broker", ["مطابقة الطلبات", "Buyer matching"],
    ["طلب العميل يفضل شغال حتى بعد المكالمة", "The request stays open after the call"],
    ["مريم بتدوّر على شقة في أليجريا بالشيخ زايد، ولسه مفيش عندك وحدة تناسبها. سجّل طلبها وإحنا هننبهك.", "Mariam wants an apartment in Allegria, Sheikh Zayed and you have nothing for her yet. Save the request and get an alert."],
    [["كل وحدة جديدة ممكن ترجّعلك عميل", "A new listing can bring a client back"], ["التنبيه بيوصلك باسم العميل وتفاصيل الوحدة، لحد ٣٠ طلب لكل بروكر.", "The alert names the client and the unit, for up to 30 requests per broker."]],
    "viewing-calendar", [
      step(["الطلب", "Request"], ["سجّل طلب العميل", "Save the request"], ["اكتب اللي العميل عايزه زي ما قاله، واربطه بملفه.", "Write what the client wants in their words and link it to their file."], "requests"),
      step(["التنبيه", "Alert"], ["وحدة مناسبة نزلت", "A matching unit is added"], ["زميلك ضاف شقة، وجالك إشعار باسم العميل.", "A teammate adds a unit and you are notified with the client’s name."], "notifications"),
      step(["كلّمها", "Call"], ["افتح ملف مريم وكلّمها", "Open Mariam’s file and call"], ["طلبها والوحدة المناسبة في مكان واحد.", "Her request and the matching unit are in one place."], "leads/{mariam}", "tap:label[for=lt-req]")
    ]),
  page("property-inventory", "broker", ["إدارة الوحدات", "Inventory"],
    ["ستوك المكتب كله في مكان واحد", "All your office inventory in one place"],
    ["كل وحدة بسعرها ومساحتها وحالتها، والفريق كله شايف نفس البيانات.", "Every unit with its price, size and status, the same for the whole team."],
    [["ودّع الشيتات المتكررة", "No more duplicate spreadsheets"], ["أي تعديل في السعر أو الحالة بيظهر للفريق على طول.", "A price or status change shows for the team right away."]],
    "stale-inventory", [
      step(["الوحدات", "Units"], ["دوّر وفلتر بسرعة", "Search and filter"], ["بيع وإيجار، بالمنطقة والسعر والمساحة.", "Sale and rent, by area, price and size."], "units"),
      step(["التفاصيل", "Details"], ["كل تفاصيل الوحدة", "Everything about a unit"], ["السعر والمواصفات والصور وبيانات المالك حسب صلاحيتك.", "Price, specs, photos and owner details as your role allows."], "units/A1061")
    ]),
  page("client-sharing", "broker", ["مشاركة الوحدات", "Client sharing"],
    ["ابعت العرض من غير ما تكتبه من الأول", "Send an offer without retyping it"],
    ["شارك الوحدة برابط أو رسالة جاهزة، من غير بيانات المالك.", "Share a unit as a link or a ready message, without owner details."],
    [["العميل يشوف عرض مرتب", "Your client sees a tidy offer"], ["الصور والمواصفات والسعر في صفحة واحدة.", "Photos, specs and price on one page."]],
    "lead-follow-up", [
      step(["الوحدة", "Unit"], ["افتح الوحدة", "Open the unit"], ["ودوس على المشاركة.", "Then choose share."], "units/A1061"),
      step(["المشاركة", "Share"], ["اختار طريقة الإرسال", "Pick how to send it"], ["رابط، رسالة واتساب أو صورة جاهزة.", "A link, a WhatsApp message or an image."], "units/A1061/share")
    ]),
  page("payment-plans", "broker", ["أنظمة السداد", "Payment plans"],
    ["العميل بيسأل عن القسط؟ الإجابة عندك", "Buyer asking about installments? You have it"],
    ["أنظمة سداد كل مشروع متسجّلة: المقدم والمدة والسعر، ووحدات الريسيل جوه المشروع بتحتفظ بخطة سدادها مع سحب الأرقام من الوصف.", "Each project’s plans are recorded: down payment, years and price — and resale units inside a project keep their own payment plan with numbers pulled from pasted descriptions."],
    [["متعتمدش على الذاكرة", "Don’t rely on memory"], ["كل الفريق بيقول للعميل نفس الأرقام، برايمري أو ريسيل.", "The whole team quotes the same numbers, primary or resale."]],
    "payment-offers", [
      step(["المشروع", "Project"], ["افتح المشروع", "Open the project"], ["المقدم وسنين التقسيط لكل مساحة.", "Down payment and years for each size."], "catalogue/projects/{project}", { ar: "tap:text=أنظمة السداد", en: "tap:text=Payment plans" })
    ]),
  page("payment-offers", "broker", ["خطط السداد للعميل والبحث بالميزانية", "Payment plans & budget search"],
    ["ابعت للعميل عرض سداد PDF بلوجو شركتك", "Send your client a branded payment offer & PDF"],
    ["احسب خطة السداد (برايمري أو ريسيل)، واحفظ العرض وابعته للعميل في صفحة مرتّبة وجدول سداد PDF مع العمولة لو حابب (جنيه، دولار، أو يورو)، أو دوّر باللي يقدر يدفعه مقدم وقسط.", "Calculate primary or resale payment plans, save and send a clean client offer page plus a branded schedule PDF (with optional commission in EGP, USD or EUR), and search units by what the buyer can pay upfront or monthly."],
    [["شكل احترافي من أول رسالة", "Look sharp from the first message"], ["العميل يستلم عرض واضح بالتواريخ والمبالغ، وإنت توفّر وقت الحسابات والتصميم.", "Your client gets a clear dated offer and schedule, and you skip manual math and formatting."]],
    "project-questions", [
      step(["الحاسبة", "Calculator"], ["احسب خطة السداد", "Calculate the payment plan"], ["اختار المقدم والسنين ودورية القسط وراجع المبالغ بالتواريخ.", "Pick down payment, years and frequency, and check every dated installment."], "payment?unit=A1061"),
      step(["العروض", "Offers"], ["احفظ وابعت العرض والـ PDF", "Save and send the offer & PDF"], ["تابع العروض المحفوظة وابعت لينك العميل أو جدول السداد PDF بلوجو شركتك.", "Track saved offers and share the client link or branded schedule PDF."], "payment/offers"),
      step(["بالميزانية", "By budget"], ["دوّر باللي يقدر يدفعه العميل", "Search by buyer budget"], ["دخل المقدم والقسط المناسبين وشوف الوحدات اللي ماشية معاهم.", "Enter the down payment and installment to find units that fit."], "payment/fit?down=800000&installment=100000&frequency=monthly")
    ]),
  page("branded-ads", "broker", ["إعلانات جاهزة بلوجو شركتك", "Branded ad preparation"],
    ["جهّز إعلانك بلوجو شركتك في خطوة واحدة", "Ready-to-post ads with your logo in one step"],
    ["اكتب نص الإعلان، اختار جمل الجذب، عدّل براحتك، واطبع لوجو شركتك مباشرة على صور الوحدة قبل ما تنشر.", "Prepare ad copy, toggle hooks, keep your edits, and stamp your agency logo straight onto listing photos in one flow."],
    [["وفّر وقت التصميم والتنسيق", "Skip manual design and formatting"], ["من غير برامج تصميم أو قص ولصق على واتساب — جاهز لفيسبوك وإنستجرام.", "No Canva or WhatsApp juggling — ready for Facebook, Instagram and WhatsApp."]],
    "client-sharing", [
      step(["الإعلان", "Ad studio"], ["اختار المنصة واللوجو وجمل الجذب", "Pick platform, logo and hooks"], ["جهّز النص والصور بلوجو شركتك وعدّل أي سطر قبل النسخ.", "Build copy and logo-stamped photos and tweak any line before posting."], "units/A1061/ad")
    ]),
  page("notifications-inbox", "broker", ["صندوق الإشعارات والتنبيهات الخاصة", "Notifications inbox & private alerts"],
    ["كل تنبيهاتك مترتّبة باليوم ومن غير كشف بيانات", "Day-grouped alerts that protect client privacy"],
    ["صندوق إشعارات مجمّع باليوم مع فلتر للي ما اتقراش، تدوس على التنبيه يفتحلك الليد أو الوحدة على طول، وتنبيهات مكالمات الكولد كول بتوصل من غير تفاصيل حساسة على شاشة القفل.", "A day-grouped inbox with an unread filter, one-tap opening straight to the lead or unit, and privacy-safe cold-call push alerts that hide client details on lock screens."],
    [["رد أسرع وأمان أعلى", "Faster replies, better privacy"], ["ولا تنبيه مهم يضيع في الزحمة، وبيانات عملائك محمية على شاشة الموبايل.", "Important alerts never get buried, and client details stay private on locked phones."]],
    "waiting-leads", [
      step(["الإشعارات", "Inbox"], ["مجمّعة باليوم وبفلتر غير المقروء", "Grouped by day with unread filter"], ["دوس على أي إشعار يوديك مباشرة للعميل أو الوحدة المطلوبة.", "Tap any alert to jump straight to the exact client or listing."], "notifications")
    ]),
  page("lead-follow-up", "broker", ["متابعة العملاء", "Follow-up"],
    ["ولا عميل يتنسي", "No client gets forgotten"],
    ["لكل عميل خطوة جاية بميعاد، واللي اتأخر يبان الأول.", "Every client has a next step with a time, and late ones come first."],
    [["اعرف تكلّم مين دلوقتي", "Know who to call now"], ["المتابعات المتأخرة ومتابعات النهارده قدامك.", "Overdue and today’s follow-ups are in front of you."]],
    "daily-priorities", [
      step(["العملاء", "Clients"], ["كل عملائك", "All your clients"], ["بالمرحلة والخطوة الجاية.", "With stage and next step."], "leads"),
      step(["الملف", "File"], ["حدّد المتابعة الجاية", "Set the next follow-up"], ["مكالمة أو معاينة، ويوصلك تذكير.", "A call or a viewing, with a reminder."], "leads/{nada}")
    ]),
  page("viewing-calendar", "broker", ["المعاينات ومكالمات المتابعة", "Viewings & follow-up calls"],
    ["معايناتك ومكالمات المتابعة في جدول واحد", "Viewings and follow-up calls in one calendar"],
    ["شوف المعاينات ومكالمات المتابعة بالترتيب في نفس التقويم، مع إلغاء سريع وتراجع لو غيّرت رأيك.", "See viewings and follow-up calls together in order on the same calendar, with quick cancel and undo."],
    [["مواعيد من غير تضارب", "No clashing appointments"], ["النهارده والأيام الجاية — مكالمات ومعاينات — قدامك في شاشة واحدة.", "Today and the days ahead — both calls and viewings — on one screen."]],
    "after-viewing", [
      step(["الجدول", "Calendar"], ["المعاينات والمكالمات مع بعض", "Viewings and calls together"], ["كل مواعيدك بالترتيب، وتقدر تلغي وتعمل تراجع بسهولة.", "Every appointment in order, with quick cancel and undo."], "calendar"),
      step(["المعاينة", "Viewing"], ["من ملف العميل", "From the client’s file"], ["الوحدة والميعاد وحالة التأكيد.", "The unit, the time and whether it is confirmed."], "leads/{mariam}", "tap:label[for=lt-showing]")
    ]),
  page("lead-distribution", "admin", ["توزيع الليدز", "Lead distribution"],
    ["كل ليد له صاحب", "Every lead has an owner"],
    ["وزّع العملاء على الفريق واعرف مين ماسك إيه.", "Assign clients to the team and see who has what."],
    [["مفيش ليد يقع بين اتنين", "Nothing falls between two brokers"], ["المسؤول عن كل عميل واضح.", "Who owns each client is clear."]],
    "team-bottlenecks", [
      step(["الليدز", "Leads"], ["ليدز المكتب", "Office leads"], ["شوف الجديد ووزّعه.", "See the new ones and assign them."], "leads"),
      step(["الفريق", "Team"], ["فريقك", "Your team"], ["الأعضاء وصلاحية كل واحد.", "Members and what each can do."], "team")
    ]),
  page("campaign-tracking", "admin", ["متابعة الحملات", "Campaigns"],
    ["اعرف أنهي حملة بتجيب عملاء", "Know which campaign brings clients"],
    ["قارن الحملات بعدد الليدز واللي وصل منها لمعاينة أو صفقة.", "Compare campaigns by leads, viewings and deals."],
    [["صرف أذكى", "Spend smarter"], ["ركّز ميزانيتك على اللي بيجيب نتيجة.", "Put the budget where results come from."]],
    "deals-commissions", [
      step(["الحملات", "Campaigns"], ["نتيجة كل حملة", "Results per campaign"], ["الليدز والمعاينات والصفقات.", "Leads, viewings and deals."], "campaigns")
    ]),
  page("deals-commissions", "admin", ["الصفقات والعمولات", "Deals and commissions"],
    ["صفقاتك وعمولاتك بالأرقام", "Your deals and commissions in numbers"],
    ["قيمة كل صفقة، عمولة المكتب ونصيب البروكر.", "Each deal’s value, the office commission and the broker’s share."],
    [["حساب واضح للكل", "Clear for everyone"], ["مين قفل إيه وله كام.", "Who closed what and what they earn."]],
    "target-pace", [
      step(["الصفقة", "Deal"], ["تفاصيل الصفقة", "Deal details"], ["العميل والوحدة والسعر والعمولة.", "Client, unit, price and commission."], "deals", "text=D-0001"),
      step(["العمولات", "Commissions"], ["العمولات", "Commissions"], ["المستحق والمدفوع لكل بروكر.", "Due and paid for each broker."], "commissions")
    ]),
  page("ai-assistant", "broker", ["المساعد الذكي", "AI assistant"],
    ["اسأل عن شغلك بكلامك العادي", "Ask about your work in plain words"],
    ["المساعد بيجاوب من بيانات مكتبك: عملاء ووحدات ومواعيد.", "The assistant answers from your office’s data: clients, units and appointments."],
    [["من غير ما تدوّر في القوائم", "No digging through menus"], ["اسأل وخد الإجابة.", "Ask and get the answer."]],
    "daily-priorities", [
      step(["اسأل", "Ask"], ["اكتب أو سجّل سؤالك", "Type or record your question"], ["بالعربي أو الإنجليزي.", "In Arabic or English."], "ask"),
      step(["الإجابة", "Answer"], ["«ورايا إيه النهارده؟»", "“What’s due today?”"], ["متابعاتك ومعايناتك المسجّلة.", "Your recorded follow-ups and viewings."], "ask", ask("ورايا إيه النهارده؟", "What's due today?"))
    ]),
  page("project-questions", "broker", ["اسأل عن المشروعات", "Project questions"],
    ["سؤال عن مشروع؟ اسأل وحدات هب", "A question about a project? Just ask"],
    ["الإجابة من بيانات المشروع اللي مكتبك سجّلها.", "Answers come from the project records your office added."],
    [["لو المعلومة مش متسجّلة هتعرف", "You’ll know when it isn’t recorded"], ["ساعتها ارجع للمطوّر قبل ما ترد على العميل.", "Then check with the developer before replying."]],
    "payment-plans", [
      step(["المشروعات", "Projects"], ["مشروعات المكتب", "Office projects"], ["كل مشروع ببياناته.", "Each with its records."], "catalogue", 'a[href*="/catalogue/projects/"]'),
      step(["اسأل", "Ask"], ["اسأل باسم المشروع", "Ask by project name"], ["اكتب «وادي النخيل» وشوف اللي مكتبك مسجّله.", "Type “Palm Valley” and see what your office recorded."], { ar: "ask/results?q=" + encodeURIComponent("وادي النخيل"), en: "ask/results?q=Palm%20Valley" }, '[data-ask-results] a[href*="/catalogue/projects/"]')
    ]),
  page("client-search", "broker", ["البحث في العملاء", "Client search"],
    ["مين من عملائك ممكن ياخد الشقة دي؟", "Which of your clients could take this unit?"],
    ["اسأل عن المنطقة وعدد الأوض وشوف العملاء اللي طلبهم مناسب.", "Ask by area and bedrooms and see the clients whose requests fit."],
    [["وحدة جديدة؟ عندك مين تكلّمه", "New unit? You know who to call"], ["ابدأ بالعملاء اللي طلبوا حاجة زيها.", "Start with clients who asked for something like it."]],
    "buyer-matching", [
      step(["اسأل", "Ask"], ["اسأل عن العملاء", "Ask about clients"], ["«مين من الليدز عايز ٣ نوم في أليجريا؟»", "“Which clients want 3 bedrooms in Allegria?”"], "ask", ask("مين من الليدز عايز ٣ نوم في أليجريا؟", "Which of my clients want 3 bedrooms in Allegria?"))
    ]),
  page("primary-resale", "broker", ["مشروعات وريسيل", "Primary and resale"],
    ["برايمري وريسيل من نفس المكان", "Primary and resale in one place"],
    ["دوّر في وحدات الريسيل وفي مشروعات المطوّرين من غير ما تغيّر التطبيق، ووحدات الريسيل جوه أي مشروع بتحتفظ بخطة سدادها وتسحب الأرقام من الوصف.", "Search resale units and developer projects without switching apps — and resale units inside developer projects keep their own payment plan, with numbers pulled straight from pasted descriptions."],
    [["اختيارات أكتر للعميل", "More options for your buyer"], ["لو مفيش ريسيل مناسب، اعرض مشروع — وبنفس دقة الأرقام.", "No resale that fits? Offer a project — with accurate plans for both."]],
    "payment-plans", [
      step(["ريسيل", "Resale"], ["دوّر في الوحدات", "Search units"], ["بكلامك العادي أو بالفلاتر.", "In plain words or with filters."], "search"),
      step(["برايمري", "Primary"], ["شوف المشروعات", "Browse projects"], ["بأنظمة السداد المسجّلة.", "With their recorded payment plans."], "catalogue", 'a[href*="/catalogue/projects/"]')
    ]),
  page("daily-priorities", "broker", ["أولويات النهارده", "Today"],
    ["افتح التطبيق واعرف تبدأ بإيه", "Open the app and know where to start"],
    ["المتأخر، ومواعيد النهارده، والعملاء الجداد في أول شاشة.", "Overdue work, today’s appointments and new clients on the first screen."],
    [["يومك متظبط من أوله", "Your day, sorted"], ["خلّص الأهم الأول.", "Do what matters first."]],
    "lead-follow-up", [
      step(["النهارده", "Today"], ["الصفحة الرئيسية", "Home"], ["كل اللي مستني منك حاجة.", "Everything waiting on you."], "")
    ]),
  page("waiting-leads", "broker", ["ليدز مستنية", "Waiting leads"],
    ["العميل الجديد مش بيستنى", "A new client won’t wait"],
    ["شوف مين لسه محدش كلّمه وابدأ بيه.", "See who hasn’t been contacted and start there."],
    [["ردّ أسرع", "Reply faster"], ["أول مكالمة هي اللي بتفرق.", "The first call makes the difference."]],
    "lead-distribution", [
      step(["الرئيسية", "Home"], ["تنبيه من أول شاشة", "Flagged on the first screen"], ["العملاء اللي مستنيين.", "The clients who are waiting."], ""),
      step(["المراحل", "Stages"], ["كل عميل في أنهي مرحلة", "Each client’s stage"], ["من جديد لحد الصفقة.", "From new to closed."], "leads/board")
    ]),
  page("after-viewing", "broker", ["بعد المعاينة", "After a viewing"],
    ["المعاينة خلصت؟ سجّل اللي حصل", "Viewing done? Record what happened"],
    ["النتيجة والخطوة الجاية في ملف العميل قبل ما تنسى.", "The outcome and next step go in the client’s file before you forget."],
    [["كمّل من حيث وقفت", "Pick up where you left off"], ["ولو زميلك استلم العميل هيعرف الحكاية.", "A teammate taking over knows the story."]],
    "deals-commissions", [
      step(["المعاينة", "Viewing"], ["ملف العميل", "Client file"], ["سجّل نتيجة المعاينة وحدّد المتابعة.", "Record the outcome and set the follow-up."], "leads/{mariam}", "tap:label[for=lt-showing]")
    ]),
  page("stale-inventory", "admin", ["وحدات محتاجة تحديث", "Stale listings"],
    ["متعرضش وحدة اتباعت من زمان", "Don’t offer a unit that sold months ago"],
    ["الوحدات اللي بقالها فترة من غير تأكيد بتظهر لك تراجعها.", "Units not confirmed for a while are listed for you to check."],
    [["ستوك تثق فيه", "Inventory you can trust"], ["أكّد السعر والتوافر مع المالك.", "Confirm price and availability with the owner."]],
    "property-inventory", [
      step(["راجع", "Review"], ["الوحدات القديمة", "Old listings"], ["افتح الوحدة وأكّدها أو عدّلها.", "Open each one to confirm or update it."], "units?dashboard=review")
    ]),
  page("team-bottlenecks", "admin", ["متابعة الفريق", "Team follow-up"],
    ["اعرف الشغل واقف فين", "See where work is stuck"],
    ["لوحة المدير بتوضّح مين متأخر ومين محتاج مساعدة.", "The manager’s dashboard shows who is behind and who needs help."],
    [["ساعد قبل ما العميل يمشي", "Help before the client leaves"], ["راجع المتأخر مع كل بروكر.", "Go through late work with each broker."]],
    "target-pace", [
      step(["اللوحة", "Dashboard"], ["أداء الفريق", "Team performance"], ["العملاء والمتابعات لكل بروكر.", "Clients and follow-ups per broker."], "dashboard", "#needs-action")
    ]),
  page("target-pace", "admin", ["التارجت", "Targets"],
    ["وصلنا لفين في التارجت؟", "Are you on pace for the target?"],
    ["حدّد تارجت لكل بروكر وتابع اللي اتحقق خلال الشهر.", "Set a target per broker and follow progress through the month."],
    [["متستناش آخر الشهر", "Don’t wait for month end"], ["الحق الفرص المفتوحة بدري.", "Act on open opportunities early."]],
    "campaign-tracking", [
      step(["التارجت", "Target"], ["تقدّم كل بروكر", "Each broker’s progress"], ["الصفقات والعمولة مقارنة بالتارجت.", "Deals and commission against target."], "dashboard", "tap:label[for=dash_tab-4]|#targets")
    ])
];
