// web/routes/legal.js — Public Privacy Policy (/privacy) and Terms of Service (/terms), Arabic or English (?lang=en).
// Both pages have the same language switch. Static text only: no data is read.
"use strict";

const Kit = require("../views/kit");

const { BRAND } = require("../../domain/brand");
const { publicSecurityHeaders } = require("../security");
const { html, layout, brandLink, brandStatic, themeToggle } = require("../html");
const { socialIcon } = require("../icons");

// DRAFT (26 Dec 2026): updated to strengthen B2B/founder protection, clarify agency-entered data boundaries,
// add assignment/transfer wording (Terms 21) and Law 151/2020 cross-border transfer wording, and replace specific
// infrastructure/vendor/region disclosures with functional categories. Needs counsel's review.
// DRAFT: the aggregated-statistics clauses (Terms 11, Privacy 12, added 19 Nov 2026) were drafted without a lawyer and need counsel's review (docs/analytics-plan.md).
// DRAFT (12 Dec 2026): the app-store clause (Terms 12) also needs counsel's review.
// 12 Dec 2026 (owner's facts): no company is formed yet, so both pages say WehdatHub is run by its founder as an individual
// (Privacy 2, Terms 1 and 22); Egyptian law governs (Terms 10, Privacy 1).
// TO CONFIRM with a lawyer: the operator wording and a postal address (none is given), the cross-border transfer
// wording under Egyptian Law 151/2020, and the deletion timings (Privacy 9).
const AppBare = require("../appBare");
const CONTACT = require("../../config").getConfig().supportEmail;
const SUPPORT_PHONE = require("../../config").getConfig().supportPhone;
const SUPPORT_PHONE_DISPLAY = "+20 150 559 6682";
const SUPPORT_WA_URL = `https://wa.me/${String(SUPPORT_PHONE).replace(/[^\d]/g, "")}`;
const T = (lang, pair) => pair[lang === "en" ? 1 : 0];

const TERMS = {
  path: "/terms",
  title: ["شروط الخدمة", "Terms of Service"],
  description: ["شروط استخدام وحدات هب: الاشتراك والدفع والحساب ومسؤوليات المستخدم.", "The terms for using Wehdat Hub: subscription, payment, your account and your responsibilities."],
  updated: ["آخر تحديث: ٣٠ ديسمبر ٢٠٢٦", "Last updated: 30 December 2026"],
  sections: [
    {
      h: ["١. قبول الشروط", "1. Acceptance of Terms"],
      ar: ["إنشاء حساب أو تسجيل الدخول أو استخدام «وحدات هب» (Wehdat Hub)، سواء عبر تطبيق الهاتف (أندرويد أو iOS) أو لوحة التحكم على الويب أو تطبيق تيليجرام المصغّر أو البوتات المرتبطة (مجتمعةً «المنصة»)، يعني موافقتك على هذه الشروط. تنطبق هذه الشروط على كل من الشركات العقارية والبروكرز المستقلين، وأي إشارة إلى «الشركة» أو «مساحة العمل» تشمل الجهتين. إذا كنت تسجل نيابةً عن شركة عقارية أو وساطة أو جهة اعتبارية، فإنك تُقر بأن لديك الصلاحية القانونية لإلزامها بهذه الشروط.", "المنصة للاستخدام التجاري والمهني فقط في مجال العقارات، وليست مخصصة للاستخدام الشخصي للمستهلكين."],
      en: ["By creating an account, accessing, or using the Wehdat Hub mobile app (Android or iOS), web dashboard, Telegram mini app, or linked bots (together, the \"Platform\"), you agree to these Terms. These Terms apply to both real estate agencies and solo brokers, and any reference to the \"Agency\" or \"Workspace\" covers both. If you register on behalf of a real estate agency, brokerage or other entity, you confirm that you have the legal authority to bind it to these Terms.", "The Platform is for commercial and professional real estate use only, and is not intended for personal consumer use."]
    },
    {
      h: ["٢. طبيعة الخدمة وإخلاء المسؤولية", "2. Description of the Service and Disclaimer"],
      ar: ["تقدم «وحدات هب» برمجيات للشركات العقارية والبروكرز المستقلين لإدارة مخزون الوحدات، وإدارة علاقات العملاء (CRM)، ومتابعة مراحل الصفقات، وأتمتة الرسائل.", "«وحدات هب» منصة تقنية فقط. ليست وسيطًا عقاريًا مرخصًا، ولا جهة تقييم أو ضمان، ولا طرفًا في أي صفقة عقارية. لا تتحقق المنصة من صحة أي عقار أو سعر أو ملكية أو اتفاق عمولة يتم عبرها، ولا تضمنها.", "لا نضمن نتائج تجارية: لا تضمن «وحدات هب» جودة العملاء المحتملين أو معدلات الاستجابة أو إتمام الصفقات أو تحقيق أي عوائد أو مبيعات.", "صفحات الوحدات المشاركة أو العامة: أي صفحة وحدة يشاركها بروكر أو شركة تعرض بيانات أعدّتها الشركة وتتحكم فيها وحدها، وليست من إعداد «وحدات هب»."],
      en: ["Wehdat Hub provides business software for real estate agencies and solo brokers to manage unit inventory, customer relationships (CRM), deal stages and message automation.", "Wehdat Hub is a technology provider only. It is not a licensed real estate broker, appraiser, escrow agent or party to any property transaction. It does not inspect, verify or guarantee any listing, price, ownership claim or commission agreement made through the Platform.", "No guarantee of commercial outcomes: Wehdat Hub does not guarantee lead quality, response rates, closed deals or any revenue or sales volume.", "Shared or public unit pages: any unit page shared by a broker or agency displays information authored and controlled solely by that Agency, not by Wehdat Hub."]
    },
    {
      h: ["٣. الحسابات والأمان", "3. Accounts and Security"],
      ar: ["التسجيل: يجب تقديم بيانات صحيحة ومحدثة عن الشركة أو البروكر المستقل وأرقام التواصل والمسؤولين (إن وجدوا).", "مسؤولية الحساب: تتحمل الشركة أو البروكر المستقل مسؤولية كل ما يتم عبر حسابه أو حسابات فريقه (المالك، المديرين، البروكرز).", "الاستخدام المصرح به: يُحظر مشاركة بيانات الدخول مع أطراف خارج الفريق، أو تجاوز صلاحيات الحساب.", "النزاعات الداخلية داخل الشركة: لا تتحمل «وحدات هب» مسؤولية أي نزاع بين مالك الشركة والمديرين والبروكرز الحاليين أو السابقين حول صلاحيات الوصول أو ملكية العملاء أو العمولات. في هذه الحالات تتبع المنصة تعليمات مالك الشركة المسجل."],
      en: ["Registration: you must provide accurate, current and complete details about the Agency or solo broker, contact numbers and administrators (if any).", "Account responsibility: each Agency or solo broker is responsible for all activity under its account or staff accounts (owners, managers, brokers).", "Authorised use: sharing sign-in details outside the authorised team, or bypassing access permissions, is prohibited.", "Internal agency disputes: Wehdat Hub is not responsible for disputes between an agency owner, managers and current or departing brokers over account access, lead ownership or commissions. In such cases the Platform follows the instructions of the registered agency owner."]
    },
    {
      h: ["٤. الوحدات ومحتوى الشركة", "4. Listings and Agency Content"],
      ar: ["ملكية المحتوى: تحتفظ الشركة بملكيتها الكاملة لمخزون الوحدات وقوائم العملاء وأرقام التواصل والصور وملاحظات الصفقات المرفوعة على المنصة («محتوى الشركة»).", "صحة المحتوى ومشروعية جمعه: الشركة وحدها مسؤولة عن طريقة حصولها على كل رقم هاتف وعميل محتمل وبيانات مالك ووحدة (سواء أُدخلت يدويًا أو استُوردت من ملفات أو محادثات أو رُبطت عبر نماذج إعلانات)، وعن امتلاكها الأساس القانوني والموافقة اللازمة لاستخدامها وعرضها. لا تتحقق «وحدات هب» من الموافقات أو الملكية.", "سرية العملاء: تعامل «وحدات هب» محتوى الشركة كبيانات سرية، ولا تبيع قوائم العملاء المحتملين ولا تشاركها مع مكاتب منافسة أو جهات غير مصرح لها."],
      en: ["Content ownership: the Agency keeps full ownership of its unit inventory, client lists, phone numbers, photos and deal notes uploaded to the Platform (\"Agency Content\").", "Content accuracy and lawful collection: the Agency alone is responsible for how it obtains every phone number, lead, owner contact and listing (whether entered manually, imported from spreadsheets or chats, or synced from ad forms), and for holding the required legal basis and consent to use and market them. Wehdat Hub does not verify consent or ownership.", "Client confidentiality: Wehdat Hub treats Agency Content as confidential and will not sell or disclose lead lists to competing brokerages or unauthorised third parties."]
    },
    {
      h: ["٥. قنوات الرسائل الخارجية", "5. Third-Party Messaging Channels"],
      ar: ["تتيح المنصة الربط مع خدمات طرف ثالث مثل Meta (واتساب للأعمال) وتيليجرام.", "يجب أن تلتزم الشركة بقوانين مكافحة الرسائل المزعجة وشروط الخدمة الخاصة بتلك الجهات. لا يجوز إرسال رسائل ترويجية غير مطلوبة، أو محتوى مسيء، أو رسائل غير قانونية.", "لا تتحمل «وحدات هب» مسؤولية أي حظر أو قيود أو عقوبات تفرضها Meta أو تيليجرام أو غيرهما على الشركة بسبب طريقة استخدامها لهذه القنوات."],
      en: ["The Platform integrates with third-party services including Meta (WhatsApp Cloud API) and Telegram.", "The Agency must comply with anti-spam laws and those providers' terms. It may not send unsolicited marketing, abusive content or illegal messages.", "Wehdat Hub is not liable for blocks, bans, rate limits or penalties imposed on the Agency by Meta, Telegram or other providers because of how the Agency uses those channels."]
    },
    {
      h: ["٦. الاشتراكات والفوترة وسياسة الاسترداد والإلغاء", "6. Subscriptions, Billing, Refunds and Cancellations"],
      ar: [
        "جميع المشتريات الرقمية والاشتراكات: تُفعَّل الاشتراكات وباقات الرصيد الإضافي وجميع الخدمات الرقمية المدفوعة فور تأكيد الدفع (عبر بوابة الدفع الإلكتروني: البطاقات البنكية، ميزة، Apple Pay، المحافظ الإلكترونية عند تفعيلها، أو كخيار بديل عبر إنستاباي أو التحويل البنكي). جميع المبالغ المدفوعة نهائية وغير قابلة للاسترداد بمجرد تفعيلها أو إتاحتها على الحساب، ولا يُقبل الاسترداد بسبب تغيير الرأي أو عدم الاستخدام أو انتهاء الحاجة للخدمة، إلا بالقدر الذي يفرضه القانون المصري الإلزامي فقط.",
        "الاستثناءات الوحيدة: يقتصر الاسترداد الكلي أو الجزئي، بعد التحقق والمراجعة من جانبنا، على: (أ) خصم مكرر تم تحصيله وتسويته فعليًا أكثر من مرة لنفس الطلب، أو خصم بمبلغ غير صحيح بسبب خطأ تقني مؤكد في الفوترة (أما الحجز المؤقت لمعاملة فاشلة فيُفك تلقائيًا من قِبل البنك ولا يُعد خصمًا فعليًا يستوجب الاسترداد)؛ أو (ب) عدم تفعيل الخدمة المدفوعة بالكامل نتيجة عطل تقني مؤكد من جانبنا يتعذّر حله خلال مدة معقولة. ولا تشمل هذه الاستثناءات الأعطال الناتجة عن الإنترنت أو جهاز المستخدم أو مزودي الطرف الثالث الخارجين عن سيطرتنا.",
        "الإلغاء وعدم التجديد: يمكنك إلغاء الاشتراك أو اختيار عدم تجديده في أي وقت من إعدادات الحساب؛ يوقف الإلغاء أي رسوم مستقبلية وتحتفظ بكامل صلاحية الوصول حتى نهاية المدة المدفوعة الحالية. الدفعات اليدوية عبر إنستاباي أو التحويل البنكي (المتاحة كخيار بديل) لا تتجدد تلقائيًا ولا يُخصم أي مبلغ دون تحويل جديد منك.",
        "طريقة الاسترداد ومدة المعالجة: تُعالج جميع المبالغ المستردة المعتمدة حصريًا إلى نفس وسيلة الدفع الأصلية المستخدمة في المعاملة (البطاقة البنكية، ميزة، Apple Pay، المحفظة الإلكترونية، أو نفس حساب إنستاباي/التحويل البنكي للدفعات اليدوية)، ولا يمكن معالجة أي طلب استرداد بعد مرور ٩٠ يومًا من تاريخ المعاملة الأصلية. لا يُسمح بالاسترداد النقدي مطلقًا. بمجرد الموافقة على الطلب، نبدأ إجراء الاسترداد خلال ٧ أيام عمل، وبحسب البنك أو مزود المحفظة الإلكترونية قد يستغرق ظهور المبلغ في حسابك من ٧ إلى ١٤ يوم عمل.",
        "كيفية طلب استرداد والنزاعات: لطلب استرداد أو الإبلاغ عن مشكلة في الفوترة، يُرجى التواصل معنا أولًا عبر " + CONTACT + " مع إرفاق رقم الهاتف أو البريد الإلكتروني المسجل في الحساب، ورقم المعاملة أو المرجع/الفاتورة، ووصف مختصر للمشكلة قبل فتح أي نزاع بنكي أو طلب استرداد عكسي (Chargeback). في حالة وجود نزاع بنكي أو اعتراض على عملية دفع، يحق لنا تقديم سجلات الحساب وتفعيل الاشتراك وعناوين IP وسجل الاستخدام إلى مزود الدفع كدليل على تسليم الخدمة.",
        "اشتراكات فريلانسر الشهرية الفردية المشتراة عبر Apple App Store أو Google Play تتجدد تلقائيًا ما لم يتم إلغاؤها قبل ٢٤ ساعة على الأقل من نهاية الفترة الحالية من إعدادات حساب المتجر الخاص بك. يُعرض السعر داخل التطبيق بعملة المتجر قبل تأكيد الشراء. تتولى Apple أو Google عمليات استرداد المبالغ ونزاعات الفوترة وفق سياساتهما. حذف حسابك في وحدات هب لا يُلغي تلقائيًا اشتراك App Store أو Google Play النشط؛ يُرجى إلغاؤه من إعدادات حساب المتجر لإيقاف الرسوم المستقبلية."
      ],
      en: [
        "All Digital Purchases and Subscriptions: all subscriptions, credit top-up packs, and other paid digital services are activated immediately upon payment confirmation (via our online payment gateway: credit/debit card, Meeza, Apple Pay, and mobile wallets when enabled, or as a backup option via InstaPay or bank transfer). All payments are final and non-refundable once activated or made available on your account. Refunds are not granted for change of mind, non-use, or partial use, except strictly to the extent required by mandatory Egyptian law.",
        "Limited Exceptions: subject to verification in our payment records, full or partial refunds apply only to: (a) a confirmed duplicate charge that was actually captured and settled more than once for the same order, or an incorrect amount charged due to a verified billing error (temporary bank holds for failed or timed-out attempts are released automatically by your bank and do not constitute a settled charge); or (b) complete failure to activate the paid service due to a verified technical issue solely on our side that cannot be resolved within a reasonable timeframe. These exceptions do not cover issues caused by the user's device, internet connection, or third-party providers outside our control.",
        "Cancellations: you may cancel or choose not to renew your plan at any time from your account settings. Cancellation stops future charges, and you retain full access to your plan until the end of your current paid period. Manual payments via InstaPay or bank transfer (available as a backup option) do not renew automatically, and nothing is charged unless you initiate a new transfer.",
        "Refund Method & Processing Time: all approved refunds are processed exclusively back to the original payment method used for the transaction (credit/debit card, Meeza, Apple Pay, mobile wallet, or the originating InstaPay/bank account for manual transfers), and cannot be processed more than 90 days after the original transaction date. Cash refunds are not permitted. Once approved, we initiate the refund within 7 business days; depending on your bank or wallet provider, it may take 7–14 business days to reflect in your account.",
        "How to Request a Refund and Disputes: to request a refund or report a billing issue, please contact us first at " + CONTACT + " with your registered account phone number or email, transaction/reference or invoice ID, and a brief description of the issue before opening any bank dispute or chargeback. In the event of a payment dispute or chargeback, we may share account logs, subscription activation records, IP addresses, and usage history with the payment provider as proof of service delivery.",
        "Individual Freelancer monthly subscriptions purchased through the Apple App Store or Google Play renew automatically unless cancelled at least 24 hours before the end of the current period in your store account settings. Pricing is displayed inside the app in your store's currency before confirmation. Refunds and billing disputes are handled directly by Apple or Google under their policies. Deleting your Wehdat Hub account does not automatically cancel an active App Store or Google Play subscription; cancel it in your store account settings to stop future charges."
      ]
    },
    {
      h: ["٧. الملكية الفكرية", "7. Intellectual Property"],
      ar: ["كل حقوق الملكية والعلامات التجارية والبرمجيات وتصميم الواجهات والخوارزميات والشعارات الخاصة بـ«وحدات هب» ملك حصري لها. يُمنح المستخدم ترخيصًا محدودًا وقابلًا للإلغاء وغير حصري لاستخدام المنصة في العمليات الداخلية للشركة أو عمل البروكر المستقل فقط."],
      en: ["All rights in Wehdat Hub's trademarks, software, interface designs, algorithms and logos belong exclusively to Wehdat Hub. Users receive a limited, revocable, non-exclusive licence to use the Platform for the Agency's or solo broker's real estate business only."]
    },
    {
      h: ["٨. توافر الخدمة وحدود المسؤولية", "8. Service Availability and Limitation of Liability"],
      ar: ["تُقدم المنصة «كما هي» و«حسب التوافر»، دون ضمان لعدم انقطاع الخدمة أو خلوها من الأخطاء.", "إلى أقصى حد يسمح به القانون، لا تتحمل «وحدات هب» مسؤولية الأضرار غير المباشرة أو فوات الربح أو الصفقات أو العمولات، ولا ما ينتج عن أخطاء في البيانات أو انقطاع الخدمة أو فقد البيانات أو الوصول غير المصرح به الناتج عن هجوم أو مزود خارجي أو تقصير المستخدم في حماية حسابه. وفي كل الأحوال لا تتجاوز مسؤوليتنا الإجمالية ما دفعته الشركة خلال الاثني عشر شهرًا السابقة للواقعة. ولا يسري هذا على الغش أو الخطأ الجسيم أو ما لا يجيز القانون استبعاده."],
      en: ["The Platform is provided \"as is\" and \"as available\", without warranty of uninterrupted service or error-free operation.", "To the extent the law allows, Wehdat Hub is not liable for indirect loss, lost profits, deals or commissions, or for loss from data errors, downtime, data loss or unauthorised access caused by an attack, an outside provider or the user's failure to protect their account. Our total liability never exceeds what the Agency paid in the 12 months before the event. This does not apply to fraud, gross negligence or anything the law does not allow us to exclude."]
    },
    {
      h: ["٩. إنهاء الاستخدام", "9. Termination"],
      ar: ["يحق لـ«وحدات هب» تعليق أو إغلاق أي حساب ينتهك هذه الشروط، أو يستخرج البيانات آليًا، أو يحاول اختراق الأنظمة، أو لا يسدد الرسوم المستحقة. عند الإنهاء، يحق للشركة طلب تصدير بياناتها وفق سياسة الخصوصية."],
      en: ["Wehdat Hub may suspend or close any account that breaches these Terms, scrapes data, attempts to breach the systems, or does not pay fees due. On termination, the Agency may request an export of its data as described in the Privacy Policy."]
    },
    {
      h: ["١٠. القانون والاختصاص القضائي", "10. Governing Law and Jurisdiction"],
      ar: ["تخضع هذه الشروط وتُفسَّر وفقًا لقوانين جمهورية مصر العربية، وتختص المحاكم المصرية في القاهرة وحدها بأي نزاع ينشأ عنها."],
      en: ["These Terms are governed by the laws of the Arab Republic of Egypt. The competent courts of Cairo have exclusive jurisdiction over any dispute arising from them."]
    },
    {
      h: ["١١. إحصاءات السوق المجمّعة", "11. Aggregated Market Statistics"],
      ar: ["تنشئ «وحدات هب» إحصاءات مجمّعة ومجهولة من النشاط داخل المنصة (الوحدات وأسعارها وعمليات البحث وأعداد العملاء والصفقات)، بلا أي بيانات شخصية وبلا ذكر لاسم أي شركة أو بروكر. لا نعرض رقمًا إلا إذا كان وراءه عدد كافٍ من الشركات والسجلات (حد أدنى للمجموعة).", "نستخدم هذه الإحصاءات لتحسين الخدمة ولتقديم تقارير السوق للشركات. تبقى بياناتك الخاصة سرّية عنك وحدك، ولا يراها غيرك إلا ضمن رقم مجمّع. لا نبيع البيانات الشخصية. بالاستمرار في استخدام المنصة توافق على هذا الاستخدام."],
      en: ["Wehdat Hub creates anonymised aggregate statistics from activity in the Platform (listings and their prices, searches, and counts of leads and deals), with no personal data and no agency or broker identity. We show a figure only when enough agencies and records stand behind it (a minimum group size).", "We use these statistics to improve the service and to offer market reports to agencies. Your own data stays private to you and is seen by others only inside an aggregate figure. We do not sell personal data. By continuing to use the Platform you accept this use."]
    },
    {
      h: ["١٢. متاجر التطبيقات", "12. App Stores"],
      ar: ["إذا نزّلت التطبيق من Google Play أو Apple App Store، فهذه الشروط اتفاق بينك وبين «وحدات هب» وحدها، وليست Google أو Apple طرفًا فيها ولا مسؤولة عن التطبيق أو صيانته أو دعمه أو أي مطالبة تخصه. تنطبق أيضًا شروط المتجر الذي نزّلت منه التطبيق، ولـApple والشركات التابعة لها حق تطبيق هذه الشروط فيما يخص نسخة iOS."],
      en: ["If you download the app from Google Play or the Apple App Store, these Terms are between you and Wehdat Hub only. Google and Apple are not parties to them and are not responsible for the app, its maintenance or support, or any claim about it. The store's own terms of use also apply, and Apple and its subsidiaries may enforce these Terms as they relate to the iOS app."]
    },
    {
      h: ["١٣. تعديل الشروط والخدمة والأسعار", "13. Changes to the Terms, Service and Prices"],
      ar: ["يحق لـ«وحدات هب» تعديل هذه الشروط أو سياسة الخصوصية أو الخدمة أو الأسعار في أي وقت ودون إشعار مسبق، ويسري التعديل من تاريخ نشره. استمرارك في الاستخدام يعني قبوله. لا يتغير سعر مدة مدفوعة أو سعر مثبت قبل انتهائه."],
      en: ["Wehdat Hub may change these Terms, the Privacy Policy, the service or prices at any time without prior notice. Changes apply once published. Continued use means you accept them. The price of a paid period, or a locked price, does not change before it ends."]
    },
    {
      h: ["١٤. الحوادث الأمنية", "14. Security Incidents"],
      ar: ["نطبّق إجراءات حماية معقولة، لكن لا يوجد نظام آمن تمامًا ولا نضمن ذلك. إذا وقع اختراق يمس بياناتك الشخصية نُبلغ الجهة المختصة ونُخطرك وفق القانون. وعليك إبلاغنا فورًا بأي استخدام مشبوه لحسابك."],
      en: ["We apply reasonable safeguards, but no system is fully secure and we do not guarantee it. If a breach affects your personal data we will notify the authority and you as the law requires. Tell us at once about any suspicious use of your account."]
    },
    {
      h: ["١٥. دقة البيانات والذكاء الاصطناعي", "15. Accuracy and AI"],
      ar: ["الأسعار والمساحات وخطط السداد ونتائج البحث والمطابقة ومخرجات الذكاء الاصطناعي والاستيراد قد تحتوي على أخطاء. راجعها وتأكد منها من المالك أو المطور قبل عرضها أو الاعتماد عليها. القرار والمسؤولية على المستخدم."],
      en: ["Prices, areas, payment plans, search and matching results, AI output and imports may contain errors. Check them with the owner or developer before quoting or relying on them. The decision and responsibility are the user's."]
    },
    {
      h: ["١٦. الاستخدام المقبول", "16. Acceptable Use"],
      ar: ["يُحظر: رفع أرقام أو بيانات حُصل عليها دون وجه حق؛ الاتصال أو المراسلة التسويقية دون موافقة أو دون وسيلة لإلغائها؛ عرض وحدات وهمية أو دون تفويض؛ رفع بيانات حساسة لا يتطلبها العمل (مثل صور البطاقات أو الصحة)؛ نسخ المنصة أو استخراج بياناتها آليًا أو هندستها عكسيًا أو إعادة بيعها؛ أو أي استخدام مخالف للقانون. يحق لنا إيقاف الحساب فورًا عند المخالفة."],
      en: ["You may not: upload numbers or data obtained unlawfully; call or message for marketing without consent or an opt-out; list fake units or units you are not authorised to market; upload sensitive data the work does not need (such as ID card images or health data); copy, scrape, reverse engineer or resell the Platform; or break the law. We may suspend an account at once for a breach."]
    },
    {
      h: ["١٧. التعويض", "17. Indemnity"],
      ar: ["تلتزم الشركة بتعويض «وحدات هب» ومؤسسها عن أي مطالبة أو غرامة أو تكلفة تنتج عن محتواها، أو عن تواصلها مع العملاء والملاك، أو عن مخالفتها لهذه الشروط أو القانون."],
      en: ["The Agency will compensate Wehdat Hub and its founder for any claim, fine or cost arising from its content, its contact with clients and owners, or its breach of these Terms or the law."]
    },
    {
      h: ["١٨. المعالجة نيابة عن الشركة أو البروكر المستقل", "18. Processing on Behalf of the Agency or Freelancer Broker"],
      ar: ["الشركة أو البروكر المستقل هو المتحكم في بيانات عملائه وملاكه، ويُقر بأن لديه موافقتهم وأساسًا قانونيًا لمعالجتها ونقلها خارج مصر وفقًا لقانون حماية البيانات الشخصية المصري رقم ١٥١ لسنة ٢٠٢٠ ولائحته التنفيذية. تعالج «وحدات هب» هذه البيانات لتقديم الخدمة فقط ووفق تعليمات الشركة أو البروكر، وتستعين بمزودي الخدمة الموضحين في سياسة الخصوصية، وتُبلغه دون تأخير بأي اختراق يمس بياناته، وتساعده في طلبات أصحاب البيانات.", "طلبات المشترين والعملاء والملاك: يجب على أي مشتري أو عميل محتمل أو مالك عقار أُدخلت بياناته بواسطة شركة أو بروكر أن يوجّه طلبات الاطلاع أو التصحيح أو الحذف أو أي شكاوى تتعلق بالإعلانات أو البيانات إلى الشركة أو البروكر الذي أدخلها مباشرةً، وتساعده «وحدات هب» بصفتها معالجًا تقنيًا."],
      en: ["The Agency or solo broker is the controller of its clients' and owners' data and confirms it has their consent and a legal basis to process it and transfer it outside Egypt under Egyptian Personal Data Protection Law No. 151 of 2020 and its executive regulations. Wehdat Hub processes it only to provide the service and on the Agency's or solo broker's instructions, uses the categories of providers described in the Privacy Policy, notifies them without undue delay about a breach affecting their data, and helps with data subjects' requests.", "Buyer, lead and owner requests: buyers, prospective leads and property owners whose details were entered by an Agency or solo broker must direct any access, correction, deletion or listing complaints directly to that Agency or solo broker. Wehdat Hub assists them solely as their technical processor."]
    },
    {
      h: ["١٩. بعد انتهاء الاشتراك", "19. After a Subscription Ends"],
      ar: ["بعد انتهاء الاشتراك تبقى بياناتك متاحة للتصدير وفق مراحل المهلة المعلنة. ونحذفها خلال ٣٠ يومًا من طلب الحذف. نوصي بالاحتفاظ بنسخة خاصة بك."],
      en: ["After a subscription ends, your data stays available to export through the published grace stages. We delete it within 30 days of a deletion request. Keep your own copy too."]
    },
    {
      h: ["٢٠. أحداث خارجة عن الإرادة ولغة الشروط", "20. Events Outside Our Control and Language"],
      ar: ["لا نُسأل عن تأخير أو توقف بسبب خارج عن إرادتنا، مثل انقطاع الإنترنت أو الكهرباء أو تعطل مزود خارجي أو قرار حكومي أو هجوم إلكتروني رغم الاحتياطات المعقولة. وعند اختلاف النسختين تسود العربية."],
      en: ["We are not responsible for delay or downtime beyond our control, such as internet or power cuts, an outside provider's failure, a government order or a cyber attack despite reasonable safeguards. If the two versions differ, the Arabic one applies."]
    },
    {
      h: ["٢١. نقل الاتفاقية والتنازل", "21. Assignment and Transfer"],
      ar: ["يجوز لـ«وحدات هب» نقل هذه الاتفاقية وجميع الحقوق والالتزامات الناشئة عنها، أو التنازل عنها، إلى شركة تُؤسَّس حديثًا أو جهة تابعة أو خلف قانوني، وذلك عند تحديث هذه الشروط أو إخطار أصحاب الحسابات. ويُعد استمرارك في استخدام المنصة قبولًا لهذا النقل."],
      en: ["Wehdat Hub may transfer or assign this agreement, and all rights and obligations under it, to a newly formed company, affiliate or successor entity upon updating these Terms or notifying account holders. Continued use of the Platform confirms your acceptance of the transfer."]
    },
    {
      h: ["٢٢. التواصل", "22. Contact"],
      ar: ["للاستفسارات القانونية والتعاقدية وإشعارات الخدمة: " + CONTACT + "."],
      en: ["For legal questions, contract clarifications and service notices: " + CONTACT + "."]
    }
  ]
};

const PRIVACY = {
  path: "/privacy",
  title: ["سياسة الخصوصية", "Privacy Policy"],
  description: ["وحدات هب بتجمع إيه من بياناتك، بتستخدمها إزاي، وإزاي تمسحها.", "What data Wehdat Hub collects, how it is used and how to delete it."],
  updated: ["تاريخ السريان: ٣٠ ديسمبر ٢٠٢٦", "Effective date: 30 December 2026"],
  sections: [
    {
      h: ["١. المقدمة ونطاق التطبيق", "1. Introduction and Scope"],
      ar: ["«وحدات هب» منصة سحابية لإدارة علاقات العملاء وإدارة مخزون الوحدات وأدوات الأتمتة للشركات والبروكرز العقاريين في مصر.", "توضح هذه السياسة كيف نجمع البيانات ونعالجها ونحميها عند استخدام تطبيق الهاتف (أندرويد وiOS) ولوحة التحكم على الويب وتطبيق تيليجرام المصغّر وبوتات تيليجرام وواتساب المرتبطة («المنصة»).", "تخضع هذه السياسة لقوانين جمهورية مصر العربية، ومنها قانون حماية البيانات الشخصية رقم ١٥١ لسنة ٢٠٢٠."],
      en: ["Wehdat Hub is a cloud CRM, unit inventory and automation platform for real estate agencies, brokers and consultants in Egypt.", "This Privacy Policy explains how we collect, process and protect information when you use the mobile app (Android and iOS), the web dashboard, the Telegram mini app and the linked Telegram and WhatsApp bots (together, the \"Platform\").", "This policy is governed by the laws of the Arab Republic of Egypt, including the Personal Data Protection Law No. 151 of 2020."]
    },
    {
      h: ["٢. المتحكم والمعالج", "2. Controller and Processor"],
      ar: ["في هذه السياسة، نقصد بـ«مساحة العمل» (أو «العميل») أي شركة عقارية أو بروكر مستقل يستخدم «وحدات هب».", "«وحدات هب» متحكم في بيانات حسابات المستخدمين المسجّلين (سواء بروكر مستقل أو فريق شركة من ملاك ومديرين وبروكرز) لإدارة الاشتراكات وحماية الحسابات وتقديم الدعم.", "عندما ترفع مساحة العمل بيانات العملاء وأرقام المشترين المحتملين وتفاصيل الوحدات وأرقام الملاك («محتوى مساحة العمل»)، تظل الشركة أو البروكر المستقل هو المتحكم في هذه البيانات، وتعالجها «وحدات هب» لتشغيل الخدمة وفق تعليماته فقط. وتتحمّل مساحة العمل مسؤولية الحصول على الموافقات اللازمة من الملاك والعملاء.", "المشترون والعملاء والملاك لا يرسلون بياناتهم مباشرةً إلى «وحدات هب»؛ الشركة أو البروكر هو الذي يجمعها ويدخلها. لذلك يجب توجيه أي طلبات أو شكاوى تخص تلك البيانات إلى الشركة أو البروكر الذي أضافها."],
      en: ["In this policy, \"Workspace\" (or \"Customer\") means any real estate agency or solo broker using Wehdat Hub.", "Wehdat Hub is the controller of the account data of registered users (whether a solo broker or an agency team of owners, managers and brokers), used to manage subscriptions, keep accounts secure and provide support.", "When a Workspace uploads client records, prospective buyers' details, unit listings and owner contact details (\"Workspace Content\"), the agency or solo broker remains the controller of that data. Wehdat Hub processes it only to operate the service on their instructions. The Workspace is responsible for obtaining the consents required from owners and clients.", "Buyers, leads and property owners do not submit their data directly to Wehdat Hub; the agency or broker collects and enters it. Any requests or complaints about that data should therefore be directed to the agency or broker that added it."]
    },
    {
      h: ["٣. البيانات التي نجمعها", "3. Information We Collect"],
      ar: ["بيانات الحساب: الاسم الكامل، البريد الإلكتروني للعمل، رقم الهاتف، معرّف حساب تيليجرام، الشركة (إن وجدت)، والدور (مالك، مدير، قائد فريق، بروكر).", "الوحدات والملاك: مواصفات الوحدات والصور وخطط السداد والأسعار وأرقام الملاك التي يدخلها البروكر أو فريق الشركة.", "العملاء وإدارة العلاقات: أسماء المشترين المحتملين وأرقامهم وميزانياتهم ومتطلباتهم وحالة الصفقات، وتأتي عن طريق الإدخال المباشر أو ملفات إكسل وCSV أو تصدير محادثات واتساب أو نماذج إعلانات منصات التواصل أو أدوات الأتمتة.", "الرسائل الصوتية والنصوص: الرسائل المرسلة عبر بوت تيليجرام أو التطبيق لتحويلها تلقائيًا إلى بيانات منظمة.", "بيانات الجهاز والتشخيص: طراز الجهاز، وإصدار نظام التشغيل (أندرويد أو iOS)، ورموز الإشعارات، وعنوان IP، وتقارير الأعطال، وبيانات استخدام المميزات.", "أذونات الجهاز: الكاميرا ومكتبة الصور لإرفاق صور الوحدات، والميكروفون للرسائل الصوتية وميزة «اسأل»، وFace ID أو بصمة الجهاز لتسجيل الدخول بمفاتيح المرور. نستخدم كل إذن فقط عندما تطلب الميزة المرتبطة به. يتم التحقق بالبصمة أو الوجه على جهازك، ولا نستلم بيانات بيومترية.", "الموقع: يُجمع فقط عندما تشاركه بنفسك أثناء استخدام التطبيق، مثل تحديد نقطة لقاء أو موقع وحدة على الخريطة. لا نتتبع الموقع في الخلفية."],
      en: ["Account details: full name, work email, phone number, Telegram user ID, agency (if applicable) and role (owner, manager, team lead, broker).", "Units and owners: unit details, photos, payment plans, prices and owner contact details entered by you or your team.", "Clients and CRM: prospective buyers' names, phone numbers, budgets, requirements and deal stages, entered directly, imported from Excel or CSV files, WhatsApp chat exports, social media lead forms or automation tools.", "Voice notes and text: messages sent through the Telegram bot or the app, converted automatically into structured records.", "Device and diagnostics: device model, OS version (Android or iOS), notification tokens, IP address, crash reports and feature usage.", "Device permissions: camera and photo library to attach unit photos, microphone for voice notes and the Ask feature, and Face ID or fingerprint to sign in with passkeys. Each is used only when you use the feature that needs it. Face and fingerprint checks happen on your device; we never receive biometric data.", "Location: collected only when you share it yourself while using the app, for example to set a meeting point or place a unit on the map. We do not track location in the background."]
    },
    {
      h: ["٤. كيف نستخدم البيانات", "4. How We Use the Data"],
      ar: ["عرض المخزون وتصفيته ومطابقة متطلبات المشترين بالوحدات المتاحة، وتتبع الصفقات.", "معالجة الرسائل والتسجيلات الصوتية وتنظيم بطاقات العملاء والوحدات.", "إرسال الإشعارات الضرورية والتنبيهات الأمنية وتحديثات النظام.", "إدارة الدخول ومراجعة أعمال الفريق حسب الصلاحيات.", "إصلاح الأخطاء ومراقبة الأداء وحماية الأمان.", "لا نبيع البيانات ولا نؤجرها ولا نتاجر بها، ولا نعرض إعلانات موجهة."],
      en: ["Providing inventory filters, matching buyers to available units and tracking deals.", "Processing messages and voice notes and organising client and unit cards.", "Sending essential notifications, security alerts and system updates.", "Managing sign-in and auditing team actions according to role permissions.", "Fixing errors, monitoring performance and keeping the service secure.", "We do not sell, rent or trade personal or property data, and we do not show targeted ads."]
    },
    {
      h: ["٥. الذكاء الاصطناعي", "5. Artificial Intelligence"],
      ar: ["تستعين المنصة بمزودي خدمات معالجة ذكاء اصطناعي موثوقين من أطراف خارجية لتحويل النصوص والرسائل الصوتية إلى مسودات منظمة لبطاقات العملاء والوحدات. قد تتم هذه المعالجة خارج مصر، وتتم وفق شروط تجارية لا تسمح باستخدام بيانات الشركة لتدريب نماذجهم.", "تبقى كل بيانات يستخرجها الذكاء الاصطناعي مسودة يراجعها البروكر ويوافق عليها قبل حفظها نهائيًا."],
      en: ["The Platform uses reputable third-party AI processing providers to turn text and voice notes into structured draft records for clients and units. This processing may occur outside Egypt, under commercial terms that do not allow Agency data to be used to train their models.", "Everything the AI extracts stays a draft that the broker reviews and approves before it is saved."]
    },
    {
      h: ["٦. مزودو الخدمة", "6. Service Providers"],
      ar: ["نشارك البيانات فقط مع فئات مزودي الخدمة اللازمة لتشغيل المنصة:", "مزودو الاستضافة السحابية وقواعد البيانات: لتشغيل المنصة وتخزين بياناتها.", "مزودو التخزين السحابي للملفات والنسخ الاحتياطية: لحفظ الصور والملفات وملفات الخريطة والنسخ الاحتياطية.", "مزودو الخرائط وعرض المواقع: لعرض الخريطة وتحديد مواقع المشروعات.", "مزودو معالجة الذكاء الاصطناعي: لتحويل النصوص والرسائل الصوتية إلى مسودات منظمة (انظر القسم ٥).", "مزودو الإشعارات وتقارير الأعطال والتشخيص: لإرسال التنبيهات، ومراقبة الأعطال، وتحسين الأداء.", "قياس تنزيل التطبيق والتسجيل: يرسل تطبيق الهاتف أحداث تثبيت التطبيق وفتحه وإتمام التسجيل، مع بيانات الجهاز والتطبيق (مثل عنوان IP)، لقياس إعلاناتنا. لا نرسل اسمك ولا رقم هاتفك ولا بريدك، ولا يجمع التطبيق معرّف الإعلانات.", "قنوات الرسائل والأتمتة الاختيارية: مثل واتساب وتيليجرام ونماذج الإعلانات على منصات التواصل أو أدوات الأتمتة، وذلك فقط إذا اختارت الشركة ربطها أو تفعيلها.", "متاجر التطبيقات: Google Play وApple App Store لتنزيل التطبيق وتحديثه، وفق سياسات الخصوصية الخاصة بهما.", "مزودو إدارة الاشتراكات داخل التطبيق: للتحقق من اشتراكات متاجر التطبيقات وإدارة حالتها، دون استلام بيانات بطاقتك البنكية (تعالج Apple أو Google الدفع مباشرةً).", "مزودو خدمات الدفع الإلكتروني ومعالجة المدفوعات: عند الدفع الإلكتروني عبر المنصة، فإن استخدامك لخدمة الدفع يُعد موافقةً منك على نقل بياناتك الشخصية وبيانات المعاملة اللازمة إلى مزودي خدمات الدفع والشركات التابعة لهم، والسماح لهم بمعالجتها لتنفيذ الدفع ومنع الاحتيال ومعالجة الاستردادات والنزاعات والالتزامات القانونية، وقد تتم هذه المعالجة داخل جمهورية مصر العربية وخارجها."],
      en: ["We share data only with categories of service providers required to operate the Platform:", "Cloud hosting and database providers: to run the Platform and store its data.", "Cloud file storage and backup providers: to store photos, files, map assets and backups.", "Mapping and location display providers: to show the map and place projects on it.", "AI processing providers: to turn text and voice notes into structured drafts (see section 5).", "Notification, crash reporting and diagnostics providers: to deliver alerts, track crashes and monitor performance.", "App install and sign-up measurement: the mobile app sends app install, app open and sign-up completed events, with device and app information (such as IP address), to measure our ads. We do not send your name, phone number or email, and the app does not collect the advertising ID.", "Optional third-party messaging and automation channels: such as WhatsApp, Telegram, social media lead forms or automation tools, only if the Agency chooses to connect or enable them.", "App stores: Google Play and the Apple App Store, to download and update the app, under their own privacy policies.", "In-app subscription management providers: to verify and manage app store subscription status, without receiving your payment card details (Apple or Google process payments directly).", "Online payment service providers and processors: when you pay online through the Platform, you consent to us transferring your relevant personal and transaction data to our payment service providers and their affiliates, allowing them to process that data to complete payments, prevent fraud, handle refunds and disputes, and meet legal obligations, and to such processing taking place both inside and outside the Arab Republic of Egypt."]
    },
    {
      h: ["٧. الأمان ونقل البيانات عبر الحدود", "7. Security and Cross-Border Data Transfer"],
      ar: ["التشفير: نستخدم HTTPS/TLS لكل البيانات المنقولة. لا نحفظ كلمات المرور كنص عادي، ويعتمد الدخول على رموز التحقق لمرة واحدة ومفاتيح المرور الآمنة حيث تكون مفعّلة. أرقام الهواتف المستخدمة للمطابقة تُحفظ كبصمات مشفّرة.", "نقل البيانات عبر الحدود: قد تُحفظ البيانات وتُعالج خارج جمهورية مصر العربية لدى مزودي بنية تحتية وخدمات موثوقين يخضعون لضوابط حماية تقنية وتنظيمية مناسبة. ووفقًا لقانون حماية البيانات الشخصية المصري رقم ١٥١ لسنة ٢٠٢٠ ولائحته التنفيذية، فإن استخدامك للمنصة يُعد موافقةً على نقل البيانات ومعالجتها خارج مصر، كما تُقر الشركة بأنها حصلت على الموافقات اللازمة من عملائها وملاكها لهذا الغرض.", "لا يوجد نظام آمن تمامًا ولا نضمن ذلك. إذا وقع اختراق يمس بياناتك الشخصية نُبلغ الجهة المختصة ونُخطرك وفق القانون."],
      en: ["Encryption: all data in transit uses HTTPS/TLS. Passwords are never stored in plain text; sign-in relies on one-time codes and passkeys where enabled. Phone numbers used for matching are stored as keyed hashes.", "Cross-border data transfer: data may be stored and processed outside the Arab Republic of Egypt by reputable infrastructure and service providers under appropriate technical and organisational safeguards. Under Egyptian Personal Data Protection Law No. 151 of 2020 and its executive regulations, by using the Platform you consent to such cross-border transfer and processing, and the Agency confirms that it has obtained any required consents from its clients and owners.", "No system is fully secure and we do not guarantee it. If a breach affects your personal data we will notify the authority and you as the law requires."]
    },
    {
      h: ["٨. مدة الاحتفاظ", "8. Retention"],
      ar: ["الحسابات: تُحفظ البيانات طالما الحساب قائمًا، بما في ذلك بعد انتهاء الاشتراك حتى تطلب حذفها.", "سجلات النظام: تُحفظ سجلات النشاط وتقارير الأعطال لفترة تشغيلية محدودة ثم تُحذف تلقائيًا.", "النسخ الاحتياطية: نحتفظ بنسخ احتياطية آلية منتظمة لفترة دورية محدودة قبل حذفها تلقائيًا.", "الحذف: عند طلب الحذف تُحذف بيانات الحساب ومحتوى الشركة خلال ٣٠ يومًا، إلا ما يفرضه القانون من حفظ للسجلات المالية أو الضريبية."],
      en: ["Accounts: data is kept while the account exists, including after a subscription ends, until you ask us to delete it.", "System logs: activity logs and crash reports are retained for a limited operational period and deleted automatically.", "Backups: regular automated backups are kept for a limited rolling period before automatic deletion.", "Deletion: when you ask us to delete, account data and Agency Content are deleted within 30 days, except records the law requires us to keep for tax or accounting."]
    },
    {
      h: ["٩. حذف الحساب والبيانات", "9. Deleting Your Account and Data"],
      ar: ["يحق لأي مستخدم أو شركة طلب الحذف النهائي للحساب وكل البيانات المرتبطة به، دون الحاجة إلى فتح التطبيق أو إعادة تثبيته.", "طريقة الطلب: من التطبيق (أندرويد أو iOS): الإعدادات ← إعدادات التطبيق ← «حذف الحساب». من لوحة التحكم على الويب: سجّل الدخول ← الإعدادات ← «حذف الحساب». أو افتح صفحة «حذف الحساب» العامة من الزر أدناه، وفيها الخطوات وما يُحذف وما يبقى.", "أو أرسل بريدًا إلى " + CONTACT + " من البريد المسجل في حسابك، بعنوان «طلب حذف الحساب - وحدات هب»، واذكر اسمك ورقم الهاتف المسجل واسم الشركة (إن وجدت).", "المدة: عند الحذف من التطبيق أو الموقع يُغلق حسابك فورًا ويُسجَّل خروجك من كل الأجهزة. نحذف بيانات الحساب ومعرّفات الأجهزة خلال ٣٠ يومًا، ويظهر لك تأكيد الطلب على الشاشة. إذا كنت تعمل بمفردك تُحذف كل بياناتك معه خلال المدة نفسها. إذا كنت مالك شركة فيها فريق تؤكد الطلب بكود نرسله لك، دون مكالمة، ثم نحذف كل بيانات الشركة خلال ٣٠ يومًا. تختفي البيانات المحذوفة من النسخ الاحتياطية ضمن دورة الاحتفاظ المعتادة لدينا.", "محتوى الشركة: الوحدات وقوائم العملاء المملوكة للشركة تبقى تحت إدارة مالك الشركة، ولا تُحذف إلا إذا طلب مالك الشركة حذف المؤسسة كاملة."],
      en: ["Any user or agency may request permanent deletion of their account and all personal data linked to it, without needing to open or reinstall the app.", "How to request: in the app (Android or iOS), go to Settings → App settings → \"Delete account\". On the web dashboard, sign in and go to Settings → \"Delete account\". Or open the public \"Delete account\" page with the button below, which shows the steps and what is deleted and kept.", "Or email " + CONTACT + " from the address on your account with the subject \"Account Deletion Request - Wehdat Hub\", and include your full name, the registered phone number and the agency name (if applicable).", "Timing: when you delete from the app or the website, your account is closed at once and you are signed out on every device. We delete the account data and device tokens within 30 days, and the screen confirms your request. If you work on your own, all your data is deleted with it in the same period. If you own an agency with a team, you confirm with a code we send you, with no call needed, and we then delete all the agency's data within 30 days. Deleted data leaves our backups within our regular backup retention cycle.", "Agency content: units and client lists owned by the Agency stay under the Agency owner's control, and are removed only if the Agency owner asks for the whole organisation to be deleted."]
    },
    {
      h: ["١٠. حقوقك", "10. Your Rights"],
      ar: ["أصحاب حسابات «وحدات هب» (ملاك الشركات والمديرون والبروكرز): وفقًا لقانون حماية البيانات الشخصية المصري رقم ١٥١ لسنة ٢٠٢٠، يحق لك الاطلاع على بيانات حسابك الشخصية والحصول على نسخة منها، وتصحيح البيانات غير الدقيقة، وتصدير بياناتك، وسحب موافقتك وطلب المحو، والاعتراض على المعالجة، وأن نُخطرك بأي اختراق يمس بياناتك.", "لممارسة هذه الحقوق أرسل طلبك إلى " + CONTACT + "، ونرد خلال المهل التي يحددها القانون المصري المعمول به دون رسوم.", "المشترون والعملاء المحتملون وملاك العقارات: إذا أضافت شركة عقارية أو بروكر بياناتك على المنصة، فتلك الشركة هي المتحكم فيها؛ يرجى توجيه طلبات الاطلاع أو التصحيح أو الحذف أو الشكاوى إلى تلك الشركة مباشرةً، وسنساعدها بصفتنا معالجًا تقنيًا."],
      en: ["Wehdat Hub account holders (agency owners, managers and brokers): under Egyptian Personal Data Protection Law No. 151 of 2020, you have the right to see your personal account data and get a copy, correct inaccurate data, export your data, withdraw consent and request deletion, object to processing, and be told of a breach affecting your data.", "To exercise these rights, write to " + CONTACT + ". We reply within the timeframes required by applicable Egyptian law at no charge.", "Buyers, leads and property owners: if a real estate agency or broker entered your details on the Platform, that Agency is the controller of your data. Please direct any access, correction, deletion requests or complaints to that Agency directly, and we will assist them as their technical processor."]
    },
    {
      h: ["١١. الأطفال", "11. Children"],
      ar: ["«وحدات هب» موجهة للمهنيين من سن ١٨ عامًا فأكثر. لا نجمع عن قصد بيانات من الأطفال."],
      en: ["Wehdat Hub is for professionals aged 18 and over. We do not knowingly collect data from children."]
    },
    {
      h: ["١٢. الإحصاءات المجمّعة", "12. Aggregated Statistics"],
      ar: ["نُنشئ إحصاءات مجمّعة ومجهولة من نشاط المنصة (أعداد وأسعار الوحدات، وعمليات البحث، وأعداد العملاء والصفقات) من غير أي بيانات شخصية ومن غير هوية الشركة أو البروكر، ولا نعرض أي رقم إلا إذا كان وراءه عدد كافٍ من الشركات والسجلات. لا نحفظ في هذه الإحصاءات الأسماء ولا أرقام الهواتف ولا نصوص البحث ولا الملاحظات.", "نستخدمها لتحسين الخدمة ولتقديم تقارير السوق. بيانات كل حساب تبقى خاصة به، ولا نبيع بيانات شخصية. للاستفسار عن ذلك: " + CONTACT + "."],
      en: ["We create anonymised aggregate statistics from activity in the Platform (numbers and prices of units, searches, and counts of leads and deals) with no personal data and no agency or broker identity, and we show a figure only when enough agencies and records stand behind it. These statistics never hold names, phone numbers, search text or notes.", "We use them to improve the service and to offer market reports. Each workspace's own data stays private to it, and we do not sell personal data. Questions about this: " + CONTACT + "."]
    },
    {
      h: ["١٣. التعديلات", "13. Changes"],
      ar: ["يحق لنا تعديل هذه السياسة في أي وقت ودون إشعار مسبق، ويسري التعديل من تاريخ نشره في هذه الصفحة. استمرارك في الاستخدام يعني قبوله."],
      en: ["We may change this policy at any time without prior notice. Changes apply once published on this page. Continued use means you accept them."]
    }
  ]
};

const OPERATOR_NOTE = [
  "الجهة المشغّلة: يُدار «وحدات هب» حاليًا بواسطة مؤسسه بصفته الشخصية من جمهورية مصر العربية، وسيتم تحديث هذه الصفحة وإخطار أصحاب الحسابات فور تأسيس الشركة رسميًا.",
  "Operator: Wehdat Hub is currently run by its founder as an individual from the Arab Republic of Egypt. We will update this page and notify account holders once a company is formally established."
];

const DELETE_SUBJECT = { ar: "طلب حذف الحساب - وحدات هب", en: "Account Deletion Request - Wehdat Hub" };

function pageBody(doc, lang, other, { fromApp = false, assets } = {}) {
  const base = doc.path;
  const appQ = fromApp ? "&app=1" : "";
  const sections = doc.sections.map(
    (s) => html`<section><h2>${T(lang, s.h)}</h2>${(lang === "en" ? s.en : s.ar).map((p) => html`<p>${p}</p>`)}${
      doc === PRIVACY && s === PRIVACY.sections[8]
        ? html`<p>${Kit.button({ href: `/delete-account?lang=${lang}${appQ}`, icon: "trash", label: T(lang, ["حذف الحساب", "Delete account"]), attrs: { "data-delete-account-link": "" } })} <a href="mailto:${CONTACT}?subject=${encodeURIComponent(DELETE_SUBJECT[lang])}">${T(lang, ["أو اطلب بالبريد", "Or ask by email"])}</a></p>`
        : doc === TERMS && s === TERMS.sections[21]
          ? html`<p><a href="${SUPPORT_WA_URL}" target="_blank" rel="noopener noreferrer" dir="ltr">${SUPPORT_PHONE_DISPLAY}</a> (${T(lang, ["واتساب فقط، بدون مكالمات", "WhatsApp only, no calls"])})</p>`
          : ""
    }</section>`
  );
  return html`<nav class="top lp-top">${fromApp ? brandStatic(lang) : brandLink(`/?lang=${lang}`, lang, { label: true })}<a class="logout" href="${base}?lang=${other}${appQ}" data-lang-switch hreflang="${other}">${other === "en" ? "English" : "العربية"}</a>${themeToggle(lang)}${fromApp ? "" : Kit.button({ href: "/app/", label: T(lang, ["دخول", "Sign in"]), size: "sm" })}</nav>
<article class="ui-card stack privacy reading-page">
  ${Kit.pageHeading({ title: T(lang, doc.title) })}
  <p class="muted">${T(lang, doc.updated)}</p>
  ${sections}
  <p class="muted">${T(lang, OPERATOR_NOTE)}</p>
</article>
<footer class="lp-foot">
  <div class="lp-foot-brand">
    ${fromApp ? brandStatic(lang) : brandLink(`/?lang=${lang}`, lang, { label: true })}
    <a href="mailto:${CONTACT}">${CONTACT}</a>
  </div>
  <nav class="lp-foot-links" aria-label="${T(lang, ["روابط الصفحة", "Footer links"])}">
    ${fromApp ? "" : html`<a href="/?lang=${lang}">${T(lang, ["الرئيسية", "Home"])}</a>`}
    <a href="/privacy?lang=${lang}${appQ}">${T(lang, ["سياسة الخصوصية", "Privacy Policy"])}</a>
    <a href="/terms?lang=${lang}${appQ}">${T(lang, ["شروط الخدمة", "Terms of Service"])}</a>
  </nav>
  <nav class="lp-foot-social" aria-label="${T(lang, ["تابعنا", "Follow us"])}">
    ${BRAND.social.map((s) => html`<a href="${s.url}" target="_blank" rel="noopener noreferrer" aria-label="${s.name}" title="${s.name}">${socialIcon(s.name, 20)}</a>`)}
  </nav>
</footer>`;
}

/** Description, canonical address and both languages for a public page in search results. */
function searchHead(path, lang, description) {
  const at = (l) => `https://wehdathub.com${path}${l === "en" ? "?lang=en" : ""}`;
  return html`<meta name="description" content="${description}">
<link rel="canonical" href="${at(lang)}">
<link rel="alternate" hreflang="ar" href="${at("ar")}">
<link rel="alternate" hreflang="en" href="${at("en")}">`;
}

function mountLegal(app, { assets }) {
  const serve = (doc) => (req, res) => {
    const lang = req.query.lang === "en" ? "en" : "ar";
    const other = lang === "en" ? "ar" : "en";
    // From the phone app the page has no way to the price list (web/appBare.js).
    const fromApp = AppBare.fromApp(req);
    if (fromApp) {
      res.set("Cache-Control", "private, no-store");
    } else {
      res.set("Cache-Control", "public, max-age=3600");
      res.vary("Referer");
    }
    const out = String(
          layout({
            assets: assets.url,
            lang,
            title: T(lang, doc.title),
            robots: "index, follow",
            scripts: false,
            manifest: false,
            theme: true,
            head: html`${searchHead(doc.path, lang, T(lang, doc.description))}<script defer src="${assets.url("landing/tags.js")}"></script>`,
            body: pageBody(doc, lang, other, { fromApp, assets: assets.url })
          })
        );
    return res.status(200).type("html").send(fromApp ? AppBare.bare(out) : out);
  };
  app.get("/privacy", publicSecurityHeaders, serve(PRIVACY));
  app.get("/terms", publicSecurityHeaders, serve(TERMS));
}

module.exports = { mountLegal, searchHead, PRIVACY, TERMS, OPERATOR_NOTE, CONTACT };
