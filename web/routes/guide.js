// web/routes/guide.js — The user guide: /app/guide, open to everyone (signed in or not, in the website and the
// Telegram Mini App), Arabic or English with the usual ?lang= switch. A sidebar lists the pages: limits and the
// reader's role (the default), the manual pages (web/manualPages.js), search questions and Telegram.
"use strict";

const { html, raw } = require("../html");
const { icon } = require("../icons");
const Authz = require("../../lib/authz");
const { TEAM_WORDS } = require("../../lib/copy");
const { searchHelpContent } = require("../views/searchHelp");
const { subscriptionGuide, openTrials } = require("../views/subscriptionGuide");
const AppBare = require("../appBare");
const { pageHeading } = require("../views/kit");

const T = (lang, pair) => pair[lang === "en" ? 1 : 0];

const SECTIONS = [
  {
    id: "start",
    title: ["ابدأ من هنا", "Start here"],
    items: [
      ["شغلك اليومي كله على الموقع وتطبيق الموبايل.", "All your daily work is on the website and the mobile app."],
      ["ابدأ يومك من صفحة «اليوم» (زرار «بحث» تحت): الليدز الجديدة، ومتابعاتك، ومعايناتك.", "Start your day on \"Today\" (the Search button at the bottom): new leads, your follow-ups and your showings."],
      ["«ابدأ من هنا» في أول الصفحة بيقولك تعمل إيه الأول. دوس على السطر عشان يفتح.", "\"Start here\" at the top tells you what to do first. Tap a row to open it."],
      ["تيليجرام للدخول بس. التنبيهات بتوصلك على الموقع والتطبيق.", "Telegram is only for sign-in. Alerts come on the website and the app."],
      ["عايز خطوات بالتفصيل؟ اختار الموضوع من قايمة الدليل.", "Need step-by-step help? Pick a topic from the guide menu."]
    ]
  },
  {
    id: "units",
    title: ["الوحدات", "Units"],
    items: [
      ["ضيف وحدة من زرار الإضافة. بتاخد كود قصير زي NH-V12.", "Add a unit from the Add button. It gets a short code like NH-V12."],
      ["من صفحة الوحدة: تعديل، تم البيع، أرشفة، لينك لليد، فلاير.", "From the unit page: edit, mark sold, archive, client link, flyer."],
      ["بيانات المالك والعنوان والعمولة بتظهر لبروكر الوحدة والمديرين بس، إلا لو الشركة فتحتها للكل.", "Owner, address and commission show only to the unit's broker and managers, unless the agency opens them to all."],
      ["من واتساب على الموبايل: شارك نص وصور (لحد 30)، أو لحد 2 فويس يفتحوا «إضافة وحدة»، أو ملف شات مضغوط (zip) لوحده عشان يتحمّل.", "From WhatsApp on the phone app: share text and up to 30 photos, up to 2 voice notes into \"Add a unit\", or a chat zip on its own to import."]
    ]
  },
  {
    id: "search",
    title: ["البحث", "Search"],
    items: [
      ["اكتب اللي الليد عايزه بكلامك: «شقة في التجمع ٣ غرف تحت ١٠ مليون».", "Type what the client wants in your own words: \"apartment in New Cairo, 3 beds, under 10M\"."],
      ["البحث بيطلع ريسيل. لمشاريع المطورين قول «برايمري».", "Search shows resale. Say \"primary\" for developer projects."]
    ]
  },
  {
    id: "payment",
    who: "leads",
    title: ["أنظمة وخطط السداد للعميل", "Payment plans"],
    items: [
      ["من صفحة وحدة للبيع افتح «حاسبة السداد»، اختار النظام، ودوس «ابعت عرض سداد».", "On a unit for sale open \"Payment calculator\", pick a plan, then \"Send payment offer\"."],
      ["وحدة الريسيل بتعرض «خطة السداد الحالية»: المدفوع والباقي والقسط وآخر قسط.", "A resale unit shows its \"Current payment plan\": paid, remaining, installment and last date."],
      ["تقدر تكتب العمولة: 2.5% أو مبلغ بالجنيه أو الدولار أو اليورو. العميل بيشوفها.", "You can add your commission: 2.5% or an amount in EGP, USD or EUR. The client sees it."],
      ["من العرض: «ملف PDF»، «حمّل الجدول (إكسيل)»، أو «ابعت واتساب».", "From an offer: \"PDF\", \"Download schedule (Excel)\" or \"Send on WhatsApp\"."]
    ]
  },
  {
    id: "clients",
    who: "leads",
    title: ["الليدز", "Leads"],
    items: [
      ["ضيف ليد من زرار الإضافة، بالاسم والرقم.", "Add a lead from the Add button with a name and phone."],
      ["بعد المكالمة سجّل «ردوا» أو «ما ردش» وحدد الخطوة الجاية.", "After a call, record \"Reached\" or \"No answer\" and set the next step."],
      ["احجز المعاينة من صفحة الليد، وتابعها من «التقويم والمعاينات».", "Book a showing from the lead page and follow it in \"Calendar & showings\"."],
      ["مكالمة المتابعة بتظهر في التقويم. لو مش هتحصل، دوس «الغي المكالمة».", "A follow-up call shows on the calendar. If it is off, tap \"Cancel call\"."],
      ["لو فيه عرض سعر، سجّله في «العروض» في صفحة الليد. هنفكرك قبل ما مدته تخلص بيوم.", "When there is a price offer, record it under \"Offers\" on the lead page. We remind you a day before it expires."],
      ["لو الليد رفض وحدة، سجّل السبب. بيظهر لك لما الوحدة تتعرض عليه تاني.", "If a client says no to a unit, record why. You see it when the unit comes up for them again."],
      ["محتاج مديرك؟ افتح الليد ودوس «اطلب مساعدة».", "Need your manager? Open the client and tap \"Ask for help\"."]
    ]
  },
  {
    id: "daily",
    who: "leads",
    title: ["التنبيهات", "Alerts"],
    items: [
      ["الصبح بيوصلك ملخص متابعاتك والليدز الجديدة.", "Each morning you get your follow-ups and new leads."],
      ["من «الإعدادات» تختار التنبيهات وساعات الهدوء.", "In Settings, choose your alerts and quiet hours."]
    ]
  },
  {
    id: "crm",
    who: "crm",
    title: ["لمالك التطبيق", "For the app owner"],
    items: [
      ["«النهارده»: اللي محتاجينك فيه وأهم 8 أرقام ولونهم من أهدافك. دوس على أي رقم تشوف الأسماء.", "Today: what needs you and the eight main numbers, coloured by your targets. Tap a number to see the names."],
      ["«الشركات» و«الفلوس» و«المشاكل» و«النمو» و«الجودة»: أرقام التطبيق كله، من غير أسماء ليدز أو تليفونات.", "Agencies, Money, Problems, Growth and Quality: numbers for the whole app, with no lead names or phones."],
      ["في «المشاكل» علّم العطل «اتصلحت» (هنبهك لو رجع) أو «تجاهل». في «المزيد» التسجيلات والإعدادات والأهداف واللوحة اليومية.", "In Problems, mark an error Fixed (you are told if it returns) or Ignore. More holds sign-ups, settings, targets and the nightly board."],
      ["الشركة التجريبية مش بتتحسب في أي رقم: فعّلها من صفحة الشركة.", "A test agency is not counted in any number: switch it on from the agency's page."],
      ["تنبيهات التطبيق بتوصلك لو الأخطاء زادت، أو الذكاء الاصطناعي فشل، أو في دفعة مستنية.", "You are alerted when errors jump, AI calls fail or a payment is waiting."]
    ]
  },
  {
    id: "managers",
    who: "manager",
    title: ["للمديرين", "For managers"],
    items: [
      ["من «الفريق»: ضيف بروكر أو أوقفه. الليدز المفتوحة بتاعته بتستنى لحد ما توزّعها.", "In \"Team\", add or deactivate a broker. Their open leads wait until you assign them."],
      ["وزّع الليدز اللي مستنية من «اليوم».", "Assign waiting leads from \"Today\"."],
      ["مالك الشركة بس هو اللي يقدر يعلّم ليد أو وحدة أو مالك «خاص».", "Only the agency owner can make a lead, unit or unit owner private."]
    ]
  },
  {
    id: "limits",
    title: ["حدود الباقة", "Plan limits"],
    items: [
      ["باقتك ليها رصيد ذكاء اصطناعي شهري للشركة، وعدد وحدات ومستخدمين.", "Your plan has a monthly AI credit pool, a unit limit and a user limit."],
      ["لو الرصيد خلص، الإضافة والبحث بيفضلوا شغالين من غير الذكاء، وبياناتك مش بتتمسح.", "When credits run out, adding and searching still work without AI, and your data is never deleted."],
      ["المدير يشوف الاستهلاك والترقية من صفحة الباقة.", "Managers see usage and upgrades on the Plan page."]
    ]
  },
  {
    id: "voice",
    title: ["البحث بالصوت", "Voice search"],
    items: [
      ["دوس المايك، اتكلم، ودوس تاني عشان يدور.", "Tap the mic, speak, then tap again to search."],
      ["راجع الكلام المكتوب قبل ما تعتمد على النتايج.", "Check the written words before you rely on the results."]
    ]
  },
  {
    id: "support",
    title: ["الدعم الفني والاقتراحات", "Support & suggestions"],
    items: [
      ["من الإعدادات افتح «الدعم والاقتراحات» وابعت طلبك أو اقتراحك مع سكرين شوت لو محتاج. هيجيلك إشعار أول ما نرد عليك.", "Open \"Support & Suggestions\" from Settings to send a request or idea with an optional screenshot. You'll get a notification as soon as we reply."],
      ["مش عارف تسجّل دخول؟ تقدر تبعتلنا مباشرة من صفحة الدخول تحت زرار الدخول: اكتب رقم موبايلك ووصف المشكلة وهنتواصل معاك قريب.", "Locked out or trouble signing in? Send us a message straight from the login screen right below the sign-in button with your phone number and message, and we'll get back to you soon."]
    ]
  }
];

function visibleSections(broker) {
  if (Authz.isCrmOwner(broker)) return SECTIONS.filter((s) => s.id === "start" || s.who === "crm");
  const mine = SECTIONS.filter((s) => (s.who === "crm" ? false : !s.who || (s.who === "manager" ? !broker || Authz.isManager(broker) : !Authz.isDataEntry(broker))));
  if (!broker?.workspace?.solo) return mine;
  // A one-person account has nobody to manage or share with.
  return mine.filter((s) => s.who !== "manager").map((s) => ({ ...s, items: s.items.filter((i) => !TEAM_WORDS.test(i.join(" "))) }));
}

const ROLES_TABLE = [
  {
    role: ["مالك الشركة", "Owner"],
    for: [
      "صاحب الشركة اللي بيدير الشغل كله والفريق والإعدادات.",
      "The agency owner running the business, team, and settings."
    ],
    can: [
      "كل صلاحيات المدير، وكمان إدارة المديرين، وتغيير إعدادات السرية، وتعليم ليد أو وحدة أو مالك «خاص»، وإدارة الباقة والمدفوعات، ومسح بيانات الشركة.",
      "Everything a manager can do, plus manage managers, privacy switches, mark leads/units/owners private, manage plan and payments, and delete agency data."
    ],
    canApp: [
      "كل صلاحيات المدير، وكمان إدارة المديرين، وتغيير إعدادات السرية، وتعليم ليد أو وحدة أو مالك «خاص»، وإدارة باقة الشركة، ومسح بيانات الشركة.",
      "Everything a manager can do, plus manage managers, privacy switches, mark leads/units/owners private, manage the agency plan, and delete agency data."
    ],
    cant: [
      "ما يقدرش يشوف بيانات شركة تانية أو يعدّل حساب مالك تاني.",
      "Access another agency's data or edit another owner's account."
    ]
  },
  {
    role: ["مدير", "Manager"],
    for: [
      "مدير المبيعات أو التشغيل اللي بيتابع الفريق كله والليدز والصفقات.",
      "Sales or operations manager overseeing the whole team and pipeline."
    ],
    can: [
      "يشوف ويعدل كل وحدات وليدز وصفقات وشيتات الكولد كول في الشركة، ويضيف أو يوقف البروكرز والتيم ليد ومدخل البيانات، ويوزع ويصدّر الليدز.",
      "View and manage all agency units, leads, deals, and cold-call sheets; add/deactivate brokers, team leads, and data entry; assign and export leads."
    ],
    cant: [
      "يعدّل أو يوقف المالك أو مدير تاني، يعلّم سجل «خاص»، يغيّر الباقة أو المدفوعات، أو يمسح بيانات الشركة.",
      "Manage the owner or other managers, mark records private, change plan or payments, or delete agency data."
    ],
    cantApp: [
      "يعدّل أو يوقف المالك أو مدير تاني، يعلّم سجل «خاص»، يغيّر باقة الشركة، أو يمسح بيانات الشركة.",
      "Manage the owner or other managers, mark records private, change the agency plan, or delete agency data."
    ]
  },
  {
    role: ["تيم ليد", "Team Lead"],
    for: [
      "قائد فريق بيتابع مجموعة من البروكرز وبيوزع عليهم الليدز.",
      "Leader supervising a group of brokers and distributing their leads."
    ],
    can: [
      "يتابع ليدز وصفوف كولد كول فريقه وليدزه، ويعيد توزيعها جوه فريقه أو يرجعها للمديرين، ويضيف ويعدل وحداته (ويستلم ليدز مستنية لو الشركة فاتحة الرؤية).",
      "Work own and team's leads and cold-call rows; reassign within their team or send back to managers; manage own units (and take waiting leads if open)."
    ],
    cant: [
      "يدير أعضاء الفريق أو الإعدادات، يصدّر أو يمسح الليدز، أو يشتغل على ليدز فرق تانية.",
      "Manage team members or settings, export or delete leads, or work another team's leads."
    ]
  },
  {
    role: ["بروكر", "Broker"],
    for: [
      "سيلز أو بروكر بيتابع ليدزه ومعايناته ووحداته وصفقاته.",
      "Sales agent handling their own leads, showings, units, and deals."
    ],
    can: [
      "يشتغل على الليدز وصفوف الكولد كول المتوزعة عليه، يحجز معاينات، يسجل صفقاته ويشوف اللي ليه نصيب فيها، ويضيف ويعدل وحداته (ويشارك لو الشركة فاتحة الصلاحية).",
      "Work assigned leads and cold-call rows, book showings, close deals and view shared ones, and manage own units (plus shared actions if enabled)."
    ],
    cant: [
      "يدير الفريق أو يوزع الليدز على غيره، يشوف صفقات أو ليدز زمايله الخاصة، يصدّر الليدز، أو يمسح بيانات الشركة.",
      "Manage the team or reassign leads, view others' private leads or deals, export leads, or delete agency data."
    ]
  },
  {
    role: ["مدخل بيانات", "Data Entry"],
    for: [
      "موظف لإدخال وتحديث الوحدات بس من غير دخول على المبيعات.",
      "Staff entering and updating unit inventory without sales pipeline access."
    ],
    can: [
      "يضيف وحدات ويعدل أي وحدة مش «خاصة» (ويدير شيتات الكولد كول اللي رفعها لو الشركة مفعّلة الصلاحية).",
      "Add units and edit any non-private unit (and manage own uploaded cold-call sheets if enabled)."
    ],
    cant: [
      "يدخل على الليدز أو الصفقات أو صفحات المالك أو الاستيراد، يعدّل وحدة «خاصة»، يقرأ ملاحظات مكالمات البروكرز، أو يدير الفريق.",
      "Access leads, deals, owner pages, or bulk imports; edit private units; read brokers' private call notes; or manage the team."
    ]
  }
];

function rolesSection(lang, broker, { fromApp = false } = {}) {
  if (Authz.isCrmOwner(broker) || broker?.workspace?.solo) return "";
  return html`<section class="ui-card" id="roles">
  <h2>${T(lang, ["الأدوار والصلاحيات", "Roles & permissions"])}</h2>
  <p class="muted">${T(lang, [
    "كل دور في الشركة ليه صلاحيات واضحة عشان الشغل يمشي بسلاسة.",
    "Each role in your agency has clear permissions so everyone knows what they can do."
  ])}</p>
  <div class="ui-table-wrap">
    <table class="ui-table">
      <thead>
        <tr>
          <th>${T(lang, ["الدور", "Role"])}</th>
          <th>${T(lang, ["مصمَّم لمين؟", "Designed for"])}</th>
          <th>${T(lang, ["يقدر يعمل", "Can do"])}</th>
          <th>${T(lang, ["ما يقدرش يعمل", "Can't do"])}</th>
        </tr>
      </thead>
      <tbody>
        ${ROLES_TABLE.map((r) => html`<tr>
          <td class="primary">${T(lang, r.role)}</td>
          <td data-label="${T(lang, ["مصمَّم لمين؟", "Designed for"])}">${T(lang, r.for)}</td>
          <td data-label="${T(lang, ["يقدر يعمل", "Can do"])}">${T(lang, fromApp && r.canApp ? r.canApp : r.can)}</td>
          <td data-label="${T(lang, ["ما يقدرش يعمل", "Can't do"])}">${T(lang, fromApp && r.cantApp ? r.cantApp : r.cant)}</td>
        </tr>`)}
      </tbody>
    </table>
  </div>
</section>`;
}

/** Limits and the sections for the reader's role. */
function sectionsContent(lang, broker, { fromApp = false } = {}) {
  const itemsOf = (s) => {
    if (s.id !== "limits" || !fromApp) return s.items;
    return [
      s.items[0],
      s.items[1],
      ["المستخدم يشوف الاستهلاك والحدود من صفحة الاستهلاك.", "Check usage and limits on the Usage page."]
    ];
  };
  return html`${pageHeading({ title: T(lang, SECTIONS_TITLE) })}${visibleSections(broker).map(
    (s) => html`<section class="ui-card" id="${s.id}">
  <h2>${T(lang, s.title)}</h2>
  <ul>${itemsOf(s).map((i) => html`<li>${T(lang, i)}</li>`)}</ul>
</section>`
  )}${rolesSection(lang, broker, { fromApp })}`;
}

function telegramMinimalContent(lang) {
  return html`<article class="manual-article">
  ${pageHeading({ title: T(lang, ["تيليجرام (الدخول)", "Telegram (sign-in)"]) })}
  <p class="muted">${T(lang, [
    "الشغل اليومي كله بقى على الموقع وتطبيق الموبايل. تيليجرام حالياً مخصص لربط الحساب والدخول بس. التنبيهات على الموقع والتطبيق.",
    "All daily work happens on the website and mobile app. Telegram is now only for account linking and sign-in; alerts come on the website and app."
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
      "ربط الحساب: افتح اللينك اللي بيبعته مديرك من «فريقي» مرة واحدة عشان الدخول يبقى أسهل.",
      "Link your account once using the link from your manager in \"Team\" to make sign-in easier."
    ])}</li>
    <li>${T(lang, [
      "زرار القائمة في البوت @Wehdat_Hub_bot بيفتح الموقع داخل تيليجرام.",
      "The menu button in @Wehdat_Hub_bot opens the website inside Telegram."
    ])}</li>
  </ul>
</article>`;
}

const SECTIONS_TITLE = ["ابدأ من هنا", "Start here"];

// The phone apps add app=1 to their guide links: they may not show prices or how to pay, so that page is left out there.
function guidePage(lang, broker, assets, activeTab = 6, activeSlug = null, { fromApp = false, trials = [], flags = {} } = {}) {
  const Manual = require("../manualPages");
  const en = lang === "en";
  const appParam = fromApp ? "&app=1" : "";
  const langParam = `${en ? "&lang=en" : ""}${appParam}`;
  const home = `/app/guide${en ? "?lang=en" : ""}${fromApp ? `${en ? "&" : "?"}app=1` : ""}`;
  const sidebarNav = html`<aside class="manual-nav" aria-label="${T(lang, ["أقسام الدليل", "Guide sections"])}">
  <div class="manual-nav-group">
    <p class="manual-nav-title">${T(lang, ["الدليل", "Guide"])}</p>
    <a class="manual-nav-link${!activeSlug && activeTab === 6 ? " on" : ""}" href="${home}">${T(lang, SECTIONS_TITLE)}</a>
    <a class="manual-nav-link${!activeSlug && activeTab === 5 ? " on" : ""}" href="/app/guide?tab=questions${langParam}">${T(lang, ["أسئلة البحث", "Search questions"])}</a>
    ${fromApp ? "" : html`<a class="manual-nav-link${activeSlug === "subscription" ? " on" : ""}" href="/app/guide?page=subscription${langParam}">${T(lang, ["الاشتراك والرصيد", "Subscription & credits"])}</a>`}
    ${Manual.PAGES.map((p) => html`<a class="manual-nav-link${activeSlug === p.slug ? " on" : ""}" href="/app/guide?page=${encodeURIComponent(p.slug)}${langParam}">${en ? p.label_en : p.label_ar}</a>`)}
  </div>
  <div class="manual-nav-group">
    <p class="manual-nav-title">${T(lang, ["مرجع إضافي", "Extra reference"])}</p>
    <a class="manual-nav-link${!activeSlug && activeTab === 0 ? " on" : ""}" href="/app/guide?tab=bot${langParam}">${T(lang, ["تيليجرام (الدخول)", "Telegram (sign-in)"])}</a>
  </div>
</aside>`;

  let content;
  if (activeSlug === "subscription") {
    content = subscriptionGuide(lang, trials);
  } else if (activeSlug) {
    content = Manual.manualArticle(activeSlug, lang, assets, flags);
  } else if (activeTab === 6) {
    content = sectionsContent(lang, broker, { fromApp });
  } else if (activeTab === 5) {
    content = html`${pageHeading({ title: T(lang, ["أسئلة البحث", "Search questions"]) })}${searchHelpContent(lang, broker)}`;
  } else if (activeTab === 0) {
    content = telegramMinimalContent(lang);
  } else {
    content = telegramMinimalContent(lang);
  }

  return html`<div class="manual-layout">${sidebarNav}<div class="manual-main">${content}</div></div>`;
}

/** The written guides for one person: own wording, and no lines that are only about colleagues, teams or managers. */
const soloGuide = (text) => require("../../lib/soloWording").soloPage(text)
  .replace(/your agency(&#39;|')s /gi, "your ").replace(/your agency (account|plan)/gi, "your $1").replace(/Agency Plan/g, "Plan")
  .replace(/سرية الشركة/g, "سرية بياناتك").replace(/باقة الشركة/g, "باقتك")
  .replace(/<(li|p|figcaption|h2|h3|h4|summary)\b[^>]*>(?:(?!<\/?\1\b)[\s\S])*?<\/\1>/g, (el) => (TEAM_WORDS.test(el.replace(/<[^>]+>/g, " ")) ? "" : el));

/** The signed-in reader, carrying whether theirs is a one-person account (this page is public, so no workspace is set up for it). */
async function reader(pool, req) {
  const b = req.session?.broker;
  if (!b?.agency_id) return b || null;
  const workspace = await require("../../lib/workspace").stateOf(pool, b.agency_id, { role: b.role }).catch(() => null);
  return workspace ? { ...b, workspace } : b;
}

function register(web, { page, assets, pool }) {
  web.get("/guide", async (req, res) => {
    const Manual = require("../manualPages");
    // The language link drops the query, so the page it was clicked on still counts.
    const fromApp = AppBare.fromApp(req);
    const known = (s) => Manual.BY_SLUG.has(s) || (s === "subscription" && !fromApp);
    const slug = typeof req.query.page === "string" && known(req.query.page) ? req.query.page : null;
    let activeTab = 6;
    const t = req.query.tab;
    if (t === "bot" || t === "0") activeTab = 0;
    else if (t === "questions" || t === "5") activeTab = 5;

    const p = slug ? Manual.BY_SLUG.get(slug) : null;
    const title = p ? (req.lang === "en" ? p.title_en : p.title_ar)
      : slug ? T(req.lang, ["الاشتراك والرصيد", "Subscription & credits"]) : T(req.lang, ["دليل سريع", "Quick guide"]);
    const who = await reader(pool, req);
    const part = slug || (activeTab === 5 ? "questions" : activeTab === 0 ? "bot" : "start");
    res.on("finish", () => {
      if (res.statusCode < 400 && !who?.view_of && !who?.test_real) {
        require("../../lib/usageLog").recordQuiet(pool, {
          agencyId: who?.agency_id || null,
          brokerId: who?.id || null,
          channel: fromApp ? "app" : "web",
          events: [{ event: "guide_view", ok: true, ms: null, meta: { part, role: who?.role || "guest" } }]
        });
      }
    });
    const trials = slug === "subscription" ? await openTrials(pool) : [];
    // The photo sort text shows only while the switch is on: the platform's, and the reader's agency's when signed in.
    const PhotoSort = require("../../services/photoSort");
    const flags = { photo_sort: who?.agency_id ? await PhotoSort.available(pool, who.agency_id) : await PhotoSort.platformOn(pool) };
    const body = html`<div class="guide-shell">${guidePage(req.lang, who, assets, activeTab, slug, { fromApp, trials, flags })}</div>`;
    // This page is public, so the request has not been marked yet: the menu around the guide needs it too.
    if (who?.workspace?.solo) req.session.solo = true;
    return page(req, res, {
      title,
      langSwitch: true,
      fromApp,
      // From the phone app: no menu, no plan banner and no link that could reach prices.
      ...(fromApp ? { broker: null, planBanner: null, appBare: true } : {}),
      body: who?.workspace?.solo ? raw(soloGuide(String(body))) : body
    });
  });
}

module.exports = { register, SECTIONS };
