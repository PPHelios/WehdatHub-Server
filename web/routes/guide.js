// web/routes/guide.js — The user guide and FAQ: /app/guide, open to everyone (signed in or not, in the
// website and the Telegram Mini App), Arabic or English with the usual ?lang= switch.
// Features 6 tabs:
// 1. Telegram Bot & Commands (📱 تيليجرام والأوامر)
// 2. Units & Search (🏠 الوحدات والبحث)
// 3. Excel Import (📊 إكسيل الوحدات)
// 4. WhatsApp Chat Intake (💬 شات واتساب)
// 5. Lead Intake & Management (CRM) (👥 إدارة العملاء)
// 6. Search questions (❓ الأسئلة), from domain/searchQuestions.js
"use strict";

const { html } = require("../html");
const Words = require("../../domain/commandWords");
const Authz = require("../../lib/authz");
const { panelTabs } = require("../views/tabs");
const { searchHelpContent } = require("../views/searchHelp");

const T = (lang, pair) => pair[lang === "en" ? 1 : 0];

const SECTIONS = [
  {
    id: "start",
    title: ["🚀 البداية", "🚀 Getting started"],
    items: [
      ["مديرك يضيفك من «فريقي» ويبعتلك لينك تيليجرام. دوس عليه مرة واحدة وحسابك يتربط بالبوت @Wehdat_Hub_bot.", "Your manager adds you from \"My team\" and sends you a Telegram link. Tap it once and your account is linked to the @Wehdat_Hub_bot bot."],
      ["زرار القائمة في البوت بيفتح الموقع جوه تيليجرام وإنت داخل على طول.", "The menu button in the bot opens the website inside Telegram, already signed in."],
      ["على الكمبيوتر: ابعت «دخول» أو /login للبوت وهيوصلك لينك دخول للموقع.", "On a computer: send \"login\" or /login to the bot and you get a sign-in link for the website."],
      ["ابعت «مساعدة» أو /help في أي وقت عشان تشوف كل الأوامر.", "Send \"help\" or /help any time to see every command."]
    ]
  },
  {
    id: "limits",
    title: ["🚦 الحدود والرصيد", "🚦 Limits and credits"],
    items: [
      ["باقتك ليها رصيد شهري واحد للذكاء الاصطناعي لكل الشركة (طلب نصي ١، فويس ٣، صفحة ملف جديدة ١٠، والفلاير ببلاش)، وعدد وحدات متاحة، وعدد مستخدمين. لو الرصيد خلص: الإضافة والبحث بيفضلوا شغالين من الموقع. الوحدات المباعة والمؤرشفة مش بتتحسب.", "Your plan has one monthly AI credit pool for the whole agency (text request 1, voice note 3, a new document page 10; flyers are free), a number of available units and a number of users. When credits run out, adding and searching on the website still work. Sold and archived units don't count."],
      ["قراية قوايم الأسعار (PDF وصور) بالذكاء الاصطناعي ليها حد صفحات شهري ومقفولة لحد ما صاحب التطبيق يفتحها. الصفحة اللي اتقرت قبل كده ببلاش، وشيت الإكسيل بيتقرا ببلاش.", "AI reading of price lists (PDF and photos) has a monthly page limit and is off until the app owner switches it on. A page read before is free, and an Excel sheet is read free."],
      ["ردود المساعد من الإنترنت اختيارية، ليها حد شهري، ومكتوب عليها غير مؤكد. الرد من بيانات شركتك مش بيتحسب منها.", "Assistant web answers are optional, have a monthly limit and are labelled unverified. Answers from your agency's data don't use it."],
      ["المدير يشوف كل الحدود وكام استهلكت من ملخص الشركة، وصفحة الباقة فيها الأسعار والترقية. لو الحد خلص، كل حاجة بتفضل شغالة بإيدك وبياناتك مش بتتمسح.", "Managers see every limit and how much is used on the agency dashboard; the Plan page has prices and upgrades. When a limit is reached everything keeps working by hand and your data is never deleted."]
    ]
  },
  {
    id: "units",
    title: ["🏠 الوحدات", "🏠 Units"],
    items: [
      ["ابعت «إضافة»، بعدين الصور، بعدين فويس أو رسالة بالتفاصيل (الكمبوند، المساحة، السعر، الغرف)، واكتب «تم». البوت يوريك فهم إيه وتأكد.", "Send \"add\", then the photos, then a voice note or a message with the details (compound, area, price, bedrooms), and send \"done\". The bot shows what it understood for you to confirm."],
      ["كل وحدة بتاخد كود قصير زي NH-V12 (حروف الشركة + نوع الوحدة + رقم). ابعت الكود في أي وقت يطلعلك الكارت.", "Every unit gets a short code like NH-V12 (agency letters + unit type + number). Send the code any time to get its card."],
      ["وانت بتضيف وحدة، ابعت جهة اتصال المالك (Share contact) وهتتحط كاسم ورقم المالك في المراجعة، من غير ما يتعمل ليد. المالك بيتسجل كبروفايل مالك لما تحفظ.", "While adding a unit, share the owner's contact: it fills the owner's name and phone on the review, and no lead is created. The owner is saved as an owner profile when you save the unit."],
      ["من الكارت: تعديل، تم البيع، أرشفة، لينك الوحدة للعميل، فلاير.", "From the card: edit, mark sold, archive, a client link, a flyer."],
      ["لو وحدة متعدلتش ٢١ يوم، البوت يسألك «لسه متاحة؟». لو محدش رد لحد ٣٠ يوم بتتخفى من البحث (مش بتتمسح).", "If a unit hasn't changed for 21 days the bot asks \"still available?\". With no answer by day 30 it is hidden from search (never deleted)."],
      ["الاستيراد (شيت إكسيل، جروب، أو شات متصدّر بالصور) للمديرين بس، من الموقع: «الوحدات ← استيراد». قبل الحفظ بتشوف كل صف هيعمل إيه. القالب فيه أمثلة، والأعمدة الحمرا مطلوبة والرمادي اختياري.", "Importing (an Excel sheet, a group post, or an exported chat with photos) is for managers only, on the website under Units → Import. You see what every row will do before anything is saved. The template has samples: red columns are mandatory, grey ones optional."],
      ["البيانات الخاصة (المالك، رقم الوحدة، العنوان، اللوكيشن، العمولة) بتظهر للبروكر بتاع الوحدة والمديرين بس. بروكر تاني يدوس «🔒 اطلب البيانات» على نتيجة البحث أو الكارت؛ المدير بيرد، ولو الشركة فتحت البيانات للكل مفيش طلبات.", "Secret details (owner, unit number, address, location, commission) show to the unit's broker and managers only. Another broker taps \"🔒 Ask for private details\" on a search result or card; a manager answers. If the agency opened them to all brokers, there are no requests."],
      ["مالك الشركة ممكن يعلّم وحدة «خاصة»: بتتخفى من البحث والقوايم لأي حد غيره، حتى المديرين.", "The agency owner can mark a unit private: it is hidden from search and lists for everyone else, managers included."],
      ["مالك الوحدة (البروفايل) متسجل لوحده بمكالماته ومتابعاته، ومتربط بوحداته. المدير يقدر يعدّل المالك، أو ينقل الوحدة لمالك تاني، أو لعميل اشترى.", "Each unit owner has their own profile, separate from clients, listing their units. A manager can edit the owner, move a unit to another owner, or to a client who bought it."]
    ]
  },
  {
    id: "search",
    title: ["🔍 البحث", "🔍 Search"],
    items: [
      ["اكتب أو سجّل اللي العميل عايزه بكلامك: «شقة في التجمع ٣ غرف تحت ١٠ مليون».", "Type or say what the client wants in your own words: \"apartment in New Cairo, 3 beds, under 10M\"."],
      ["النتايج بتيجي بصورة لكل وحدة؛ دوس على وحدة تشوف صورها وتفاصيلها.", "Results come with a photo per unit; tap one to see its photos and details."],
      ["«شوف الكل» بيفتح نفس البحث على الموقع عشان تفلتر أكتر.", "\"See all\" opens the same search on the website to filter further."]
    ]
  },
  {
    id: "clients",
    who: "leads",
    title: ["👤 الليدز", "👤 Clients"],
    items: [
      ["ابعت «ليد» ومعاه رسالة الليد أو فويس، أو حوّل رسالته، أو ابعت رقمه. البوت يعمل كارت الليد بعد ما تأكد.", "Send \"lead\" with the client's message or a voice note, forward their message, or send their number. The bot makes the client's card once you confirm."],
      ["ليدز إعلانات فيسبوك: المدير يرفع ملف CSV من Meta Leads Center في «الليدز ← استيراد».", "Facebook ad leads: a manager uploads the Meta Leads Center CSV under \"Leads → Import\"."],
      ["أزرار الكارت: 📞 كلمته، 📅 متابعة، 🔄 المرحلة. كل مرحلة بتتسجل في التقارير.", "Card buttons: 📞 Called, 📅 Follow-up, 🔄 Stage. Every stage counts in the reports."],
      ["محتاج مدير في ليد؟ من الكارت دوس 🔄 المرحلة واختار «🙋 محتاج مدير»، واكتب للمدير محتاج إيه (اختياري، أو ابعت من غير ملاحظة). المديرين بيتبلغوا فوراً.", "Need a manager on a client? From the card tap 🔄 Stage and choose \"🙋 Needs manager\", then write what you need (optional, or send it without a note). The managers are alerted straight away."],
      ["أو قول في فويس أو اكتب «محتاج المدير في ليد أحمد»، والبوت يعرضلك التأكيد قبل ما يحفظ.", "Or say or type \"I need my manager on Ahmed's lead\"; the bot shows you a confirmation before it saves."],
      ["المدير بيشوف الليد في «محتاجين مدير»، وبيقدر يكتب رد اختياري ويعلّمه «اتعالج»، والبروكر بيوصله الرد.", "The manager sees it under \"Needs manager\", can write an optional reply and mark it handled; the broker gets the reply."],
      ["ليد واحد ليه طلب مفتوح واحد بس؛ لو محتاج تاني، المدير الأول يعلّم اللي قبله اتعالج.", "A client has one open flag at a time; once the manager marks it handled, you can flag again."],
      ["احفظ طلب الليد («طلب» + اللي عايزه) وأول ما تنزل وحدة تناسبه أو سعرها ينزل هتتبلغ.", "Save the client's request (\"request\" + what they want) and you hear as soon as a unit fits or drops its price."],
      ["«عملائي» و«متابعات» بيجيبولك قوايمك في أي وقت.", "\"leads\" and \"followups\" bring up your lists any time."]
    ]
  },
  {
    id: "daily",
    who: "leads",
    title: ["⏰ رسايل اليوم", "⏰ Daily messages"],
    items: [
      ["الصبح (٩–١٢): ملخص متابعاتك والليدز بتوعك الجديدة.", "Morning (9–12): your follow-ups and new clients."],
      ["المسا (٧–١٠) للمديرين: ملخص يوم الشركة.", "Evening (7–10), managers: the agency's day."],
      ["من «الإعدادات» تختار القناة لكل نوع تنبيه وساعات الهدوء؛ التنبيهات اللي بتيجي وقت الهدوء بتتجمع في رسالة واحدة بعده.", "In Settings you pick the channel for each alert and your quiet hours; alerts during quiet hours arrive together in one message afterwards."]
    ]
  },
  {
    id: "crm",
    who: "crm",
    title: ["🛠️ لمالك التطبيق", "🛠️ For the app owner"],
    items: [
      ["«متابعة التطبيق» و«اللوحة»: أرقام التطبيق كله (الشركات، الفلوس، الذكاء الاصطناعي، الأداء، جودة البحث، التشغيل). أرقام بس، من غير أسماء ليدز أو تليفونات.", "\"Tracking\" and \"Board\": numbers for the whole app (agencies, money, AI, performance, search quality, operations). Numbers only, no client names or phones."],
      ["تنبيهات التطبيق بتوصلك لو الأخطاء زادت فجأة، أو مكالمات الذكاء الاصطناعي بتفشل، أو شركة قربت تخلص رصيدها، أو دفعة مستنية أكتر من يوم. التنبيه الواحد مش بيتكرر قبل ٦ ساعات.", "App alerts reach you when errors jump, AI calls start failing, an agency nears the end of its credits, or a payment waits over a day. The same alert is not repeated within 6 hours."],
      ["الأرقام دي بتتظبط من إعدادات السيرفر: SYSTEM_ALERT_ERRORS_PER_HOUR وSYSTEM_ALERT_AI_FAIL_PCT وSYSTEM_ALERT_QUOTA_PCT وSYSTEM_ALERT_PAYMENT_HOURS وSYSTEM_ALERT_COOLDOWN_HOURS.", "The numbers are server settings: SYSTEM_ALERT_ERRORS_PER_HOUR, SYSTEM_ALERT_AI_FAIL_PCT, SYSTEM_ALERT_QUOTA_PCT, SYSTEM_ALERT_PAYMENT_HOURS and SYSTEM_ALERT_COOLDOWN_HOURS."]
    ]
  },
  {
    id: "managers",
    who: "manager",
    title: ["👥 للمديرين", "👥 For managers"],
    items: [
      ["«فريقي»: ضيف بروكر، اعمله لينك تيليجرام، أو أوقفه (عملاؤه بيرجعوا للمديرين).", "\"My team\": add a broker, make their Telegram link, or deactivate them (their clients come back to the managers)."],
      ["«ملخص الشركة»: الليدز والصفقات والعمولة وترتيب البروكرز لآخر ٧ أو ٣٠ أو ٩٠ يوم.", "\"Agency dashboard\": leads, deals, commission and the broker leaderboard for the last 7, 30 or 90 days."],
      ["حوّل ليد لبروكر: «حول L-0042 لـ سارة».", "Hand a client to a broker: \"assign L-0042 to Sara\"."],
      ["«سجل النشاط» (من القايمة): كل اللي اتعمل في الشركة لآخر ٩٠ يوم؛ طلبات البيانات الخاصة والتعديلات بتتسجل هنا.", "\"Activity log\" (in the menu): everything done in the agency for the last 90 days; requests for private details and edits are recorded there."],
      ["طلبات البيانات الخاصة بيرد عليها أي مدير؛ ولو مفيش مدير غير مالك الشركة، المالك هو اللي بيرد.", "Any manager can answer a private-details request; if the agency has no manager other than its owner, the owner answers."],
      ["مالك الشركة (أول حساب اتسجل للشركة): بيدير الخطة والدفع، وبيضيف أو بيشيل المديرين، وبيحدد هل البيانات الخاصة مفتوحة للكل أو للمديرين بس، وبيعلّم الوحدات الخاصة. وبيشوف كل اللي المديرين بيشوفوه.", "The agency owner (the first account of the agency): manages the plan and payments, adds or removes managers, chooses whether secret details are open to all brokers or to managers only, and marks units private. Sees everything the managers see."]
    ]
  },
  {
    id: "voice",
    title: ["🎙️ البحث بالصوت", "🎙️ Voice search"],
    items: [
      ["دوس على المايك جنب خانة البحث مرة عشان يبدأ، واتكلم، ودوس تاني عشان يقف ويدور. الصوت بيتكتب بالذكاء الاصطناعي ويتحسب من رصيد الفويس بتاع شركتك.", "Tap the mic beside the search box once to start, speak, then tap again to stop and search. The AI writes the speech down and it counts against your agency's voice allowance."],
      ["Enter على الكيبورد (أو زرار «بحث» على الآيفون) بيدور على الكلام المكتوب بس، ومبيفتحش المايك.", "Enter on the keyboard (or the Go key on iPhone) searches what you typed and never starts the mic."],
      ["لو مسمعناش حاجة بيقولك «مسمعناش كويس». لو الصوت فيه دوشة، الذكاء بيكتب أحسن تخمين وممكن يغلط، فراجع الكلام قبل ما تفتح النتايج.", "If nothing is heard, it says \"Couldn't hear you\". With noise, the AI writes its best guess, which can be wrong, so check the search before you act on the results."],
      ["لو الذكاء الاصطناعي مش متاح أو رصيد الشركة خلص، دوس على المايك تاني وهيستخدم صوت التليفون بتاعك بدل الذكاء. صوت التليفون بيقف لوحده بعد سكتة ويدور على اللي اتسمع.", "If the AI is down or your agency is out of credits, tap the mic again and your phone's own voice is used instead. The phone's voice stops by itself after a pause and searches what it heard."],
      ["المايك بيطلب إذن الميكروفون أول مرة بس؛ لو كل مرة بيطلبه، اسمح له من إعدادات المتصفح أو التيليجرام.", "The microphone asks for permission the first time only; if it asks every time, allow it in your browser or Telegram settings."]
    ]
  }
];

const FAQ = [
  [["البحث بالصوت بيوقف لوحده؟", "Does voice search stop by itself?"], ["صوت التليفون بيوقف بعد سكتة. الذكاء بيسجّل لحد ما تدوس على المايك تاني، فدوس عشان يبدأ يدور.", "The phone's voice stops after a pause. The AI records until you tap the mic again, so tap it to start the search."]],
  [["إيه اللي بيحصل لو الرصيد خلص؟", "What happens when credits run out?"], ["المايك بيرجع يستخدم صوت التليفون، والبحث بالكتابة شغال زي ما هو.", "The mic falls back to your phone's voice, and typed search keeps working."]],
  [["هل بياناتي بيشوفها حد من شركة تانية؟", "Can another agency see my data?"], ["لأ. كل شركة شايفة وحداتها وليدزها بس.", "No. Every agency sees only its own units and clients."]],
  [["العميل بيشوف إيه لما أبعتله لينك وحدة؟", "What does a client see when I send a unit link?"], ["صفحة فيها الصور والتفاصيل ورقم تواصل الشركة، من غير أي بيانات داخلية. لو الوحدة اتباعت اللينك بيقول إنها مبقتش متاحة.", "A page with the photos, the details and the agency's contact number, with no internal data. If the unit is sold the link says it's no longer available."]],
  [["الليد طلب يمسح بياناته؛ أعمل إيه؟", "A client asked us to delete their data. What do I do?"], ["المدير يفتح الليد على الموقع ويختار «مسح نهائي» ويكتب آخر ٤ أرقام من رقمه. وتقدر تصدّر بياناته الأول لو طلبها.", "A manager opens the client on the website, chooses \"Erase for good\" and types the last 4 digits of their number. You can export their data first if they ask for it."]],
  [["مين بيشوف البيانات الخاصة للوحدة؟", "Who sees a unit's private details?"], ["البروكر بتاع الوحدة والمديرين. أي بروكر تاني بيطلبها، والمدير بيرد، وكل طلب بيتسجل.", "The unit's broker and the managers. Any other broker asks, a manager answers, and every request is logged."]],
  [["المدير بيشوف الوحدات الخاصة بمالك الشركة؟", "Can managers see units the agency owner marked private?"], ["لأ. الوحدة الخاصة مخفية عن أي حد غير مالك الشركة، حتى المديرين.", "No. A private unit is hidden from everyone except the agency owner, managers included."]],
  [["البوت فهم غلط؛ أصلّحه إزاي؟", "The bot got something wrong. How do I fix it?"], ["قبل الحفظ دوس «✏️ تعديل». بعد الحفظ: «تعديل الكود السعر ٩٫٥ مليون» أو من الموقع.", "Before saving tap \"✏️ Edit\". After saving: \"edit CODE price 9.5M\" or use the website."]],
  [["في حاجة مش شغالة.", "Something isn't working."], ["ابعت «عطل» واللي حصل للبوت، أو «🐞 بلّغ عن مشكلة» تحت أي صفحة. هيوصلك رقم البلاغ.", "Send \"bug\" and what happened to the bot, or use \"🐞 Report a problem\" at the bottom of any page. You get a report number."]],
  [["ليه تيليجرام مش واتساب؟", "Why Telegram and not WhatsApp?"], ["تيليجرام بيوصلك التنبيهات، وتقدر تستقبلها كمان على الموقع والتطبيق. واتساب للتواصل مع العملاء.", "You can get alerts on Telegram, the website and the phone app. WhatsApp is for talking to clients."]],
  [["الموقع بطيء أول ما بفتحه.", "The website is slow the first time I open it."], ["في فترة التجربة السيرفر بينام لما محدش بيستخدمه، وأول فتحة ممكن تاخد دقيقة.", "During the trial the server sleeps when nobody uses it, so the first load can take up to a minute."]]
];

const WEB_FAQ = [
  [["العميل يقدر يشوف رقم تليفون المالك؟", "Will clients ever see the owner's phone number?"], ["لأ خالص. لينكات الوحدات اللي بتبعتها بتعرض صور الوحدة والمواصفات والسعر بس، من غير أي أرقام تليفونات أو بيانات داخلية.", "Never. Client links that you share only display property photos, specifications and pricing. Internal notes and owner contacts remain strictly private to your agency."]],
  [["أعمل إيه لو ملقيتش اسم الكمبوند في القايمة؟", "What if I don't find the compound in the dropdown?"], ["اكتب اسم الكمبوند ودوس Enter، وهيتسجل ككمبوند جديد لوحده في حساب شركتك.", "Simply type the compound name and press Enter. The system will register it as a new compound in your agency account automatically."]],
  [["إيه معنى التنبيه الأصفر اللي بيظهر وقت الحفظ؟", "What does the yellow warning box mean?"], ["ده تنبيه ذكي بيفكرك لو في وحدة تانية متسجلة بنفس السعر والمساحة، عشان متكررش نفس الوحدة بالغلط.", "It is a smart check alerting you if another colleague already added the same property in your inventory, preventing duplicate listings."]],
  [["ينفع أعدّل الوحدة بعد ما أحفظها؟", "Can I edit unit details later after saving?"], ["أيوه، في أي وقت افتح صفحة الوحدة ودوس على «✏️ تعديل» وعدّل أي بيانات أو صور.", "Yes, anytime! Simply open the unit card and click \"✏️ Edit\" to update prices, photos, or status."]]
];

const EXCEL_FAQ = [
  [["استيراد الإكسيل بيخصم من رصيد الذكاء الاصطناعي؟", "Does Excel import consume AI credits?"], ["لأ خالص. قراية ملفات الإكسيل (.xlsx و .csv) وتظبيط الأعمدة ببلاش تماماً جوه المتصفح ومش بتخصم أي رصيد من باقة شركتك.", "Never. Reading Excel files (.xlsx and .csv) and column matching is completely free in the browser and does not consume any AI credits."]],
  [["إيه اللي بيحصل لو الملف فيه شيتات فاضية؟", "What happens if the file contains empty sheets?"], ["الموقع بيفوّت الشيتات الفاضية لوحده من غير ما يوقف باقي الشيتات، وبيوريك ده في المعاينة.", "The system automatically skips empty sheets without stopping the rest of the file, showing them clearly in the preview report."]],
  [["ينفع أرجع في الاستيراد بعد ما أحفظه؟", "Can I undo an import after saving?"], ["أيوه، تقدر تتراجع عن أي استيراد خلال 30 يوم بدوسة واحدة، وترجع الأسعار القديمة أو تمسح الوحدات اللي اتضافت.", "Yes, you can undo any import within 30 days with a single click, restoring previous prices or deleting newly added listings."]],
  [["إيه الأعمدة الأساسية اللي لازم تكون في الإكسيل؟", "Which columns are required for Excel import?"], ["الـ 6 أعمدة الأساسية هي: الكمبوند، نوع الوحدة، الغرض (بيع أو إيجار)، السعر الإجمالي، المساحة، ورقم تليفون المالك.", "The 6 essential columns are: Compound, Property Type, Purpose (Sale/Rent), Price, Area, and Owner Phone."]]
];

const CHAT_FAQ = [
  [["رقم اللي باعت رسالة الواتساب بيتسجل كرقم المالك؟", "Is the WhatsApp sender's phone saved as the owner's phone?"], ["لأ خالص. رقم اللي باعت في الجروب بيتحفظ في الملاحظات كمرجع لمصدر الوحدة بس، ومش بيتسجل كرقم المالك عشان نحافظ على خصوصيتك وسرية بياناتك.", "Never. The group sender's number is recorded only in internal notes as a source reference, and is never set as the unit owner's phone to protect your privacy."]],
  [["مسموح بكام صورة لكل وحدة؟", "How many photos are allowed per listing?"], ["تقدر ترفع لحد 15 صورة لكل وحدة. أول صورة بتبقى الغلاف لوحدها، وتقدر تقدم أو تأخر أي صورة زي ما تحب.", "You can attach up to 15 photos per listing. The first image becomes the cover photo, and you can easily reorder or delete images."]],
  [["إيه اللي بيحصل لرسايل طلبات الشراء جوه الشات؟", "What happens to buyer requests in the chat?"], ["الرسايل اللي بتبدأ بكلمات طلب (زي «مطلوب» أو «محتاج شقة») بتتشال لوحدها عشان متدخلش في الوحدات المعروضة.", "Messages starting with buyer requests (like 'wanted' or 'looking for') are automatically filtered out so they never clutter your property inventory."]],
  [["مين ليه صلاحية يستورد شات الواتساب في الشركة؟", "Who has permission to import WhatsApp chats?"] , ["استيراد الشات متاح لمديرين الشركة ولأي مدخل بيانات، ومقفول على باقي البروكرز عشان الشغل يفضل منظم.", "WhatsApp chat intake is available to managers and data entry staff to keep inventory organized."]]
];

const LEADS_FAQ = [
  [["إيه اللي بيحصل لو سجلت رقم ليد متسجل قبل كده مع زميلي في الشركة؟", "What happens if I enter a client already with a colleague?"], ["هيظهرلك تنبيه أصفر على طول إن الرقم متسجل مع زميل. وعشان سرية الشغل وخصوصية الزملاء، مش هيظهرلك بيانات الليد ولا اسم زميلك، والمدير بيتبلغ عشان ينسق بينكم.", "You get an immediate yellow alert that the client is already with a colleague. To protect teamwork and privacy, you won't see your colleague's name or client details, and the manager is notified to coordinate."]],
  [["عندي وقت قد إيه أرجع في تعديل ليد لو غيرت مرحلته أو بياناته بالغلط؟", "How long do I have to undo a change on a client?"], ["تقدر تتراجع على طول عن أي حاجة عملتها (تغيير المرحلة، تسجيل مكالمة، ميعاد متابعة) خلال 10 دقايق من زرار «↩️ تراجع» الأخضر اللي فوق في الصفحة.", "You can immediately undo any action (stage change, call log, follow-up date) within 10 full minutes using the green '↩️ Undo' button at the top of the page."]],
  [["وقت الرد على الليد بيتحسب إزاي بره مواعيد الشغل؟", "How is response time calculated outside working hours?"], ["عداد مهلة الرد بيشتغل في ساعات الشغل الرسمية بتوقيت القاهرة بس (مثلاً من 9 الصبح لـ 9 بالليل). لو ليد جه بالليل، العداد بيبدأ الساعة 9 الصبح.", "The response timer runs strictly during official working hours in Cairo time (e.g. 9:00 AM to 9:00 PM). If a lead arrives overnight, the timer begins at 9:00 AM."]],
  [["لو الليد طلب يمسح بياناته نهائياً، نعمل إيه؟", "What if a client asks us to delete their data?"] , ["المدير يفتح صفحة الليد ويختار «مسح نهائي» ويأكد. البيانات بتتمسح خالص، ولو أي زميل حاول يسجل نفس الرقم بعد كده الموقع بينبهه لوحده.", "A manager opens the client page, chooses 'Erase for good', and confirms. The record is permanently deleted, and the system alerts your team if anyone tries to re-enter the same number later."]]
];

/** A command's words as <code> chips. */
function commandWords(c, lang) {
  const arg = (en) => (en ? c.argEn || c.arg : c.arg);
  const chip = (w, en) => html`<code dir="${en ? "ltr" : "rtl"}">${w}${arg(en) ? ` ${arg(en)}` : ""}</code>`;
  const words = lang === "en" ? (c.en.length ? c.en : [c.enHint].filter(Boolean)).map((w) => chip(w, true)) : [...c.ar.map((w) => chip(w, false)), ...c.en.map((w) => chip(w, true))];
  const example = lang === "en" ? c.exampleEn || c.example : c.example;
  return words.length ? html`${words.map((x, i) => html`${i ? " / " : ""}${x}`)}` : html`<code dir="auto">${example}</code>`;
}

function visibleSections(broker) {
  if (Authz.isCrmOwner(broker)) return SECTIONS.filter((s) => s.id === "start" || s.who === "crm");
  return SECTIONS.filter((s) => (s.who === "crm" ? false : !s.who || (s.who === "manager" ? !broker || Authz.isManager(broker) : !Authz.isDataEntry(broker))));
}

function visibleGroups(broker) {
  if (Authz.isCrmOwner(broker)) return [];
  return Words.grouped()
    .filter((g) => !(g.id === "leads" && Authz.isDataEntry(broker)))
    .map((g) => ({ ...g, commands: g.commands.filter((c) => !c.manager || !broker || Authz.isManager(broker)) }))
    .filter((g) => g.commands.length);
}

/** 1. Telegram Bot Guide Content */
function telegramGuideContent(lang, broker) {
  const sections = visibleSections(broker);
  const crm = Authz.isCrmOwner(broker);
  return html`
<nav class="card row" aria-label="${T(lang, ["المحتوى", "Contents"])}">
  ${crm ? "" : html`<a href="#commands">📖 ${T(lang, ["الأوامر", "Commands"])}</a>`}
  ${sections.map((s) => html`<a href="#${s.id}">${T(lang, s.title)}</a>`)}
  <a href="#faq">❓ ${T(lang, ["أسئلة شائعة", "FAQ"])}</a>
</nav>

${crm ? "" : html`<section class="card" id="commands">
  <h2>📖 ${T(lang, ["أوامر البوت", "Bot commands"])}</h2>
  <p class="muted">${T(lang, ["العربي بأي طريقة كتابة (أ/ا، ة/ه، ى/ي زي بعض) والإنجليزي كابيتال أو سمول.", "English words work in any case. Arabic words work in any spelling (switch the guide to Arabic to see them)."])}</p>
  ${visibleGroups(broker).map((g) => html`<h3>${T(lang, g.title)}</h3><div class="scroll"><table data-commands="${g.id}"><tbody>${g.commands.map((c) => html`<tr><td>${commandWords(c, lang)}</td><td>${T(lang, c.help)}${c.manager ? T(lang, [" (للمديرين)", " (managers)"]) : ""}</td></tr>`)}</tbody></table></div>`)}
</section>`}

${sections.map(
  (s) => html`<section class="card" id="${s.id}">
  <h2>${T(lang, s.title)}</h2>
  <ul>${s.items.map((i) => html`<li>${T(lang, i)}</li>`)}</ul>
</section>`
)}

${crm ? "" : html`<section class="card" id="faq">
  <h2>❓ ${T(lang, ["أسئلة شائعة", "FAQ"])}</h2>
  ${FAQ.map(([q, a]) => html`<details><summary>${T(lang, q)}</summary><p>${T(lang, a)}</p></details>`)}
</section>`}`;
}

/** 2. Website Guide & Add/Edit Units Content */
function webGuideContent(lang, assets) {
  const shot = (file, caption) => html`
<figure class="guide-shot">
  <img src="${assets.url(file)}" alt="${caption}" loading="lazy">
  <figcaption>📸 ${caption}</figcaption>
</figure>`;

  return html`
<nav class="card row" aria-label="${T(lang, ["محتويات دليل الموقع", "Web Guide Contents"])}">
  <a href="#web-intro">💡 ${T(lang, ["مثال عملي", "Practical Example"])}</a>
  <a href="#web-add">➕ ${T(lang, ["إضافة وحدة", "Adding a Unit"])}</a>
  <a href="#web-compound">📍 ${T(lang, ["طلب كمبوند جديد", "New Compound"])}</a>
  <a href="#web-edit">✏️ ${T(lang, ["تعديل وحدة", "Editing a Unit"])}</a>
  <a href="#web-search">🔍 ${T(lang, ["البحث والفلاتر", "Search & Filters"])}</a>
  <a href="#web-faq">❓ ${T(lang, ["أسئلة شائعة", "Web FAQ"])}</a>
</nav>

<section class="card" id="web-intro">
  <h2>💡 ${T(lang, ["مثال عملي هتمشي معاه خطوة بخطوة", "Beginner's Walkthrough: A Real Example Step-by-Step"])}</h2>
  <p>${T(lang, [
    "الدليل ده هيمشي معاك خطوة بخطوة عشان تضيف وتعدّل الوحدات على الموقع من غير أي لخبطة.",
    "This guide walks you through adding and editing properties on the website with clear steps, screenshots, and no technical jargon."
  ])}</p>
  <div class="guide-example">
    <strong>${T(lang, ["الوحدة اللي هنشرح عليها:", "Sample Unit Used in This Guide:"])}</strong>
    <ul>
      <li>${T(lang, ["نوع الوحدة: شقة للبيع", "Listing Type: Apartment for Sale"])}</li>
      <li>${T(lang, ["المكان: كمبوند هايد بارك (التجمع الخامس - القاهرة الجديدة)", "Location: Hyde Park Compound (Fifth Settlement - New Cairo)"])}</li>
      <li>${T(lang, ["المواصفات: 165 متر · 3 غرف نوم · 2 حمام · الدور الثالث · تشطيب كامل · من غير فرش", "Specifications: 165 m² · 3 Bedrooms · 2 Bathrooms · 3rd Floor · Fully Finished · Unfurnished"])}</li>
      <li>${T(lang, ["السعر: 5,500,000 جنيه (كاش، استلام فوري)", "Price: 5,500,000 EGP (Cash, Ready to move)"])}</li>
      <li>${T(lang, ["المالك: أ/ محمد أحمد (موبايل: 01012345678 - بيانات سرية للشركة بس)", "Owner: Mohamed Ahmed (Mobile: 01012345678 - confidential internal data)"])}</li>
    </ul>
  </div>
</section>

<section class="card" id="web-add">
  <h2>➕ ${T(lang, ["إزاي تضيف وحدة جديدة (4 خطوات)", "How to Add a New Unit (4 Simple Steps)"])}</h2>
  <p class="muted">${T(lang, [
    "عشان تضيف وحدة: دوس على «إضافة» من القايمة أو افتح /app/units/new. الشاشة متقسمة 4 خطوات ورا بعض:",
    "To add a unit: click \"Add\" from the navigation or visit /app/units/new. The form guides you through 4 sequential steps:"
  ])}</p>

  <h3>${T(lang, ["الخطوة 1 من 4: نوع الوحدة والمكان", "Step 1 of 4: Unit Type and Location"])}</h3>
  <ul>
    <li>${T(lang, ["نوع العرض: دوس على «بيع» (أو «إيجار» لو الوحدة للإيجار).", "Offer Type: click \"Sale\" or \"Rent\"."])}</li>
    <li>${T(lang, ["نوع الوحدة: اختار نوع الوحدة (زي: «شقة» أو فيلا، تاون هاوس، دوبلكس...).", "Unit Type: select the property category (e.g., Apartment, Villa, Townhouse...)."])}</li>
    <li>${T(lang, ["خانة المكان والمميزات: اكتب اسم الكمبوند أو المنطقة (مثلاً: هايد بارك)، ودوس على الاقتراح اللي هيظهرلك عشان يتثبت مكانه.", "Unified Place Box: type the compound name (e.g. Hyde Park) and pick the matching suggestion to lock its geographic hierarchy."])}</li>
    <li>${T(lang, ["المميزات: اكتب أي ميزة زيادة في نفس المكان (زي: غرفة مربية، بحري) وهتتضاف معاك في الوحدة.", "Features: type additional perks (e.g., Nanny room, Sea view) in the same box to add them as badges."])}</li>
    <li>${T(lang, ["دوس على زرار «التالي» الأزرق تحت في الشاشة.", "Click the blue \"Next\" button at the bottom."])}</li>
  </ul>
  ${shot("guide/add-unit-01-place-features.png", T(lang, ["الخطوة 1: نوع الوحدة، الكمبوند، وخانة المكان والمميزات", "Step 1: Unit type, compound, and the unified place & feature box"]))}

  <h3>${T(lang, ["الخطوة 2 من 4: المساحة والسعر", "Step 2 of 4: Size and Price"])}</h3>
  <ul>
    <li>${T(lang, ["المساحة: اكتب المساحة بالأرقام (مثلاً: 165).", "Area: enter the total square meters in numbers (e.g., 165)."])}</li>
    <li>${T(lang, ["الغرف والحمامات والدور: دوس على أزرار الأرقام (مثلاً: 3 غرف، 2 حمام، دور 3).", "Rooms & Floor: click the buttons for bedrooms (3), bathrooms (2), and floor level (3)."])}</li>
    <li>${T(lang, ["التشطيب والفرش: اختار التشطيب (تشطيب كامل) والفرش (من غير فرش، نص مفروش، أو مفروش).", "Finishing & Furnishing: select Finishing (Fully Finished) and Furnishing (Unfurnished)."])}</li>
    <li>${T(lang, ["السعر والعملة: اكتب السعر الإجمالي (5500000) واتأكد من العملة (EGP أو USD).", "Price & Currency: enter the total amount (5500000) and pick the currency (EGP or USD)."])}</li>
    <li>${T(lang, ["دوس على زرار «التالي».", "Click the \"Next\" button."])}</li>
  </ul>
  ${shot("guide/add-unit-02-size-price.png", T(lang, ["الخطوة 2: المساحة، الغرف، الحمامات، التشطيب، والسعر", "Step 2: Entering area, bedrooms, bathrooms, finishing, and asking price"]))}

  <h3>${T(lang, ["الخطوة 3 من 4: الاستلام ونظام السداد", "Step 3 of 4: Delivery and Payment Terms"])}</h3>
  <ul>
    <li>${T(lang, ["ميعاد الاستلام: لو الوحدة جاهزة، علّم صح في مربع «استلام فوري». لو لسه تحت الإنشاء، اختار سنة الاستلام والربع.", "Delivery: if the unit is finished, tick \"Immediate Delivery / Ready to move\"; otherwise specify delivery year & quarter."])}</li>
    <li>${T(lang, ["طريقة الدفع: لو كاش، اكتب المبلغ في خانة «المدفوع كاش المطلوب» (5500000) وسيب الأقساط فاضية.", "Payment: for cash deals, enter full price in \"Required Cash Amount\" and leave installments empty."])}</li>
    <li>${T(lang, ["لو تقسيط: اكتب المقدم المطلوب، باقي الأقساط، قيمة القسط ونظامه (شهري/ربع سنوي)، وتاريخ آخر قسط.", "For installment plans: enter cash down payment, remaining installments, installment value & frequency, and final date."])}</li>
    <li>${T(lang, ["دوس على زرار «التالي».", "Click the \"Next\" button."])}</li>
  </ul>
  ${shot("guide/add-unit-03-delivery-payment.png", T(lang, ["الخطوة 3: الاستلام الفوري وتفاصيل الدفع كاش أو تقسيط", "Step 3: Specifying delivery status and cash or installment schedule"]))}

  <h3>${T(lang, ["الخطوة 4 من 4: المالك، الصور، والمراجعة قبل الحفظ", "Step 4 of 4: Owner Details, Photos & Pre-Save Review"])}</h3>
  <ul>
    <li>${T(lang, ["بيانات المالك: اكتب اسم المالك (محمد أحمد) ورقم الموبايل (01012345678). خلي بالك: رقم المالك سري ومحمي ومش هيظهر للعملاء أبداً.", "Owner Information: enter owner name and mobile (01012345678). Note: owner details are strictly private and never exposed to clients."])}</li>
    <li>${T(lang, ["الوصف للعميل: دوس على زرار «اكتب الوصف من بيانات الوحدة» والموقع هيكتبلك رسالة جاهزة تبعتها للعملاء.", "Marketing Description: click \"Write description from unit data\" to automatically generate an attractive summary for clients."])}</li>
    <li>${T(lang, ["الصور: دوس على مربع الصور عشان ترفع لحد 15 صورة من جهازك، أو اسحب الصور وحطها في المربع.", "Photos: click the photo box to select up to 15 property images, or drag & drop image files."])}</li>
    <li>${T(lang, ["المراجعة: دوس على «مراجعة قبل الحفظ» عشان تتأكد إن كل البيانات مظبوطة.", "Review: click \"Review before saving\" to double-check all fields."])}</li>
    <li>${T(lang, ["الحفظ: دوس على زرار «حفظ» الأخضر. خلاص كده! الوحدة اتحفظت وخدت كود خاص بيها (زي HP301).", "Save: click the green \"Save\" button. Congratulations! Your unit is saved with its unique code (e.g., HP301)."])}</li>
  </ul>
  ${shot("guide/add-unit-04-owner.png", T(lang, ["الخطوة 4 أ: بيانات المالك السرية والوصف الجاهز", "Step 4A: Private owner contact and auto-generated marketing description"]))}
  ${shot("guide/add-unit-05-photos-review.png", T(lang, ["الخطوة 4 ب: رفع الصور، المراجعة، وزرار الحفظ", "Step 4B: Uploading photos, pre-save checklist, and final save button"]))}
</section>

<section class="card" id="web-compound">
  <h2>📍 ${T(lang, ["طلب كمبوند جديد (لو ملقيتوش في القايمة)", "How to Request a New Compound"])}</h2>
  <p>${T(lang, [
    "لو كتبت اسم الكمبوند في خانة المكان وملقيتوش متسجل قبل كده، تقدر تطلبه وتضيفه على طول وانت بتدخل الوحدة:",
    "If you type a compound name that is not yet registered in the system, you can request and add it on the spot:"
  ])}</p>
  <ol>
    <li>${T(lang, ["اكتب اسم الكمبوند في خانة المكان (مثلاً: «كمبوند النرجس جرينز»).", "Type the compound name in the Place box (e.g. \"El Narges Greens\")."])}</li>
    <li>${T(lang, ["في آخر قايمة الاقتراحات، دوس على: «اطلب مكان جديد: اسم الكمبوند».", "At the bottom of the suggestions dropdown, click: \"Request a new place: compound name\"."])}</li>
    <li>${T(lang, ["هيفتحلك فورم طلب الكمبوند الجديد عشان تختار المدينة والمكان.", "The new compound form expands to define parent area and location."])}</li>
  </ol>
  ${shot("guide/add-unit-01b-new-compound.png", T(lang, ["فورم طلب كمبوند جديد وتحديد المنطقة والبيانات", "Requesting a new compound with area selection and details"]))}
</section>

<section class="card" id="web-edit">
  <h2>✏️ ${T(lang, ["إزاي تعدّل وحدة موجودة", "How to Edit an Existing Unit"])}</h2>
  <p class="muted">${T(lang, [
    "عشان تحدث السعر أو تغيّر الصور أو تعدّل أي معلومة: افتح صفحة الوحدة ودوس على زرار «تعديل».",
    "To adjust price, reorder photos, or edit details: open the unit card and click \"Edit\"."
  ])}</p>

  <h3>${T(lang, ["1. تعديل المواصفات والأسعار", "1. Updating Specifications and Pricing"])}</h3>
  <ul>
    <li>${T(lang, ["عدّل أي حاجة على طول (زي السعر أو علّم إنها اتباعت). ولو في زميل بيعدّل نفس الوحدة في نفس الوقت الموقع بينبهك عشان الشغل ميتلخبطش.", "Update any field directly (like price or marking as sold). The system alerts you if a colleague is editing the same unit at the same time to prevent conflicts."])}</li>
  </ul>
  ${shot("guide/edit-unit-01-place-features.png", T(lang, ["شاشة التعديل: شريط التنقل السريع والمكان والمواصفات", "Edit Screen: Quick navigation bar, location, and property specifications"]))}
  ${shot("guide/edit-unit-02-size-price.png", T(lang, ["تعديل المساحة والسعر وحالة التشطيب والفرش", "Updating area, asking price, finishing, and furnishing"]))}

  <h3>${T(lang, ["2. ترتيب وحذف الصور واختيار الصورة الرئيسية", "2. Reordering & Managing Photos"])}</h3>
  <ul>
    <li>${T(lang, ["دوس على «↑» و «↓» عشان ترتب الصور وتختار صورة الغلاف، وزرار «احذف» عشان تشيل أي صورة.", "Click \"↑\" or \"↓\" to pick the primary cover photo, and \"Delete\" to remove any image."])}</li>
  </ul>
  ${shot("guide/edit-unit-04-photos-gallery.png", T(lang, ["معرض صور الوحدة: أزرار الترتيب (↑ / ↓) والحذف والرفع", "Photo Management: Order buttons (↑ / ↓), deletion, and new uploads"]))}

  <h3>${T(lang, ["3. تنبيه الوحدات المتشابهة والحفظ", "3. Smart Duplicate Listing Alert & Save"])}</h3>
  <ul>
    <li>${T(lang, ["تنبيه أصفر بيظهرلك لو في وحدة متسجلة قبل كده بنفس المواصفات عشان متكررهاش.", "Smart duplicate alert flags existing properties matching specs before saving."])}</li>
  </ul>
  ${shot("guide/edit-unit-05-review-summary.png", T(lang, ["تنبيه الوحدات المتشابهة، مربع التأكيد، وزرار حفظ التعديلات", "Duplicate listing detection alert, confirmation checkbox, and Save button"]))}
</section>

<section class="card" id="web-search">
  <h2>🔍 ${T(lang, ["البحث وتصفح الوحدات", "The Search Process & Browsing Inventory"])}</h2>
  <p class="muted">${T(lang, [
    "في WehdatHub تقدر تدور على أي وحدة بكلامك العادي بالذكاء الاصطناعي أو بالصوت أو بالفلاتر:",
    "WehdatHub provides an intelligent search engine to find properties using natural language AI, voice notes, or detailed filters:"
  ])}</p>

  <h3>${T(lang, ["1. البحث بكلامك العادي بالذكاء الاصطناعي", "1. Natural Language & AI Search"])}</h3>
  <ul>
    <li>${T(lang, ["اكتب اللي العميل عايزه بكلامك العادي (مثلاً: «شقة في التجمع تحت 9 مليون»).", "Type naturally like \"apartment in New Cairo under 9M\"."])}</li>
    <li>${T(lang, ["الذكاء الاصطناعي بيفهم كلامك ويطلعلك علامة: «🤖 قرأها الذكاء الاصطناعي».", "AI parses query filters and displays the verified AI badge."])}</li>
  </ul>
  ${shot("guide/search-01-results.png", T(lang, ["شاشة نتائج البحث بالذكاء الاصطناعي وكروت الوحدات", "Search results screen with AI query parsing and unit cards"]))}

  <h3>${T(lang, ["2. الفلاتر وتظبيط البحث", "2. Advanced Refine Filters"])}</h3>
  <ul>
    <li>${T(lang, ["فلاتر كاملة: السعر، المساحة، الغرف، الأدوار، أنظمة السداد، والاستلام الفوري.", "Comprehensive drawer: price, area, rooms, floors, payment schedule, and immediate delivery."])}</li>
  </ul>
  ${shot("guide/search-02-refine-filters.png", T(lang, ["الفلاتر لتحديد السعر والمساحة وأنظمة السداد", "Comprehensive filter drawer with price, size, finishing, and payment controls"]))}
</section>

<section class="card" id="web-faq">
  <h2>❓ ${T(lang, ["أسئلة متكررة عن الموقع", "Website Beginner FAQ"])}</h2>
  ${WEB_FAQ.map(([q, a]) => html`<div class="faq-item"><strong>❓ ${T(lang, q)}</strong><p class="tight">${T(lang, a)}</p></div>`)}
</section>`;
}

/** 3. Excel Import Guide Content (R1) */
function excelGuideContent(lang, assets) {
  const shot = (file, caption) => html`
<figure class="guide-shot">
  <img src="${assets.url(file)}" alt="${caption}" loading="lazy">
  <figcaption>📸 ${caption}</figcaption>
</figure>`;

  return html`
<nav class="card row" aria-label="${T(lang, ["محتويات دليل إكسيل", "Excel Guide Contents"])}">
  <a href="#excel-upload">📑 ${T(lang, ["رفع الملف والشيتات", "Upload & Sheets"])}</a>
  <a href="#excel-mapping">🔤 ${T(lang, ["تظبيط الأعمدة", "Column Matching"])}</a>
  <a href="#excel-diff">🔍 ${T(lang, ["مراجعة التغييرات", "Review Changes"])}</a>
  <a href="#excel-rules">🛡️ ${T(lang, ["منع التكرار والتراجع", "Duplicates & Undo"])}</a>
  <a href="#excel-faq">❓ ${T(lang, ["أسئلة شائعة", "Excel FAQ"])}</a>
</nav>

<section class="card" id="excel-upload">
  <h2>📑 ${T(lang, ["الخطوة 1: رفع ملف الإكسيل والشيتات الكتيرة", "Step 1: Uploading Excel Workbooks & Multiple Sheets"])}</h2>
  <p>${T(lang, [
    "استيراد الإكسيل بيخليك ترفع كل وحداتك في ثواني. الملف بيتقري جوه متصفحك على طول بأمان ومن غير ما يخصم أي رصيد من الذكاء الاصطناعي بتاع شركتك.",
    "Excel import lets you upload your entire property inventory in seconds. Files are read directly in your browser quickly and safely, without using any AI credits."
  ])}</p>

  <div class="guide-example">
    <strong>${T(lang, ["ملاحظات مهمة على الملف والشيتات:", "File & Sheet Guidelines:"])}</strong>
    <ul>
      <li>${T(lang, ["أنواع الملفات: الموقع بيقبل ملفات .xlsx و .csv لحد 5 ميجابايت.", "Supported Formats: accepts .xlsx and .csv files up to 5 MB."])}</li>
      <li>${T(lang, ["شيتات كتير في ملف واحد: تقدر ترفع ملف فيه عشرات الشيتات وآلاف الوحدات مرة واحدة.", "Multiple Sheets: you can upload large files containing multiple sheets and thousands of properties at once."])}</li>
      <li>${T(lang, ["الشيتات الفاضية: أي شيت فاضي الموقع بيفوّته لوحده ويكمل باقي الملف عادي.", "Skipping Empty Sheets: empty sheets are skipped automatically while active sheets proceed smoothly."])}</li>
      <li>${T(lang, ["اسم الكمبوند من اسم الشيت: لو الشيت لكمبوند واحد ومفيش عمود لاسم الكمبوند، الموقع بياخد اسم الشيت كاسم للكمبوند لوحده.", "Compound Name from Sheet: if a sheet is dedicated to a compound without a compound column, the tab name is used automatically."])}</li>
      <li>${T(lang, ["الصلاحيات: استيراد الإكسيل متاح لمديرين الشركة ومالكها بس.", "Permissions: Excel import is available to agency managers and owners."])}</li>
    </ul>
  </div>
  ${shot("guide/import-excel-01-upload-sheets.png", T(lang, ["مكان رفع ملف الإكسيل واختيار الشيتات وتخطي الشيتات الفاضية", "Excel upload dropzone, multi-sheet selection, and empty sheet exclusion"]))}
</section>

<section class="card" id="excel-mapping">
  <h2>🔤 ${T(lang, ["الخطوة 2: قراية الأعمدة وتظبيط العناوين لوحدها", "Step 2: Checking Columns & Smart Header Matching"])}</h2>
  <p>${T(lang, [
    "الموقع بيعرف عناوين الأعمدة في ملفك لوحده ويربطها بالخانات الصح، حتى لو فيها اختصارات أو غلطات كتابة مشهورة.",
    "The system automatically detects column headers in your file and pairs them with the right fields, even with common typos or abbreviations."
  ])}</p>

  <h3>${T(lang, ["الأعمدة الأساسية والمطلوبة", "Required Columns & Essential Fields"])}</h3>
  <ul>
    <li>${T(lang, ["الـ 6 أعمدة المطلوبة: الكمبوند، نوع الوحدة، الغرض (بيع أو إيجار)، السعر، المساحة، ورقم تليفون المالك.", "6 Essential Columns: Compound, Property Type, Purpose (Sale/Rent), Price, Area, and Owner Phone."])}</li>
    <li>${T(lang, ["فهم الاختصارات والغلطات: الموقع بيفهم الكلمات المتلخبطة المشهورة (زي descibation أو phone numper) ويربطها بالمكان الصح.", "Typo Tolerance: common variations and misspellings are recognized and matched to the right fields."])}</li>
    <li>${T(lang, ["التعديل بإيدك في أي وقت: تقدر تفتح قايمة الأعمدة وتغير ربط أي عمود براحتك قبل الحفظ.", "Manual Adjustment: you can change any column mapping from the dropdowns at any time before proceeding."])}</li>
  </ul>
  ${shot("guide/import-excel-02-mapping-headers.png", T(lang, ["شاشة تظبيط الأعمدة والتعرف التلقائي على الخانات", "Column mapping interface with smart header detection and typo correction"]))}
</section>

<section class="card" id="excel-diff">
  <h2>🔍 ${T(lang, ["الخطوة 3: مراجعة التغييرات والتعديلات قبل الحفظ", "Step 3: Reviewing Changes & Classifications Before Saving"])}</h2>
  <p>${T(lang, [
    "قبل ما تحفظ أي حاجة، الموقع بيوريك شاشة معاينة واضحة بيلوّن فيها كل وحدة في ملفك عشان تراجع بسرعة:",
    "Before saving any changes, the preview screen classifies every property with intuitive color coding:"
  ])}</p>

  <div class="guide-legend">
    <div class="notice ok">
      <strong>🆕 ${T(lang, ["جديدة:", "New:"])}</strong>
      <p class="tight caption">${T(lang, ["وحدة جديدة مش متسجلة قبل كده. هتتضاف ويتعملها كود خاص بيها.", "Brand new listing. Will be added to your inventory with a unique code."])}</p>
    </div>
    <div class="notice info">
      <strong>✏️ ${T(lang, ["تعديل:", "Updated:"])}</strong>
      <p class="tight caption">${T(lang, ["وحدة متسجلة قبل كده بس سعرها أو تفاصيلها اتغيرت. الموقع هيوريك التغيير واضح: السعر القديم ➡ السعر الجديد.", "Existing listing with detected updates, showing old vs new values clearly."])}</p>
    </div>
    <div class="notice warn">
      <strong>⚠️ ${T(lang, ["للمراجعة:", "Review:"])}</strong>
      <p class="tight caption">${T(lang, ["وحدة شبه وحدة تانية موجودة جداً. تقدر تختار تحدث الوحدة القديمة ولا تضيفها كوحدة جديدة.", "Unit very similar to an existing one. You can choose whether to update the existing unit or add as new."])}</p>
    </div>
    <div class="notice">
      <strong>✔️ ${T(lang, ["متطابقة:", "Unchanged:"])}</strong>
      <p class="tight caption">${T(lang, ["بياناتها زي اللي عندك بالظبط، الموقع بيفوّتها لوحده عشان يوفر وقتك.", "Identical to current inventory records. Safely skipped by default."])}</p>
    </div>
  </div>
  ${shot("guide/import-excel-03-diff-preview.png", T(lang, ["شاشة المعاينة وتلوين الصفوف قبل الحفظ", "Diff preview screen displaying row classifications and inline changes"]))}
</section>

<section class="card" id="excel-rules">
  <h2>🛡️ ${T(lang, ["الخطوة 4: منع التكرار وسعة الباقة والتراجع", "Step 4: Duplicate Protection, Plan Capacity & 30-Day Undo"])}</h2>
  <p>${T(lang, [
    "عشان بيانات شركتك تفضل نضيفة ومنظمة، WehdatHub بيحميها لوحده:",
    "To protect your agency's inventory integrity, WehdatHub enforces automatic safeguards:"
  ])}</p>

  <h3>${T(lang, ["1. منع تكرار الوحدات", "1. Smart Duplicate Listing Protection"])}</h3>
  <p>${T(lang, [
    "الموقع بيقارن الكمبوند ونوع الوحدة والغرف والمساحة والسعر. لو لقى وحدة شبهها، بينبهك ويحطها في قسم «للمراجعة» عشان تختار الصح من غير ما الوحدات تتكرر.",
    "Checks compound, property type, bedrooms, area, and price. If a similar unit exists, it is flagged under Review so you can choose the best action without cluttering inventory."
  ])}</p>

  <h3>${T(lang, ["2. فحص سعة باقة الشركة", "2. Agency Plan Capacity Check"])}</h3>
  <p>${T(lang, [
    "الموقع بيتأكد لوحده من عدد الوحدات الفاضل في باقة شركتك قبل الحفظ. لو الملف أكبر من السعة، بيحفظ على قد الباقة ويشيلك باقي الصفوف بأمان عشان تضيفها بعدين.",
    "Automatically checks remaining unit capacity on your plan. If an import exceeds quota, units up to capacity are saved while surplus rows are safely held without data loss."
  ])}</p>

  <h3>${T(lang, ["3. التراجع بدوسة واحدة خلال 30 يوم", "3. 30-Day One-Click Undo"])}</h3>
  <p>${T(lang, [
    "تقدر تتراجع عن أي استيراد إكسيل بالكامل خلال 30 يوم. بدوسة واحدة الوحدات الجديدة بتتمسح والوحدات اللي اتعدلت بترجع لأسعارها وتفاصيلها القديمة.",
    "Any applied import can be fully rolled back within 30 days, deleting newly added units and restoring prior prices and details with a single click."
  ])}</p>
  ${shot("guide/import-excel-04-rules-dedup.png", T(lang, ["قواعد منع التكرار وفحص سعة الباقة وإمكانية التراجع الكامل", "Duplicate rules, quota checks, and 30-day reversible undo"]))}
</section>

<section class="card" id="excel-faq">
  <h2>❓ ${T(lang, ["أسئلة متكررة عن استيراد الإكسيل", "Excel Import FAQ"])}</h2>
  ${EXCEL_FAQ.map(([q, a]) => html`<div class="faq-item"><strong>❓ ${T(lang, q)}</strong><p class="tight">${T(lang, a)}</p></div>`)}
</section>`;
}

/** 4. WhatsApp Chat Intake Guide Content (R2) */
function chatGuideContent(lang, assets) {
  const shot = (file, caption) => html`
<figure class="guide-shot">
  <img src="${assets.url(file)}" alt="${caption}" loading="lazy">
  <figcaption>📸 ${caption}</figcaption>
</figure>`;

  return html`
<nav class="card row" aria-label="${T(lang, ["محتويات دليل شات واتساب", "WhatsApp Chat Intake Contents"])}">
  <a href="#chat-upload">📦 ${T(lang, ["رفع الشات والفترة", "Upload & Filters"])}</a>
  <a href="#chat-extract">📝 ${T(lang, ["استخراج الإعلانات", "Extraction"])}</a>
  <a href="#chat-photos">📸 ${T(lang, ["ربط وترتيب الصور", "Photos & Order"])}</a>
  <a href="#chat-assign">👤 ${T(lang, ["التوزيع والسرية", "Assignment & Privacy"])}</a>
  <a href="#chat-faq">❓ ${T(lang, ["أسئلة شائعة", "Chat FAQ"])}</a>
</nav>

<section class="card" id="chat-upload">
  <h2>📦 ${T(lang, ["الخطوة 1: رفع ملف الشات واختيار الفترة", "Step 1: Uploading WhatsApp Export Archives & Date Range Filtering"])}</h2>
  <p>${T(lang, [
    "الميزة دي بتسحبلك إعلانات الوحدات من جروبات وشاتات واتساب وتحولها لوحدات منظمة بصورها بدوسة واحدة، بدل ما تنقلها بإيدك إعلان ورا إعلان.",
    "WhatsApp chat intake converts forwarded listings and group messages into structured property cards complete with photos in one click, without manual typing."
  ])}</p>

  <div class="guide-example">
    <strong>${T(lang, ["ملاحظات رفع الشات واختيار الفترة:", "Upload Guidelines & Date Filters:"])}</strong>
    <ul>
      <li>${T(lang, ["شغل سريع وأمان جوه المتصفح: ملف الـ .zip والصور والشات بيتفكوا ويتقروا في متصفحك على طول بسرعة وأمان.", "Fast & Secure In-Browser Processing: zip files, photos, and messages are processed directly in your browser quickly and securely."])}</li>
      <li>${T(lang, ["رصيد الذكاء الاصطناعي: ببلاش خالص! الميزة دي مش بتخصم أي رصيد من باقة شركتك.", "AI Credit Usage: Completely free! This feature uses zero AI credits from your agency plan."])}</li>
      <li>${T(lang, ["اختيار الفترة: تقدر تختار تقرا آخر 7 أيام، آخر 30 يوم، كل الشات، أو «منذ آخر استيراد» عشان تسحب الإعلانات الجديدة بس وماتعيدش القديم.", "Date Range Controls: filter by Last 7 days, Last 30 days, All time, or 'Since last import' to process only new listings."])}</li>
      <li>${T(lang, ["الصلاحية: متاحة لمديرين الشركة ولأي مدخل بيانات.", "Permissions: available to agency managers and data entry staff."])}</li>
    </ul>
  </div>
  ${shot("guide/import-chat-01-upload-filters.png", T(lang, ["شاشة رفع ملف شات واتساب وتحديد الفترة", "WhatsApp chat zip upload interface and date range controls"]))}
</section>

<section class="card" id="chat-extract">
  <h2>📝 ${T(lang, ["الخطوة 2: سحب الإعلانات واستبعاد طلبات الشراء", "Step 2: Listing Extraction & Filtering Out Buyer Requests"])}</h2>
  <p>${T(lang, [
    "الموقع بيقرا كلام الشات عشان يطلع الوحدات المعروضة بجد للبيع أو الإيجار ويفصلها عن الكلام العادي وطلبات العملاء:",
    "The system analyzes chat messages to extract genuine listings while discarding casual chat and buyer requests:"
  ])}</p>

  <ul>
    <li>${T(lang, ["لقط الإعلانات الكاملة: الموقع بيعرف الرسايل اللي فيها تفاصيل وحدة حقيقية، زي السعر والمساحة والكمبوند ونوع الوحدة.", "Identifying Real Listings: detects messages with property details like price, area, compound, and unit type."])}</li>
    <li>${T(lang, ["استبعاد طلبات الشراء لوحدها: الرسايل اللي بتبدأ بكلمات طلب (زي: مطلوب، عايز، محتاج، بدور على) بتتشال لوحدها عشان متتسجلش كوحدات معروضة.", "Filtering Buyer Requests: buyer inquiries starting with 'looking for', 'wanted', or 'interested in' are automatically filtered out."])}</li>
    <li>${T(lang, ["شغال على كل الموبايلات: بيقرا الشات المتصدّر من الآيفون (iOS) والأندرويد بالعربي والإنجليزي.", "Cross-Platform Support: seamlessly reads chat exports from both iPhone and Android in Arabic and English."])}</li>
  </ul>
  ${shot("guide/import-chat-02-parse-extract.png", T(lang, ["شاشة سحب بيانات الوحدة من رسالة الواتساب واستبعاد طلبات الشراء", "Property listing extraction preview and buyer request filtering"]))}
</section>

<section class="card" id="chat-photos">
  <h2>📸 ${T(lang, ["الخطوة 3: ربط الصور بالوحدات واختيار صورة الغلاف", "Step 3: Photo Attachment, Duplicate Filtering & Cover Selection"])}</h2>
  <p>${T(lang, [
    "في جروبات واتساب، الصور غالباً بتتبعت في رسايل لوحدها بعيد عن الكلام. الموقع بيظبط ده لوحده ويربط كل صورة بإعلانها:",
    "In WhatsApp groups, photos often arrive in separate messages from descriptions. The system pairs them automatically:"
  ])}</p>

  <h3>${T(lang, ["إزاي الصور بتتربط وتترتب", "Photo Matching & Ordering Rules"])}</h3>
  <ul>
    <li>${T(lang, ["تجميع الرسايل اللي ورا بعض: الموقع بيجمع الصور والكلام اللي اتبعتوا في نفس الوقت من نفس الشخص ويربطهم بالوحدة الصح.", "Smart Photo Grouping: pairs photos and text sent around the same time by the same participant with the right listing."])}</li>
    <li>${T(lang, ["فهم كلام الاتجاهات: الموقع بيفهم كلمات زي «صور فوق» أو «صور تحت» عشان يربط الصور صح.", "Direction Cues: understands hints like 'photos above' or 'photos below' to connect images accurately."])}</li>
    <li>${T(lang, ["شيل الصور المكررة لوحده: الموقع بيفحص الصور ويشيل المتكررة في نفس الإعلان أو اللي نزلت في إعلانات قبل كده.", "Automatic Duplicate Filtering: detects and removes duplicate images within the same listing or across previous posts."])}</li>
    <li>${T(lang, ["حد أقصى 15 صورة واختيار الغلاف: أقصى عدد لكل وحدة 15 صورة. أول صورة بتبقى الغلاف قدام العملاء لوحدها، وتقدر تقدم أو تأخر أي صورة بزراير (↑ / ↓).", "15-Photo Limit & Cover Selection: maximum 15 photos per listing. The first image serves as the cover photo, with quick reordering controls (↑ / ↓)."])}</li>
  </ul>
  ${shot("guide/import-chat-03-photos-matching.png", T(lang, ["ربط صور الواتساب بالوحدات وتظبيط الغلاف ومنع الصور المكررة", "Matched photo gallery with cover selection and duplicate filtering"]))}
</section>

<section class="card" id="chat-assign">
  <h2>👤 ${T(lang, ["الخطوة 4: حماية رقم المالك وتحديد البروكر المسئول", "Step 4: Owner Contact Privacy & Broker Assignment"])}</h2>
  <p>${T(lang, [
    "قبل ما تحفظ الوحدات، الموقع بيطمنك على سرية بياناتك وتنظيم المتابعة بين الفريق:",
    "Before finalizing intake, the system enforces broker accountability and strict contact privacy:"
  ])}</p>

  <div class="callout-box alert">
    <strong class="bad-ink">🔒 ${T(lang, ["قاعدة أمان مهمة: رقم اللي باعت على واتساب مش هو رقم المالك!", "Key privacy rule: the WhatsApp sender's number is not the owner's number!"])}</strong>
    <p class="tight caption muted">
      ${T(lang, [
        "رقم تليفون اللي باعت في الجروب بيتحفظ في الملاحظات كمرجع للمصدر بس، وعمره ما بيتحط كرقم مالك الوحدة. لازم تاخد رقم المالك الحقيقي من الإعلان أو تكتبه بإيدك عشان نحافظ على سرية الشركة.",
        "The WhatsApp sender's phone number is saved strictly in notes as a source reference and is NEVER assigned as the unit owner's phone. True owner contacts must be taken from the ad text or entered manually."
      ])}
    </p>
  </div>

  <ul>
    <li>${T(lang, ["الوحدات المتشابهة: لو الإعلان شبه وحدة متسجلة قبل كده، تقدر تدمج الصور والأسعار الجديدة في الوحدة القديمة أو تعمل وحدة جديدة بكود جديد.", "Conflict Resolution: if an ad matches an existing property, choose between updating the existing unit or creating a new listing."])}</li>
    <li>${T(lang, ["تحديد البروكر المسئول: الوحدات اللي بتحفظها بتتسجل على حسابك أو على البروكر اللي بتختاره عشان يشتغل عليها ويتابعها.", "Broker Assignment: imported listings are assigned directly to you or to the team member you select."])}</li>
    <li>${T(lang, ["مراجعة أسهل: أقصى حاجة 40 إعلان في المرة الواحدة عشان تراجعهم بسرعة ودقة قبل الحفظ.", "Manageable Batches: capped at 40 listings per session for fast, accurate review."])}</li>
  </ul>
  ${shot("guide/import-chat-04-conflict-assign.png", T(lang, ["شاشة مراجعة الوحدات المتشابهة وتحديد البروكر المسئول وحماية رقم المالك", "Conflict resolution, broker assignment selector, and owner phone protection notice"]))}
</section>

<section class="card" id="chat-faq">
  <h2>❓ ${T(lang, ["أسئلة متكررة عن استيراد شات واتساب", "WhatsApp Chat Intake FAQ"])}</h2>
  ${CHAT_FAQ.map(([q, a]) => html`<div class="faq-item"><strong>❓ ${T(lang, q)}</strong><p class="tight">${T(lang, a)}</p></div>`)}
</section>`;
}

/** 5. Lead Intake & Management Guide Content (R3 & R4) */
function leadsGuideContent(lang, assets) {
  const shot = (file, caption) => html`
<figure class="guide-shot">
  <img src="${assets.url(file)}" alt="${caption}" loading="lazy">
  <figcaption>📸 ${caption}</figcaption>
</figure>`;

  return html`
<nav class="card row" aria-label="${T(lang, ["محتويات دليل الليدز", "Lead Management Contents"])}">
  <a href="#lead-create">➕ ${T(lang, ["تسجيل الليد", "Add Lead"])}</a>
  <a href="#lead-guard">🛡️ ${T(lang, ["تنبيه تعارض الزملاء", "Colleague Alert"])}</a>
  <a href="#lead-undo">↩️ ${T(lang, ["تراجع 10 دقايق", "10-Min Undo"])}</a>
  <a href="#lead-pod">👥 ${T(lang, ["متابعة الفريق", "Team Follow-Up"])}</a>
  <a href="#lead-pipeline">📊 ${T(lang, ["مسار الصفقات", "Pipeline Board"])}</a>
  <a href="#lead-rules">⏰ ${T(lang, ["مواعيد الشغل والرد", "Working Hours"])}</a>
  <a href="#lead-away">🌴 ${T(lang, ["إجازات البروكرز", "Broker Leave"])}</a>
  <a href="#lead-privacy">🔒 ${T(lang, ["خصوصية ومسح البيانات", "Privacy & Erasure"])}</a>
  <a href="#lead-faq">❓ ${T(lang, ["أسئلة شائعة", "Leads FAQ"])}</a>
</nav>

<!-- القسم الأول: منظور البروكر ورئيس الفريق -->
<section class="card" id="lead-create">
  <h2>➕ ${T(lang, ["الجزء 1: تسجيل ليد جديد وتظبيط رقم التليفون لوحده", "Part 1: New Lead Registration & Automatic Phone Formatting"])}</h2>
  <p>${T(lang, [
    "في WehdatHub تقدر تسجل الليدز الجديدة بكذا طريقة سريعة: من الموقع، أو تبعت جهة الاتصال من تليفونك، أو تبعت رسالة أو فويس لبوت تيليجرام وهو هيفهم طلب الليد وتفاصيله على طول.",
    "WehdatHub supports flexible ways to register new clients: via the web form, sharing a contact from your phone, or sending a voice note or message to the Telegram bot."
  ])}</p>

  <div class="guide-example">
    <strong>${T(lang, ["قواعد أرقام التليفونات وحماية البيانات:", "Phone Number & Data Rules:"])}</strong>
    <ul>
      <li>${T(lang, ["تظبيط الرقم لوحده: سواء كتبت الرقم بالعربي (٠١٠١٢٣٤٥٦٧٨) أو بالإنجليزي (01012345678)، الموقع بيظبطه لوحده عشان تكلمه أو تبعتله واتساب بدوسة واحدة.", "Automatic Digit Formatting: whether entered in Arabic or English digits, the phone number is formatted ready for instant calling and WhatsApp messaging."])}</li>
      <li>${T(lang, ["حماية سرية الليدز: أي حساب مدخل بيانات في الشركة معمول لإدخال الوحدات بس، ومش بيشوف قايمة الليدز خالص عشان سرية بياناتك.", "Client Data Confidentiality: data entry accounts are restricted to property inventory and cannot view client contacts, keeping your customer data secure."])}</li>
    </ul>
  </div>
  ${shot("guide/lead-intake-01-create-normalize.png", T(lang, ["شاشة تسجيل الليد الجديد وتظبيط رقم التليفون لوحده", "New lead registration and automatic phone formatting"]))}
</section>

<section class="card" id="lead-guard">
  <h2>🛡️ ${T(lang, ["تنبيه الزملاء لما تسجل ليد متسجل قبل كده", "Smart Colleague Duplicate Alert When Entering Existing Leads"])}</h2>
  <p>${T(lang, [
    "لما تيجي تدخل رقم تليفون متسجل قبل كده مع زميل تاني في نفس الشركة، الموقع بينبهك على طول عشان الشغل ميتلخبطش والكل يحفظ خصوصيته:",
    "When you enter a phone number already assigned to a colleague in your agency, the system alerts you immediately to keep work organized:"
  ])}</p>

  <ul>
    <li>${T(lang, ["تنبيه على طول وانت بتكتب: أول ما تكتب الرقم هيظهرلك تنبيه أصفر واضح: «👥 الرقم ده ليد مع زميل. لو حفظت، مديرك هيتبلّغ».", "Instant Alert While Typing: as soon as you type the number, a clear yellow notice warns: '👥 This client is with a colleague. If you save, your manager is alerted.'"])}</li>
    <li>${T(lang, ["سرية كاملة لبيانات الزميل والليد: عشان الخصوصية، مش هيظهرلك اسم زميلك ولا تفاصيل الليد عشان ميبقاش في أي مشاكل بين الفريق.", "Full Privacy Protection: conceals colleague identity and client history to prevent conflict."])}</li>
    <li>${T(lang, ["تبليغ المدير عشان ينسق: مدير الشركة بيوصله تنبيه على طول بكل التفاصيل عشان ياخد القرار الصح وينسق بينكم.", "Instant Manager Notification: agency managers receive an alert with full context to coordinate between colleagues."])}</li>
  </ul>
  ${shot("guide/lead-intake-02-duplicate-guard.png", T(lang, ["تنبيه تعارض الزملاء وتبليغ المدير من غير كشف بيانات الليد", "Smart colleague duplicate collision guard and manager notification"]))}
</section>

<section class="card" id="lead-undo">
  <h2>↩️ ${T(lang, ["الرجوع عن تعديلات الليد خلال 10 دقايق", "10-Minute Instant Undo for Any Lead Changes"])}</h2>
  <p>${T(lang, [
    "أي حاجة البروكر بيعملها على الليد (تغيير المرحلة، تسجيل مكالمة، ميعاد متابعة، أو ملاحظة) تقدر ترجع فيها على طول خلال 10 دقايق كاملة:",
    "Every lead action (stage transition, call logging, follow-up scheduling, notes) is protected by a 10-minute undo option:"
  ])}</p>

  <ul>
    <li>${T(lang, ["زرار تراجع على طول: هيظهرلك شريط أخضر فوق في صفحة الليد فيه زرار «↩️ تراجع» مع عداد للـ 10 دقايق.", "One-Click Rollback: a prominent green banner at the top of the client page offers an '↩️ Undo' button with a 10-minute timer."])}</li>
    <li>${T(lang, ["التراجع بيشمل إيه: تغيير مرحلة الليد، ميعاد المتابعة، تسجيل المكالمة، وآخر الملاحظات.", "Covered Actions: stage shifts, follow-ups, call logs, and notes."])}</li>
  </ul>
  ${shot("guide/lead-intake-03-undo-stack.png", T(lang, ["شريط التراجع عن تعديلات الليد خلال 10 دقايق", "10-minute reversible mutation undo banner"]))}
</section>

<section class="card" id="lead-pod">
  <h2>👥 ${T(lang, ["متابعة الفريق وصلاحيات التيم ليد", "Team Follow-Up & Team Lead Tools"])}</h2>
  <p>${T(lang, [
    "في الشركات اللي فيها أكتر من فريق، تقدر تعيّن تيم ليد لكل فريق عشان يتابع الشغل يوم بيوم ويساعد البروكرز:",
    "In agencies with multiple sales teams, WehdatHub supports Team Leads to manage daily follow-up and assist brokers:"
  ])}</p>

  <ul>
    <li>${T(lang, ["متابعة ليدز الفريق: التيم ليد بيشوف كل ليدز البروكرز اللي في فريقه، وبتوصله تنبيهات بالمتابعات المتأخرة عشان يساعدهم يخلصوا بسرعة.", "Team Oversight: team leads oversee leads assigned to their team members and receive reminders for overdue follow-ups."])}</li>
    <li>${T(lang, ["توزيع الليدز جوه الفريق: التيم ليد يقدر يعيد توزيع الليدز بين فريقه أو ياخد الليد لنفسه على طول عشان يساعد فيه من غير ما يستنى مدير الشركة.", "Reassigning Within Team: team leads can reassign leads among team members or take them over directly without waiting for senior managers."])}</li>
  </ul>
  ${shot("guide/lead-intake-04-team-lead-pod.png", T(lang, ["شاشة إدارة الفريق وصلاحيات التيم ليد في إعادة توزيع الليدز", "Sub-team pod management and team lead reassignment controls"]))}
</section>

<!-- القسم الثاني: منظور مدير ومالك الشركة -->
<section class="card" id="lead-pipeline">
  <h2>📊 ${T(lang, ["الجزء 2: مسار البيع الشامل ومتابعة الصفقات والكانبان", "Part 2: Sales Pipeline Overview, Deal Stages & Kanban Board"])}</h2>
  <p>${T(lang, [
    "مديرين الشركة شايفين كل ليدز وصفقات الشركة في مكان واحد منظم:",
    "Agency managers maintain complete oversight through the pipeline dashboard and interactive Kanban board:"
  ])}</p>

  <ul>
    <li>${T(lang, ["مراحل البيع: (جديد ➡ اتكلمنا ➡ مهتم ➡ معاينة ➡ تفاوض ➡ اتقفلت / ما تمّتش).", "Standard Pipeline Stages: (New ➡ Contacted ➡ Interested ➡ Showing ➡ Negotiation ➡ Won / Lost)."])}</li>
    <li>${T(lang, ["تحديد سبب خسارة الصفقة: لو حولت الليد لـ «ما تمّتش»، الموقع بيسألك عن السبب (زي: السعر، المكان، المنافسين) عشان تعرفوا الشغل بيقف فين وتحسّنوا الأداء.", "Specifying Lost Reason: marking a deal as Lost prompts for the reason (price, location, competitor) to help the agency improve performance."])}</li>
    <li>${T(lang, ["دمج الليدز المتكررين: لو نفس الليد اتسجل مرتين، تقدر تدمجهم في ليد واحد وتنقل كل المكالمات والمتابعات والوحدات اللي اتبعتت وتمسح التكرار.", "Merging Duplicate Leads: consolidates duplicate records into one profile, migrating all notes, calls, and sent listings."])}</li>
    <li>${T(lang, ["ليدز مالك الشركة الخاصين: مالك الشركة بس هو اللي يقدر يعلّم أي ليد أو وحدة إنها «خاصة»، فتختفي عن باقي الفريق وتفضل ظاهرة للمالك لوحده.", "Private VIP Clients: agency owners can mark specific leads or units as private, keeping them visible strictly to the owner."])}</li>
  </ul>
  ${shot("guide/lead-manager-01-pipeline-board.png", T(lang, ["متابعة صفقات الشركة ومراحل البيع والكانبان", "Agency sales pipeline funnel and interactive Kanban board"]))}
</section>

<section class="card" id="lead-rules">
  <h2>⏰ ${T(lang, ["مواعيد الشغل ومهلة الرد بتوقيت القاهرة والتحويل لوحده", "Working Hours, Cairo Response Timers & Auto-Reassignment"])}</h2>
  <p>${T(lang, [
    "عشان تردوا على الليدز الجديدة بسرعة ومفيش ليد يتنسي، تقدر تظبط مواعيد الشغل وقواعد التحويل التلقائي:",
    "To maximize speed-to-lead and prevent forgotten inquiries, the system provides working hours and smart reassignment rules:"
  ])}</p>

  <div class="guide-example">
    <strong>${T(lang, ["مواعيد الرد والتحويل التلقائي شغالين إزاي:", "Working Hour Timers & Auto-Reassignment:"])}</strong>
    <ul>
      <li>${T(lang, ["الحساب بتوقيت القاهرة: ساعات الشغل ومهل الرد بتتحسب بتوقيت القاهرة.", "Cairo Timezone Calculations: response deadlines accrue strictly during agency active hours in Cairo time."])}</li>
      <li>${T(lang, ["العداد بيقف بره مواعيد الشغل: لو جالك ليد بالليل متأخر ومواعيد الشغل بتبدأ 9:00 الصبح، العداد بيستنى ومش بيبدأ يحسب غير الساعة 9 الصبح.", "After-Hours Pause: a lead arriving late at night pauses until 9:00 AM opening before the response countdown begins."])}</li>
      <li>${T(lang, ["التحويل لوحده لو محدش كلمه: لو البروكر مكلمش الليد في الوقت المحدد، الموقع بيحوّل الليد لوحده لزميل تاني فاضي أو للتيم ليد عشان الفرصة متضيعش.", "Auto-Reassignment if Uncontacted: if an agent does not contact a lead within the deadline, the system automatically routes the lead to an available teammate or team lead."])}</li>
    </ul>
  </div>
  ${shot("guide/lead-manager-02-rules-schedule.png", T(lang, ["قواعد توزيع الليدز ومواعيد الشغل ومهل الرد بتوقيت القاهرة", "Advanced lead routing, Cairo working hours, and response deadlines"]))}
</section>

<section class="card" id="lead-away">
  <h2>🌴 ${T(lang, ["إجازات البروكرز وتفويتهم في التوزيع", "Broker Availability & Vacation Mode Management"])}</h2>
  <p>${T(lang, [
    "لما بروكر ياخد إجازة، المدير يقدر يعلّمه «في إجازة» عشان الليدز الجديدة متروحش لحد مش موجود:",
    "When an agent takes leave, managers set their status to 'On leave' to keep customer service uninterrupted:"
  ])}</p>

  <ul>
    <li>${T(lang, ["بيتفوّت في التوزيع لوحده: البروكر وهو في إجازة مش بياخد ليدز جديدة لحد ما يرجع للشغل.", "Skipping During Leave: away brokers are automatically skipped in new lead rotation until they return."])}</li>
    <li>${T(lang, ["تنبيهات المتابعة بتروح للمدير مؤقتاً: متابعات الليدز بتوع البروكر في إجازته بتروح لمدير الشركة عشان يتابعها لحد ما يرجع.", "Alert Redirection: follow-up reminders on active leads route to managers for temporary handling."])}</li>
    <li>${T(lang, ["الرجوع للشغل في ثانية: المدير أو البروكر يقدر يقفل حالة الإجازة بدوسة واحدة ويرجع ياخد ليدز عادي على طول.", "Instant Return: status can be restored to Active anytime to re-enter lead rotation immediately."])}</li>
  </ul>
  ${shot("guide/lead-manager-03-broker-away.png", T(lang, ["جدول البروكرز المتاحين وتسجيل الإجازات وتفويتهم في التوزيع", "Broker availability, Away status, and round-robin bypass"]))}
</section>

<section class="card" id="lead-privacy">
  <h2>🔒 ${T(lang, ["خصوصية الليدز وتصدير أو مسح بياناتهم لو طلبوا", "Client Privacy, Data Export & Erasing Upon Request"])}</h2>
  <p>${T(lang, [
    "WehdatHub بيحافظ على خصوصية البيانات الشخصية، وبيدي لمديرين الشركة أدوات واضحة عشان يحموا بيانات العملاء:",
    "WehdatHub adheres to personal data protection standards, providing managers with clear tools to govern customer privacy:"
  ])}</p>

  <h3>${T(lang, ["1. تصدير كل بيانات العميل", "1. Exporting Complete Client Records"])}</h3>
  <p>${T(lang, [
    "لو العميل طلب نسخة من بياناته، مدير الشركة يقدر بدوسة واحدة يطلّع ملف منظم بكل كلامه ولينكات الوحدات اللي اتبعتتله.",
    "If a client requests a copy of their data, managers can export an organized archive of all their requests and shared property links."
  ])}</p>

  <h3>${T(lang, ["2. مسح بيانات العميل نهائياً لو طلب", "2. Permanent Client Data Erasure Upon Request"])}</h3>
  <p>${T(lang, [
    "لو العميل طلب يمسح بياناته، المدير يفتح صفحة الليد ويختار «مسح نهائي» ويكتب آخر 4 أرقام من موبايل العميل عشان يأكد. البيانات بتتمسح خالص، والموقع بيفضل فاكر الرقم ده عشان ينبه أي بروكر لو حاول يسجله تاني بعد كده بالغلط.",
    "When a client requests erasure, the manager chooses 'Erase for good' and confirms by entering the last 4 digits of the client's phone. The record is permanently deleted, and the system remembers the deletion to alert your team if anyone tries to re-enter it later."
  ])}</p>

  <h3>${T(lang, ["3. تنضيف الليدز القديمة اللي مفيش عليها شغل", "3. Cleaning Up Inactive Records"])}</h3>
  <p>${T(lang, [
    "الموقع بينبه مدير الشركة بالليدز اللي مفيش عليهم أي مكالمة أو شغل من 18 شهر، عشان تنضفوا القايمة القديمة وتفضل البيانات متظبطة.",
    "The system alerts managers about dormant leads with zero activity for 18 months, allowing them to clean up old records and keep the database relevant."
  ])}</p>
  ${shot("guide/lead-manager-04-pdpl-governance.png", T(lang, ["الخصوصية وحماية بيانات العملاء والمسح النهائي", "Privacy governance, client data protection, and permanent erasure"]))}
</section>

<section class="card" id="lead-faq">
  <h2>❓ ${T(lang, ["أسئلة متكررة عن إدارة الليدز", "Lead Management FAQ"])}</h2>
  ${LEADS_FAQ.map(([q, a]) => html`<div class="faq-item"><strong>❓ ${T(lang, q)}</strong><p class="tight">${T(lang, a)}</p></div>`)}
</section>`;
}

function telegramMinimalContent(lang) {
  return html`<article class="manual-article">
  <h1>${T(lang, ["تيليجرام (الدخول والتنبيهات)", "Telegram (sign-in & alerts)"])}</h1>
  <p class="muted">${T(lang, [
    "الشغل اليومي كله بقى على الموقع وتطبيق الموبايل. تيليجرام حالياً مخصص لربط الحساب والدخول والتنبيهات بس.",
    "All daily work happens on the website and mobile app. Telegram is now focused on account linking, sign-in, and alerts."
  ])}</p>
  <ul class="manual-list">
    <li>${T(lang, [
      "«دخول» أو /login — بيبعتلك لينك دخول للموقع على الكمبيوتر.",
      "\"login\" or /login — sends you a sign-in link for the website."
    ])}</li>
    <li>${T(lang, [
      "«مساعدة» أو /help — بيعرض رسالة المساعدة السريعة.",
      "\"help\" or /help — shows quick help."
    ])}</li>
    <li>${T(lang, [
      "ربط الحساب: افتح اللينك اللي بيبعته مديرك من «فريقي» مرة واحدة عشان توصلك تنبيهاتك.",
      "Link your account once using the link from your manager in \"Team\" to receive alerts."
    ])}</li>
    <li>${T(lang, [
      "زرار القائمة في البوت @Wehdat_Hub_bot بيفتح الموقع داخل تيليجرام.",
      "The menu button in @Wehdat_Hub_bot opens the website inside Telegram."
    ])}</li>
  </ul>
</article>`;
}

function guidePage(lang, broker, assets, activeTab = 0, activeSlug = null) {
  const Manual = require("../manualPages");
  const en = lang === "en";
  const langParam = en ? "&lang=en" : "";
  const sidebarNav = html`<aside class="manual-nav" aria-label="${T(lang, ["أقسام الدليل", "Guide sections"])}">
  <div class="manual-nav-group">
    <p class="manual-nav-title">${T(lang, ["الدليل", "Guide"])}</p>
    <a class="manual-nav-link${!activeSlug && activeTab === 5 ? " on" : ""}" href="/app/guide?tab=questions${langParam}">${T(lang, ["أسئلة البحث", "Search questions"])}</a>
    ${Manual.PAGES.map((p) => html`<a class="manual-nav-link${activeSlug === p.slug ? " on" : ""}" href="/app/guide?page=${encodeURIComponent(p.slug)}${langParam}">${en ? p.label_en : p.label_ar}</a>`)}
  </div>
  <div class="manual-nav-group">
    <p class="manual-nav-title">${T(lang, ["مرجع إضافي", "Extra reference"])}</p>
    <a class="manual-nav-link${!activeSlug && activeTab === 0 ? " on" : ""}" href="/app/guide?tab=bot${langParam}">${T(lang, ["تيليجرام (الدخول والتنبيهات)", "Telegram (sign-in & alerts)"])}</a>
  </div>
</aside>`;

  let content;
  if (activeSlug) {
    content = Manual.manualArticle(activeSlug, lang, assets);
  } else if (activeTab === 5) {
    content = html`<h1>${T(lang, ["أسئلة البحث", "Search questions"])}</h1>${searchHelpContent(lang)}`;
  } else if (activeTab === 0) {
    content = telegramMinimalContent(lang);
  } else {
    const map = { 1: webGuideContent(lang, assets), 2: excelGuideContent(lang, assets), 3: chatGuideContent(lang, assets), 4: leadsGuideContent(lang, assets) };
    content = map[activeTab] || telegramMinimalContent(lang);
  }

  return html`<div class="manual-layout">${sidebarNav}<div class="manual-main">${content}</div></div>`;
}

function register(web, { page, assets }) {
  web.get("/guide", (req, res) => {
    const Manual = require("../manualPages");
    const slug = typeof req.query.page === "string" && Manual.BY_SLUG.has(req.query.page) ? req.query.page : null;
    let activeTab = 0;
    const t = req.query.tab;
    if (t === "units" || t === "web" || t === "1") activeTab = 1;
    else if (t === "excel" || t === "2") activeTab = 2;
    else if (t === "chat" || t === "3") activeTab = 3;
    else if (t === "leads" || t === "crm" || t === "4") activeTab = 4;
    else if (t === "questions" || t === "5") activeTab = 5;

    const p = slug ? Manual.BY_SLUG.get(slug) : null;
    const title = p ? (req.lang === "en" ? p.title_en : p.title_ar) : T(req.lang, ["دليل سريع", "Quick guide"]);
    return page(req, res, {
      title,
      langSwitch: true,
      body: html`<div class="guide-shell">${guidePage(req.lang, req.session?.broker || null, assets, activeTab, slug)}</div>`
    });
  });
}

module.exports = { register, SECTIONS, FAQ };
