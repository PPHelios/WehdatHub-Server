// lib/errorText.js — One table from an error code to a sentence in Arabic and English. The website pages, the app's API and
// the app read the same words, so a code never reaches a person raw (QA 2026-11-17: "follow_up_past" was shown as is).
// The API adds `message` next to `error` (api/index.js); pages use `of()` as the fallback when a route has no wording of its own.
"use strict";

const T = {
  // sign-in and access
  unauthorized: ["سجّل دخول الأول.", "Sign in first."],
  forbidden: ["مش مسموح.", "Not allowed."],
  style: ["الاختيار مش مظبوط.", "That choice isn't valid."],
  plan_feature: ["الميزة دي مش متاحة في باقتك الحالية.", "This feature isn't included in your current plan."],
  invalid_code: ["الكود غلط أو انتهى.", "The code is wrong or has expired."],
  locked: ["جربت 5 مرات. ابدأ من الأول عشان يوصلك كود جديد.", "That was 5 tries. Start again to get a new code."],
  whatsapp_off: ["الدخول بواتساب مش متاح دلوقتي. ادخل بتيليجرام.", "WhatsApp sign-in isn't available right now. Use Telegram."],
  trial_used: ["الرقم ده استخدم التجربة المجانية قبل كده.", "This number has already used its free trial."],
  closed: ["التسجيل مقفول دلوقتي.", "Sign-up is closed for now."],
  invalid_code_prefix: ["بداية الكود لازم تكون من 2 لـ 6 حروف أو أرقام إنجليزي.", "The code prefix must be 2 to 6 English letters or digits."],
  too_many: ["محاولات كتير. استنى شوية.", "Too many tries. Wait a moment."],
  no_bot: ["تيليجرام مش متاح دلوقتي.", "Telegram is not available right now."],
  rate_limited: ["طلبات كتير. استنى شوية وجرب تاني.", "Too many requests. Wait a moment and try again."],
  read_only_view: ["للقراءة بس وانت بتتفرج على شركة تانية.", "Read only while viewing another agency."],
  writes_off: ["التعديل مقفول دلوقتي.", "Changes are switched off right now."],
  not_found: ["مش موجود.", "Not found."],
  confirm: ["اكتب كلمة التأكيد عشان نكمّل.", "Type the confirm word to go on."],
  code_not_sent: ["معرفناش نبعتلك الكود. وصّل تيليجرام وجرّب تاني.", "We couldn't send you the code. Connect Telegram and try again."],
  not_needed: ["مش محتاج كود. ارجع واحذف حسابك على طول.", "No code is needed. Go back and delete your account directly."],
  changed: ["فريقك اتغير دلوقتي. افتح الصفحة تاني وجرّب.", "Your team just changed. Open the page again and retry."],
  acting: ["مينفعش وانت بتجرّب دور حد تاني.", "Not while you are acting as someone else."],
  conflict: ["اتعدل من مكان تاني. افتحه تاني وعدّل.", "It was changed elsewhere. Open it again and redo the change."],
  version_required: ["افتح الصفحة تاني وجرب.", "Reopen the page and try again."],
  // leads
  phone_required: ["الموبايل مطلوب.", "A phone number is required."],
  phone_invalid: ["رقم الموبايل مش مظبوط.", "The phone number is not valid."],
  not_enquiry: ["الرسالة دي مش استفسار من بوابة (Bayut أو Dubizzle أو Nawy).", "That is not a portal enquiry message (Bayut, Dubizzle or Nawy)."],
  too_many_phones: ["3 أرقام بالكتير.", "At most 3 numbers."],
  lawful_basis: ["سبب التواصل مش معروف.", "The lawful basis is not valid."],
  kind: ["النوع مش معروف.", "The type is not valid."],
  assignee: ["البروكر مش موجود.", "Unknown broker."],
  assignee_away: ["البروكر ده في إجازة ومش بياخد ليدز جديدة.", "This broker is away and takes no new leads."],
  previous_broker_suspended: ["الوسيط السابق موقوف. الليد هيفضل مع الوسيط الحالي.", "The previous broker is suspended. The lead stays with its current broker."],
  duplicate_live_unit: ["الوحدة دي عليها صفقة سارية بالفعل. أكّد لو عايز تكمل.", "This unit already has a live deal. Confirm if you want to continue."],
  lead_other_unit_live: ["الليد ده عنده صفقة سارية على وحدة تانية. أكّد لو عايز تكمل.", "This client already has a live deal on another unit. Confirm if you want to continue."],
  lead_has_live_deal: ["الليد ده عنده صفقة سارية. تحويله لـ ما تمّتش مش هيلغي الصفقة. أكّد لو عايز تكمل.", "This lead has a live deal. Marking it Lost won't cancel the deal. Confirm if you want to continue."],
  cancelled_commission_exists: ["فيه عمولة مطور ملغية للصفقة دي. أكّد لو عايز ترجّعها.", "This deal has a cancelled developer commission. Confirm if you want to restore it."],
  campaign: ["الحملة دي مش على نفس المصدر، أو مش موجودة.", "That campaign is not on the same source, or does not exist."],
  name_too_long: ["الاسم طويل: 60 حرف بالكتير.", "The name is too long: 60 characters at most."],
  notes_too_long: ["الملاحظات طويلة: 1000 حرف بالكتير.", "The notes are too long: 1,000 characters at most."],
  note_empty: ["الملاحظة فاضية.", "The note is empty."],
  note_too_long: ["الملاحظة طويلة قوي؛ اختصرها.", "The note is too long; shorten it."],
  lead_closed: ["الليد ده مقفول. غيّر مرحلته الأول عشان تحدد متابعة أو معاينة.", "This client is closed. Change the stage first to set a follow-up or a showing."],
  stale: ["البيانات اتغيرت. اعرض التعارضات تاني واختار.", "The records changed. Check conflicts again and choose."],
  assignee_choice_required: ["اختار مين هيمسك الليد.", "Choose who keeps the client."],
  follow_up_choice_required: ["اختار أنهي متابعة تفضل.", "Choose which follow-up stays."],
  invalid_choice: ["الاختيار مش مظبوط. اعرض التعارضات تاني.", "That choice isn't valid. Check conflicts again."],
  unknown_stage: ["المرحلة مش مظبوطة.", "That stage is not valid."],
  lost_reason_required: ["اكتب سبب عدم إتمام الصفقة.", "Type why it was lost."],
  follow_up_time: ["اختار تاريخ ووقت.", "Choose a date and time."],
  follow_up_past: ["الميعاد ده عدّى؛ اختار ميعاد جاي.", "That time has passed; choose a future one."],
  time_missing: ["الساعة كام؟ ابعت الميعاد بالساعة.", "What time? Send the time."],
  unit: ["الوحدة دي مش ينفع تتبعت لليد.", "This unit can't be sent to a client."],
  alerts_blocked: ["التنبيهات محتاجة منطقة ونوع وحدة وميزانية.", "Alerts need a compound or subarea, a unit type and a budget."],
  sample_unavailable: ["المكتب التجريبي مش متاح دلوقتي. جرّب بعد شوية.", "The sample office isn’t available right now. Try again later."],
  sample_view: ["ده مكتب تجريبي للمشاهدة بس. ارجع لحسابك علشان تعملها بجد.", "This is a sample office, for looking only. Go back to your account to do it for real."],
  match_not_found: ["الوحدة دي مش في ترشيحات الليد.", "This unit is not among this client's matches."],
  invalid_price: ["السعر مش مظبوط.", "The price isn't valid."],
  invalid_kind: ["نوع البلاغ مش مظبوط.", "The report type isn't valid."],
  primary_not_supported: ["وحدات المطور مش بيتعمل عليها بلاغ.", "Developer units can't be reported."],
  request_empty: ["اكتب تفاصيل الطلب الأول.", "Add the request details first."],
  too_many_requests_broker: ["وصلت لـ 30 تنبيه شغال. وقّف تنبيه الأول.", "You already have 30 active alerts. Pause one first."],
  unit_not_found: ["كود الوحدة مش موجود.", "Unit code not found."],
  colleague: ["الليد ده متسجل مع زميل.", "This client is registered with a colleague."],
  erased_before: ["الليد ده طلب قبل كده إن بياناته تتمسح.", "This client asked earlier to be erased."],
  // refusals passed up from services (the app has no wording of its own for these)
  limit: ["وصلت للحد الأقصى.", "You've reached the limit."],
  saved_search_limit: ["وصلت للحد الأقصى للبحث المحفوظ. امسح واحد الأول.", "You've reached the saved search limit. Delete one first."],
  payout_already_recorded: ["التحصيل ده اتحسب عليه صرف. صحّح الصرف الأول لو كان غلط.", "A payout depends on this receipt. Correct the payout first if it was recorded in error."],
  use_developer_tracker: ["عمولة المطور بتتسجل من تبويب المطورين، مش من هنا.", "Developer commission is recorded in the Developers tab, not here."],
  broker_not_found: ["البروكر مش موجود، يمكن اتشال من الفريق.", "That colleague was not found. They may have been removed from the team."],
  unit_currency_price_needed: ["سعر الوحدة بالدولار أو اليورو ومفيش سعر صرف. اكتب سعر الصفقة بالجنيه.", "The unit is priced in USD or EUR and no rate is set. Enter the deal price in EGP."],
  no_rotation_broker: ["مفيش بروكر متاح للتوزيع بالدور دلوقتي.", "No broker is available for round-robin assignment."],
  no_eligible_brokers: ["مفيش بروكر متاح ياخد الليد.", "No broker is available to take this client."],
  bad_deal: ["الصفقة دي مش متاحة للخطوة دي.", "This deal can't be used for this step."],
  months: ["المدة لازم تكون من 1 لـ 120 شهر.", "The term must be from 1 to 120 months."],
  end: ["تاريخ النهاية مش مظبوط.", "The end date isn't valid."],
  state: ["مش ينفع تعمل الخطوة دي في الحالة الحالية.", "This step isn't possible in the current state."],
  away_date: ["اختار تاريخ رجوع جاي (خلال سنة).", "Choose a future return date (within a year)."],
  limit_alerts: ["وصلت للحد الأقصى للتنبيهات. وقّف واحد الأول.", "You've reached the alerts limit. Turn one off first."],
  flag_empty: ["اكتب محتاج إيه من المدير.", "Write what you need from the manager."],
  request_recipient: ["اختار مين يستلم الطلب.", "Choose who receives the request."],
  not_undoable: ["ده مينفعش يتلغي.", "This can't be undone."],
  already_undone: ["ده اتلغى قبل كده.", "This was already undone."],
  undo_expired: ["التراجع متاح 10 دقايق بس.", "Undo is only available for 10 minutes."],
  not_open: ["المعاينة دي مقفولة خلاص.", "This showing is already closed."],
  bad_outcome: ["نتيجة المعاينة مش مظبوطة.", "That showing result isn't valid."],
  request_id_reused: ["الطلب ده اتبعت قبل كده. افتح الصفحة تاني.", "This request was already sent. Reopen the page."],
  future: ["المعاينة لسه ميعادها ماجاش.", "That showing hasn't happened yet."],
  gone: ["مبقاش موجود. افتح الصفحة تاني.", "It's no longer there. Reopen the page."],
  time: ["اختار وقت مظبوط.", "Choose a valid time."],
  invalid_currency: ["العملة مش مظبوطة.", "That currency isn't valid."],
  invalid_rate: ["سعر الصرف مش مظبوط.", "The exchange rate isn't valid."],
  invalid_status: ["الحالة دي مش مظبوطة.", "That status isn't valid."],
  invalid_filter: ["الفلتر ده مش مظبوط.", "That filter isn't valid."],
  request_forbidden: ["الطلب ده مش متاح ليك.", "You can't use this request."],
  no_listing_number: ["مفيش رقم إعلان.", "There is no listing number."],
  already_linked: ["متربط قبل كده.", "This is already linked."],
  target_deals: ["هدف الصفقات مش مظبوط.", "The deals target isn't valid."],
  target_commission: ["هدف العمولة مش مظبوط.", "The commission target isn't valid."],
  platform: ["اختار المنصة.", "Choose the platform."],
  start_date: ["تاريخ البداية مش مظبوط.", "The start date isn't valid."],
  end_date: ["تاريخ النهاية مش مظبوط.", "The end date isn't valid."],
  cost: ["التكلفة مش مظبوطة.", "The cost isn't valid."],
  note: ["الملاحظة مش مظبوطة.", "The note isn't valid."],
  inactive: ["الحساب ده موقوف.", "This account is deactivated."],
  linked: ["متربط قبل كده.", "Already linked."],
  owner: ["ده لصاحب الحساب بس.", "Only the account owner can do this."],
  owner_only: ["ده لصاحب الحساب بس.", "Only the account owner can do this."],
  not_allowed: ["مش مسموح.", "Not allowed."],
  not_pending: ["الطلب ده مبقاش مستني.", "This request is no longer pending."],
  wrong_account: ["ده مش الحساب الصح للدعوة دي.", "This isn't the right account for this invite."],
  leave_first: ["سيب فريقك الحالي الأول.", "Leave your current team first."],
  contact_support: ["كلم الدعم عشان نكمّل.", "Contact support to finish this."],
  has_members: ["فيه أعضاء تانيين في الفريق.", "There are other members in the team."],
  ai: ["الذكاء مش متاح دلوقتي. جرب تاني.", "The AI isn't available right now. Try again."],
  again: ["جرب تاني.", "Please try again."],
  failed: ["ما نجحش. جرب تاني.", "That didn't work. Try again."],
  bad: ["البيانات مش مظبوطة.", "The details aren't valid."],
  full: ["مفيش مكان تاني.", "There is no room left."],
  already: ["تم قبل كده.", "Already done."],
  none: ["مفيش حاجة هنا.", "Nothing to do here."],
  agency: ["اسم الشركة مش مظبوط.", "The agency name isn't valid."],
  referral: ["كود الدعوة مش مظبوط.", "The referral code isn't valid."],
  telegram_off: ["تيليجرام مش متاح دلوقتي.", "Telegram isn't available right now."],
  has_account: ["الرقم ده عنده حساب بالفعل.", "This number already has an account."],
  not_paid: ["الدفع لسه متأكدش.", "The payment isn't confirmed yet."],
  plan: ["اختار الباقة.", "Choose a plan."],
  same_plan: ["انت على الباقة دي بالفعل.", "You're already on this plan."],
  downgrade: ["مينفعش تنزل الباقة من هنا.", "You can't downgrade from here."],
  amount: ["المبلغ مش مظبوط.", "The amount isn't valid."],
  pilot: ["الخطوة دي مش متاحة في التجربة.", "Not available during the pilot."],
  days: ["عدد الأيام مش مظبوط.", "The number of days isn't valid."],
  not_lapsed: ["الباقة لسه شغالة.", "The plan is still active."],
  unknown_table: ["الجدول ده مش معروف.", "Unknown table."],
  area: ["المنطقة مش مظبوطة.", "The area isn't valid."],
  credits: ["الرصيد مش كفاية.", "Not enough credits."],
  paid: ["اتدفع قبل كده.", "Already paid."],
  not_suspended: ["الحساب مش موقوف.", "The account isn't suspended."],
  logo: ["الصورة مش مظبوطة.", "The image isn't valid."],
  slug: ["الاسم ده مش متاح.", "That name isn't available."],
  demo: ["مش متاح في الحساب التجريبي.", "Not available in the demo account."],
  mode: ["الاختيار مش مظبوط.", "That choice isn't valid."],
  decided: ["اتاخد قرار فيه قبل كده.", "This was already decided."],
  bad_phone: ["رقم الموبايل مش مظبوط.", "The phone number is not valid."],
  bad_type: ["النوع مش مظبوط.", "The type isn't valid."],
  lead: ["الليد مش موجود.", "Client not found."],
  not_deleted: ["الوحدة دي مش ممسوحة.", "This unit isn't deleted."],
  // units
  incomplete: ["في بيانات ناقصة. كملها ودوس حفظ.", "Some required details are missing."],
  owner_required: ["تليفون المالك مطلوب.", "The owner's phone is required."],
  owner_name_required: ["اكتب اسم المالك، أو استخدم التليفون كاسم.", "Enter the owner's name, or use the phone as the name."],
  compound_unknown: ["الكمبوند مش في القائمة. اختاره من القائمة أو علّم إنه جديد.", "This compound is not on the list. Pick it, or mark it as new."],
  duplicate: ["شكلها نفس وحدة عندك.", "This looks like a unit you already have."],
  code_used: ["الكود ده مستخدم لوحدة تانية.", "This code is used by another unit."],
  code_invalid: ["الكود لازم يكون حرفين أو أكتر (حروف أو أرقام).", "The code needs at least 2 letters or digits."],
  nothing_to_keep: ["مفيش رسالة أو صور تتحفظ.", "There is no message or photo to keep."],
  review_full: ["قايمة المراجعة مليانة (200). احفظ أو شيل حاجة الأول.", "Your review list is full (200). Save or remove something first."],
  nothing_to_move: ["اختار صور أو الرسالة الأول، وسيب حاجة مكانها.", "Pick photos or the message first, and leave something behind."],
  same_item: ["اختار عنصر تاني.", "Pick a different item."],
  text_too_long: ["الرسالة هتبقى طويلة قوي.", "The message would be too long."],
  photo_missing: ["في صور مرفعتش. ارفعها تاني.", "Some photos did not upload. Upload them again."],
  photos_used: ["الصور دي اتستخدمت قبل كده. اخترها تاني.", "These photos were already used. Pick them again."],
  plan_readonly: ["الحساب للقراءة بس لحد ما الباقة تتجدّد.", "The account is read-only until the plan is renewed."],
  plan_blocked: ["الحساب متوقف لحد ما الباقة تتجدّد.", "The account is stopped until the plan is renewed."],
  already_done: ["الحاجة دي اتعملت أو اتلغت قبل كده.", "This was already done or discarded."],
  rate: ["طلبات كتير في دقيقة. استنى شوية.", "Too many requests in a minute. Wait a moment."],
  lapsed: ["ده محتاج باقة شغالة. جدّد الباقة الأول.", "This needs an active plan. Renew the plan first."],
  plan_limit: ["وصلت للحد الأقصى للوحدات في باقتك.", "You reached your plan's unit limit."],
  not_saved: ["الوحدة ماتحفظتش. جرب تاني.", "The unit was not saved. Try again."],
  unknown_status: ["الحالة مش معروفة.", "That status is not valid."],
  already_deleted: ["الوحدة اتمسحت قبل كده.", "This unit was already deleted."],
  // deals
  commission_missing: ["اكتب العمولة: نسبة (2%) أو مبلغ.", "Enter the commission: a % (2%) or an amount."],
  commission_pct: ["نسبة العمولة لازم تبقى بين 0 و 100.", "The commission % must be between 0 and 100."],
  commission_amount: ["مبلغ العمولة غلط.", "The commission amount is wrong."],
  commission_over_price: ["العمولة أكبر من السعر.", "The commission is more than the price."],
  price: ["اكتب السعر (رقم أكبر من صفر).", "Enter the price (a number above zero)."],
  lead_not_found: ["الليد مش موجود أو مش بتاعك.", "Lead not found or not yours."],
  split_pct: ["نسبة الزميل لازم تبقى بين 0 و 100.", "The colleague's % must be between 0 and 100."],
  status: ["الحالة مش معروفة.", "That status is not valid."],
  status_backwards: ["الصفقة مينفعش ترجع لورا. المدير بس يقدر يفتحها من جديد.", "A deal cannot go back. Only a manager can reopen it."],
  confirm_reopen: ["ده هيرجّع الصفقة لورا. أكّد وحاول تاني.", "This moves the deal back. Confirm and try again."],
  // team
  name: ["اكتب الاسم.", "Enter the name."],
  phone: ["رقم موبايل مصري صحيح (01xxxxxxxxx).", "A valid Egyptian mobile (01xxxxxxxxx)."],
  already_member: ["الرقم ده موجود بالفعل في الفريق.", "This number is already on your team."],
  seats: ["مقاعد الباقة كلها مستخدمة.", "Every seat on your plan is taken."],
  // ai
  ai_blocked: ["الذكاء الاصطناعي مش متاح دلوقتي. املأ الحقول بإيدك.", "AI is not available now. Fill the fields by hand."],
  ai_unavailable: ["الذكاء الاصطناعي مش بيرد دلوقتي. املأ بإيدك أو جرب بعد شوية.", "The AI is not answering right now. Fill it by hand or try again shortly."],
  not_heard: ["مسمعناش كلام واضح. جرب تاني أو اكتب.", "We couldn't hear clear words. Try again or type it."],
  no_audio: ["مفيش تسجيل صوت. سجّل تاني.", "No voice recording came through. Record again."],
  nothing_to_read: ["اكتب وصف أو سجّل فويس الأول.", "Type a description or record a voice note first."],
  // general (QA round 3, step 1: every code the app's API can answer has words)
  bad_request: ["الطلب مش مفهوم. افتح الصفحة تاني وجرب.", "The request was not understood. Reopen the page and try again."],
  audit: ["مقدرناش نسجل التغيير في السجل، فمتعملش. جرب تاني.", "The change could not be logged, so it was not made. Try again."],
  storage_unavailable: ["تخزين الصور مش متاح دلوقتي. جرب بعد شوية.", "Photo storage is not available right now. Try again shortly."],
  bad_image: ["الصورة دي مش شغالة. جرب صورة تانية.", "That image could not be read. Try another one."],
  daily_cap: ["وصلت للحد اليومي. يرجع بكرة.", "You reached today's limit. It resets tomorrow."],
  too_deep: ["النتايج دي بعيدة أوي. ضيّق البحث أو استخدم الفلاتر.", "That is too far down the list. Narrow the search or use the filters."],
  request_invalid: ["راجع مكان الوحدة ونوعها والميزانية. اكتب الميزانية بالأرقام.", "Check the location, unit type and budget. Enter the budget in digits."],
  too_many_requests: ["الحد الأقصى 3 طلبات لليد؛ امسح طلب قديم الأول.", "At most 3 requests per client; remove one first."],
  empty: ["اكتب حاجة الأول.", "Type something first."],
  text: ["اكتب كلام أطول شوية.", "Write a little more."],
  lang: ["اختار اللغة.", "Choose the language."],
  bad_chat_fp: ["الشات ده مش متعرّف. افتح ملف الشات تاني وجرب.", "This chat was not recognised. Open the chat file again and try."],
  bad_dates: ["التواريخ مش مظبوطة.", "The dates are not valid."],
  bad_pin: ["اللوكيشن مش مفهوم. حط لينك جوجل ماب أو إحداثيات.", "The location is not clear. Paste a Google Maps link or coordinates."],
  deleted: ["الوحدة دي ممسوحة. رجّعها الأول.", "This unit is deleted. Restore it first."],
  hidden: ["التفاصيل دي خاصة. اطلب الإذن من المدير.", "These details are private. Ask a manager for access."],
  unknown_role: ["الدور ده مش معروف.", "That role is not known."],
  too_many_photos: ["صور كتير. الحد 15 صورة للوحدة.", "Too many photos. A unit takes up to 15."],
  upload_failed: ["الصورة مترفعتش. جرب تاني.", "The photo did not upload. Try again."],
  already_flagged: ["الطلب ده متبعت للمدير بالفعل.", "This was already sent to a manager."],
  busy: ["فيه عملية شغالة دلوقتي. استنى شوية.", "Something is already running. Wait a moment."],
  expired: ["انتهت صلاحيته. ابدأ من جديد.", "It has expired. Start again."],
  invalid: ["القيمة دي مش مظبوطة.", "That value is not valid."],
  offer_amount: ["اكتب مبلغ العرض، مثلاً 5 مليون.", "Enter the offer amount, e.g. 5 million."],
  offer_deposit: ["العربون مش مظبوط: لازم يكون أكبر من 0 ومش أكبر من العرض.", "The deposit is not valid: above 0 and not more than the offer."],
  offer_date: ["تاريخ العرض مش مظبوط.", "The offer date is not valid."],
  offer_date_past: ["آخر يوم للعرض عدّى؛ اختار يوم جاي.", "The offer's last day has passed; choose a later day."],
  offer_closed: ["العرض ده اتقفل قبل كده.", "This offer is already closed."],
  over_balance: ["المبلغ أكبر من المتبقي. اكتب مبلغ أقل.", "That is more than what is left. Enter a smaller amount."],
  over_expected: ["المبلغ أكبر من العمولة المتوقعة. لو صح دوس تأكيد المبلغ الأكبر.", "That is more than the expected commission. If it is right, confirm the bigger amount."],
  money_balance_locked: ["في عمولات مسجلة للصفقة. راجع التحصيل والصرف قبل التعديل.", "This deal has recorded commission. Review collections and payouts before changing it."],
  missing: ["فيه بيانات ناقصة.", "Something required is missing."],
  status_from_money: ["«اتحصّلت» بتتحدد من التحصيل: سجل التحصيل أو دوس «اتحصل كله».", "Collected follows the money: record the collection or press All received."],
  commission_side: ["عمولة المشتري أو البائع غلط: اكتب نسبة (2%) أو مبلغ.", "The buyer or seller commission is wrong: enter a % (2%) or an amount."],
  too_long: ["الكلام طويل أوي. اختصره.", "That is too long. Shorten it."],
  // team (services/team.js)
  same: ["ده نفس اللي موجود بالفعل.", "That is already the case."],
  self: ["مينفعش تعمل ده لنفسك.", "You cannot do this to yourself."],
  rank: ["المالك بس هو اللي يقدر يتحكم في المديرين، ومحدش يقدر يغيّر حساب المالك.", "Only the owner can manage managers, and nobody can change the owner's account."],
  former_member: ["الرقم ده كان مع عضو قديم. هو نفس الشخص؟ لو التطبيق مش بيسأل، رجّعه من قايمة الموقوفين.", "This number belonged to a former member. Same person? If the app does not ask, restore them from the suspended list."],
  number_moved: ["الرقم ده بقى مع حد تاني. ابعت دعوة جديدة.", "This number is now used elsewhere. Send a new invite."],
  role: ["الدور مش مظبوط. اختار من القايمة: بروكر أو مدير أو مدخل بيانات.", "That role isn't valid. Pick one from the list: broker, manager or data entry."],
  phone_taken: ["الرقم ده مسجل لشخص تاني.", "This number belongs to someone else."],
  has_records: ["الحساب ده اتستخدم قبل كده، فمينفعش يتمسح. سيبه موقوف.", "This account has been used, so it cannot be deleted. Leave it suspended."],
  active: ["أوقفه الأول.", "Deactivate them first."],
  team_lead_nested: ["التيم ليد مينفعش يبقى تحت قائد فريق تاني.", "A team lead cannot be in another team lead's team."],
  team_lead_not_found: ["التيم ليد ده مش موجود.", "That team lead was not found."],
  // units
  unit_limit: ["وصلت لحد الوحدات في باقتك.", "You reached your plan's unit limit."],
  unit_changed: ["الوحدة اتعدلت من مكان تاني. افتحها تاني.", "The unit was changed elsewhere. Open it again."],
  need_phone: ["محتاجين رقم المستأجر أو رقم المالك.", "Add the tenant's or the owner's number."],
  tenant_phone: ["رقم المستأجر مش صح.", "The tenant's number isn't valid."],
  bad_tenant: ["رقم الليد (L-…) مش موجود.", "That lead reference (L-…) doesn't exist."],
  invalid_party: ["اختار المستأجر أو المالك.", "Choose the tenant or the owner."],
  codes: ["اختار عقد واحد على الأقل.", "Choose at least one lease."],
  lease_private: ["الوحدات الخاصة بيتابعها صاحب الشركة بس.", "Private units stay with the agency owner."],
  lease_too_many: ["اختار ٢٠٠ عقد بالكتير في المرة.", "Choose up to 200 leases at a time."],
  no_lease: ["مفيش عقد إيجار على الوحدة دي.", "There is no lease on this unit."],
  not_rent: ["الوحدة دي مش للإيجار.", "This unit is not for rent."],
  outside_egypt: ["المكان ده برة مصر.", "That place is outside Egypt."],
  no_place: ["اختار المكان من القايمة.", "Pick the place from the list."],
  needs_area: ["المساحة مطلوبة.", "The area is required."],
  // leads and deals
  past: ["الميعاد ده فات. اختار ميعاد جاي.", "That time has passed. Pick a time ahead."],
  follow_up_kind: ["اختار نوع المتابعة: مكالمة أو معاينة.", "Choose the follow-up kind: a call or a showing."],
  showing_recorded: ["المعاينة دي اتسجلت أو ميعادها اتغير.", "This showing was already recorded or moved."],
  no_open_follow_up: ["مفيش متابعة مفتوحة.", "There is no open follow-up."],
  notes_full: ["الملاحظات وصلت للحد. امسح القديم.", "Notes are full. Remove older ones."],
  already_assigned: ["الليد متحول له بالفعل.", "The lead is already assigned to them."],
  not_own: ["ده مش بتاعك.", "This is not yours."],
  stage: ["اختار مرحلة من القايمة.", "Pick a stage from the list."],
  // billing, switches, insights and filters
  invalid_channels: ["قنوات الدفع مش مظبوطة.", "The payment channels are not valid."],
  invalid_filters: ["الفلاتر مش مظبوطة.", "The filters are not valid."],
  invalid_range: ["الفترة مش مظبوطة. اختار تاريخ البداية قبل تاريخ النهاية.", "The date range is not valid. Pick a start date before the end date."],
  invalid_feedback: ["مقدرناش نسجّل الملاحظة دي.", "We could not save that feedback."],
  invalid_message: ["الرسالة مش مظبوطة.", "The message is not valid."],
  invalid_scope: ["النطاق مش معروف.", "That scope is not valid."],
  action_in_progress: ["الطلب ده لسه بيتجاوب عليه. استنى ثواني وجرّب تاني.", "This request is still being answered. Wait a few seconds and try again."],
  action_expired: ["الطلب انتهت صلاحيته. ابعته من جديد.", "This request expired. Submit it again."],
  action_released: ["الطلب مكملش ومفيش رصيد اتخصم. جرّب تاني.", "The request did not finish and no credits were used. Try again."],
  invalid_offset: ["صفحة النتائج المطلوبة مش صالحة.", "The requested results page is invalid."],
  action_id_mismatch: ["الطلب اتغير. ابعته كطلب جديد.", "The request changed. Submit it as a new request."],
  insufficient_credits: ["الرصيد مش كفاية للطلب ده.", "There are not enough credits for this request."],
  invalid_action_id: ["الطلب مش معروف.", "That request is not valid."],
  invalid_selection: ["اختار من الاختيارات اللي ظهرت.", "Pick one of the choices shown."],
  replay_forbidden: ["معندكش صلاحية تفتح الرد ده.", "You no longer have access to that response."],
  stale_preview: ["البيانات اتغيرت. راجع التغيير من جديد.", "The record changed. Review the update again."],
  unsupported_command: ["الطلب ده مش متاح من البحث.", "This command is not available in Search."],
  invalid_setting: ["الإعداد ده مش مظبوط.", "That setting is not valid."],
  invalid_update: ["التحديث ده مش مظبوط.", "That update is not valid."],
  owner_locked: ["الإعداد ده يغيّره مالك الشركة بس.", "Only the agency owner can change this setting."],
  sms_disabled: ["رسايل البنك مقفولة دلوقتي.", "Bank SMS notifications are turned off right now."],
  telegram_delivery_failed: ["مقدرناش نبعت الرسالة على تيليجرام دلوقتي.", "Could not deliver the Telegram message right now."],
  // plan payments
  upgrade_pending: ["عندك ترقية مستنية التأكيد. استنى تأكيدها أو كلّمنا.", "You have an upgrade waiting for confirmation. Wait for it or contact us."],
  upgrade_stale: ["الترقية دي مبقتش صالحة (الباقة أو المدة أو السعر اتغيروا). الغيها واطلب ترقية جديدة.", "This upgrade is no longer valid (the plan, period or price changed). Cancel it and ask for a new one."],
  // cold calling
  cold_call_already_converted: ["الصف ده اتحول لليد بالفعل ومينفعش يتعدل.", "This row was already converted to a lead and cannot be modified."],
  cold_call_existing_lead: ["الرقم ده متسجل كليد في الـ CRM بالفعل.", "This number is already handled in CRM."],
  cold_call_invalid_callback: ["اختار تاريخ ووقت صحيحين للمكالمة.", "Choose a valid future date and time for the callback."],
  cold_call_not_callable: ["مفيش رقم ينفع يتكلم على الصف ده (رقم غلط أو ممنوع الاتصال).", "No callable number on this row (wrong number or do not contact)."],
  cold_call_import_changed: ["في أرقام اتعلّم عليها \"ممنوع الاتصال\" بعد المعاينة. راجع العدد وأكّد.", "Some numbers were marked Do not contact after the preview. Review the new total and confirm."],
  cold_call_do_not_contact: ["الشخص ده طلب محدش يكلمه. اطلب من المدير يشيل المنع الأول.", "This person asked not to be contacted. Ask a manager to lift the block first."],
  cold_call_too_many_rows: ["الملف فيه أكتر من 5,000 صف. قسّمه لملفات أصغر.", "The file has more than 5,000 rows. Split it into smaller files."],
  cold_call_file_too_large: ["الملف أكبر من 5 ميجا أو بياناته كتير أوي. قسّمه أو احذف الأعمدة الزيادة.", "The file is larger than 5 MB or holds too much data. Split it or remove extra columns."],
  cold_call_no_phones: ["مفيش أرقام موبايل صحيحة في الأعمدة المختارة.", "No valid phone numbers found in the selected columns."],
  cold_call_campaign_name: ["اكتب اسم للحملة من ١ لـ١٢٠ حرف.", "Enter a campaign name of 1 to 120 characters."],
  cold_call_run_open: ["فيه حملة شغالة على الشيت ده. اقفلها الأول.", "This sheet already has an open run. Close it before starting another."],
  cold_call_sheet_archived: ["الشيت ده متأرشف.", "This sheet is archived."],
  cold_call_file_unreadable: ["الملف مش مقري أو أكبر من الحد المسموح (5,000 صف في المرة).", "The file could not be read or exceeds the batch limit (5,000 rows)."],
  cold_call_row_forbidden: ["الصف ده مبقاش متاح ليك.", "You no longer have access to this row."]
};

/** The sentence for an error code, or null when the code has no wording here. */
function of(code, lang = "ar") {
  const pair = T[String(code || "")];
  return pair ? pair[lang === "en" ? 1 : 0] : null;
}

/** The sentence, or a short generic line that never shows the raw code. */
/** The sentence for an `invalid` answer that names the field (payment plan and project forms); null when the field has no wording. */
const FIELD = {
  plan_name: ["اكتب اسم الخطة.", "Enter the plan name."],
  down_payment_pct: ["المقدم لازم يكون رقم من 0 لـ 100.", "The down payment must be a number from 0 to 100."],
  years: ["عدد السنين لازم يكون من 0 لـ 20.", "Years must be from 0 to 20."],
  frequency: ["شكل القسط مش مظبوط.", "The instalment frequency is not valid."],
  discount_pct: ["الخصم لازم يكون من 0 لـ 100.", "The discount must be from 0 to 100."],
  maintenance_pct: ["الصيانة لازم تكون من 0 لـ 30.", "Maintenance must be from 0 to 30."],
  maintenance_due: ["ميعاد دفع الصيانة مش مظبوط.", "The maintenance due time is not valid."],
  maintenance_splits: ["أقساط الصيانة لازم تكون من 1 لـ 12.", "Maintenance instalments must be from 1 to 12."],
  milestones: ["راجع الدفعات: كل دفعة لازم لها نسبة أكبر من 0، والمقدم مع الدفعات مايزيدوش عن 100%.", "Check the milestones: each one needs a percent above 0, and the down payment plus milestones cannot pass 100%."],
  extra_fees: ["راجع المصاريف: كل مصروف لازم له اسم ومبلغ أكبر من 0.", "Check the extra fees: each one needs a name and an amount above 0."]
};

function ofField(field, lang = "ar") {
  const row = FIELD[field];
  return row ? row[lang === "en" ? 1 : 0] : null;
}

function ofOrGeneric(code, lang = "ar") {
  return of(code, lang) || (lang === "en" ? "Something went wrong. Try again." : "حصلت مشكلة. جرب تاني.");
}

/** The code a bare status stands for, so a refusal with no code of its own still reads as a sentence. */
const STATUS_CODES = { 400: "invalid", 401: "unauthorized", 403: "forbidden", 404: "not_found", 409: "conflict", 429: "too_many" };

/**
 * One rule for the app and the website: every JSON error answer gets a `message` in the person's language next to its
 * `error` code, so neither ever shows a raw code. `plainStatus` (the website) also turns a bare refusal (sendStatus 4xx)
 * into that sentence as plain text, which the page's toast shows as it is.
 */
function middleware(langOf, { plainStatus = false } = {}) {
  return (req, res, next) => {
    const json = res.json.bind(res);
    res.json = (body) => {
      if (res.statusCode >= 400 && body && typeof body === "object" && !Array.isArray(body) && typeof body.error === "string" && body.message === undefined) {
        const lang = langOf(req);
        const message = (body.error === "invalid" && ofField(body.field, lang)) || of(body.error, lang);
        if (message) body = { ...body, message };
      }
      return json(body);
    };
    if (plainStatus) {
      const sendStatus = res.sendStatus.bind(res);
      res.sendStatus = (code) => {
        const sentence = code >= 400 && STATUS_CODES[code] ? of(STATUS_CODES[code], langOf(req)) : null;
        return sentence ? res.status(code).type("text/plain").send(sentence) : sendStatus(code);
      };
    }
    next();
  };
}

module.exports = { of, ofField, ofOrGeneric, middleware, STATUS_CODES, CODES: Object.keys(T) };
