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
      step(["اسأل", "Ask"], ["قول العميل عايز إيه", "Say what the buyer wants"], ["اكتب أو سجّل صوتك: «شقة للبيع ٣ غرف لحد ٦ مليون».", "Type or record: “3-bedroom apartment for sale up to 6 million”."], "search"),
      step(["النتايج", "Results"], ["الوحدات المناسبة قدامك", "Matching listings"], ["راجع السعر والمساحة واختار اللي هتبعته.", "Check price and size, then pick what to send."], { ar: "search?q=" + encodeURIComponent("شقة للبيع ٣ غرف لحد ٦ مليون"), en: "search?q=" + encodeURIComponent("3 bedroom apartment for sale up to 6 million") }, "ol.results")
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
    ["أنظمة سداد كل مشروع متسجّلة: المقدم والمدة والسعر.", "Each project’s plans are recorded: down payment, years and price."],
    [["متعتمدش على الذاكرة", "Don’t rely on memory"], ["كل الفريق بيقول للعميل نفس الأرقام.", "The whole team quotes the same numbers."]],
    "project-questions", [
      step(["المشروع", "Project"], ["افتح المشروع", "Open the project"], ["المقدم وسنين التقسيط لكل مساحة.", "Down payment and years for each size."], "catalogue/projects/{project}", { ar: "tap:text=أنظمة السداد", en: "tap:text=Payment plans" })
    ]),
  page("lead-follow-up", "broker", ["متابعة العملاء", "Follow-up"],
    ["ولا عميل يتنسي", "No client gets forgotten"],
    ["لكل عميل خطوة جاية بميعاد، واللي اتأخر يبان الأول.", "Every client has a next step with a time, and late ones come first."],
    [["اعرف تكلّم مين دلوقتي", "Know who to call now"], ["المتابعات المتأخرة ومتابعات النهارده قدامك.", "Overdue and today’s follow-ups are in front of you."]],
    "daily-priorities", [
      step(["العملاء", "Clients"], ["كل عملائك", "All your clients"], ["بالمرحلة والخطوة الجاية.", "With stage and next step."], "leads"),
      step(["الملف", "File"], ["حدّد المتابعة الجاية", "Set the next follow-up"], ["مكالمة أو معاينة، ويوصلك تذكير.", "A call or a viewing, with a reminder."], "leads/{nada}")
    ]),
  page("viewing-calendar", "broker", ["مواعيد المعاينات", "Viewings"],
    ["معايناتك كلها في جدول واحد", "All your viewings in one calendar"],
    ["شوف مين هيعاين إيه وإمتى، وسجّل الميعاد من ملف العميل.", "See who is viewing what and when, and book from the client’s file."],
    [["مواعيد من غير تضارب", "No clashing appointments"], ["النهارده والأيام الجاية قدامك.", "Today and the days ahead at a glance."]],
    "after-viewing", [
      step(["الجدول", "Calendar"], ["مواعيدك", "Your schedule"], ["المعاينات والمكالمات بالترتيب.", "Viewings and calls in order."], "calendar"),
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
      step(["اسأل", "Ask"], ["اسأل عن العملاء", "Ask about clients"], ["«مين من الليدز عايز ٣ أوض في أليجريا؟»", "“Which clients want 3 bedrooms in Allegria?”"], "ask", ask("مين من الليدز عايز ٣ أوض في أليجريا؟", "Which of my clients want 3 bedrooms in Allegria?"))
    ]),
  page("primary-resale", "broker", ["مشروعات وريسيل", "Primary and resale"],
    ["برايمري وريسيل من نفس المكان", "Primary and resale in one place"],
    ["دوّر في وحدات الريسيل وفي مشروعات المطوّرين من غير ما تغيّر التطبيق.", "Search resale units and developer projects without switching apps."],
    [["اختيارات أكتر للعميل", "More options for your buyer"], ["لو مفيش ريسيل مناسب، اعرض مشروع.", "No resale that fits? Offer a project."]],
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
  page("stale-inventory", "admin", ["وحدات محتاجة مراجعة", "Stale listings"],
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
    ["ماشيين على التارجت ولا لأ؟", "Are you on pace for the target?"],
    ["حدّد تارجت لكل بروكر وتابع اللي اتحقق خلال الشهر.", "Set a target per broker and follow progress through the month."],
    [["متستناش آخر الشهر", "Don’t wait for month end"], ["الحق الفرص المفتوحة بدري.", "Act on open opportunities early."]],
    "campaign-tracking", [
      step(["التارجت", "Target"], ["تقدّم كل بروكر", "Each broker’s progress"], ["الصفقات والعمولة مقارنة بالتارجت.", "Deals and commission against target."], "dashboard", "tap:label[for=dash_tab-4]|#targets")
    ])
];
