// lib/soloWording.js — Website wording for a one-person account: fixed phrases that talk about an agency, a team or a
// manager talk about the person's own account instead. Exact phrases only, so names and unit text are never touched.
"use strict";

/** [from, to]. A ">…<" pair matches a whole label. Longer phrases sit above the shorter ones they contain. */
const PAIRS = [
  // Arabic
  ["لوحة الشركة", "لوحتي"], ["ملخص الشركة", "ملخصي"], ["تقارير الشركة", "تقاريري"], ["إعدادات الشركة", "إعدادات الحساب"],
  ["رصيد رسايل الشركة", "رصيد رسايل حسابك"], ["رصيد الشركة", "رصيد حسابك"], ["رسايل الشركة", "رسايل حسابك"], ["لكل الشركة", "لحسابك"], ["كل الشركة", "كل حاجة"],
  ["إنت مالك الشركة: الطلب بيبقى لحذف الشركة كلها", "الطلب بيبقى لحذف حسابك كله"],
  ["إنت مالك الشركة، فالطلب ده لحذف الشركة كلها: حسابك وحسابات فريقك", "الطلب ده لحذف حسابك كله: حسابك"],
  ["اطلب حذف الشركة", "اطلب حذف الحساب"],
  ["تنبيهات المدير", "تنبيهات الحساب"], ["ليك إنت بس. المديرين بيوصلهم دايماً.", "ليك إنت بس."],
  ["لوجو الشركة", "اللوجو"], ["لسه مفيش لوجو للشركة", "لسه مفيش لوجو"], ["مع اسم الشركة ورقم البروكر", "مع اسمك التجاري ورقمك"],
  ["لما الشركة اللي دعيتها تدفع أول باقة", "لما اللي دعيته يدفع أول باقة"], ["ادعي شركة تانية", "ادعي سمسار تاني"], ["ودعوة شركة", "والدعوة"],
  [" ويشوفه المدير.", "."], ["من أي شركة", "من أي حد"], ["من رصيد الشركة المشترك", "من رصيد حسابك"],
  ["زيارة الشركة", "زيارة المكتب"], ["عميل حالي في الشركة", "عميل حالي"], ["العنوان (للشركة بس)", "العنوان (ليك بس)"],
  ["حط هدف لكل بروكر من صفحة الفريق.", "حط هدف من صفحة الفريق."],
  ["اسأل (إجابات من بيانات الشركة)", "اسأل (إجابات من بياناتك)"], ["من بيانات الشركة", "من بياناتك"],
  ["لكل البروكرز في الشركة", "لكل إعلاناتك"], ["المديرين بيرفعوا", "بترفع"], ["بيانات التواصل للمديرين بس", "بيانات التواصل ليك بس"],
  ["ملاحظات داخلية للمديرين", "ملاحظات داخلية"], ["كلّم مدير الحساب أو الدعم", "كلّم الدعم"], ["والمدير يضيف المعلومة", "وتقدر تضيف المعلومة"],
  ["المديرين بيشوفوا صفقات الفريق كله.", ""], ["تقسيم مع زميل (اختياري)", "تقسيم مع شريك (اختياري)"], [">الزميل<", ">الشريك<"],
  ["سطر عن الشركة", "سطر عنك"], ["ترتيب سطر الشركة", "ترتيب سطرك"], ["سطر الشركة", "سطرك"], ["«عن الشركة»", "«عنّي»"],
  ["(للشركة بس)", "(ليك بس)"], ["للشركة عند العملاء", "ليك عند العملاء"], ["للبروكرز عند الشركة", "للبروكرز عندك"],
  [">كل الفريق<", ">الكل<"], [">عن الشركة<", ">عن المطور<"],
  // English
  ["You own the agency: the request is for the whole agency", "The request is for your whole account"],
  ["You are the agency owner, so this asks us to delete the whole agency: your account, your team's accounts, and", "This asks us to delete your whole account, including"],
  ["Request agency deletion", "Request account deletion"],
  ["Manager alerts", "Account alerts"], ["For you only. Managers always get them.", "For you only."],
  ["Agency logo", "Logo"], ["No agency logo yet", "No logo yet"], ["with the agency's name and the broker's number", "with your business name and number"],
  ["Agency settings", "Account settings"], ["Agency reports", "My reports"], ["Agency dashboard", "My dashboard"], ["Your agency's numbers", "Your numbers"],
  ["Invite another agency", "Invite another broker"], ["When an agency you invite pays", "When a broker you invite pays"],
  [" and is logged; managers can see the log.", " and is logged."], ["A page any agency already read", "A page anyone already read"], ["from the agency's shared pool", "from your credits"], ["from the agency's monthly pool", "from your monthly credits"],
  ["An existing client of the agency", "An existing client"], ["Address (agency only)", "Address (only you)"], ["(agency only)", "(only you)"],
  ["All your agency's available units", "All your available units"], ["No targets yet. Set one per broker on the Team page.", "No targets yet. Set one on the Team page."],
  ["Ask (answers from the agency's data)", "Ask (answers from your data)"], ["your agency's units", "your units"],
  ["Answers come from your agency's data only", "Answers come from your data only"], ["Answers use your agency’s data", "Answers use your data"],
  [">All brokers<", ">All<"], [">All teams<", ">All<"], [">Whole team<", ">All<"], ["Whole agency", "All"],
  ["your team uses in Prepare ad", "you use in Prepare ad"], ["Managers upload price sheets", "You upload price sheets"],
  ["The contact is for managers only and never shown", "The contact is only for you and never shown"], ["Internal notes, managers only", "Internal notes"],
  ["Assign new clients without a broker to the least-loaded brokers, rotating when loads are equal", "Assign new clients to yourself"],
  ["About the company", "About the developer"], ["Warnings for brokers", "Warnings"], ["Ask your account manager or support", "Ask support"],
  ["and a manager can add the information", "and you can add the information"], ["Managers see the whole team's deals.", ""],
  ["Split with a colleague (optional)", "Split with a partner (optional)"], [">Colleague<", ">Partner<"], ["Owed to brokers", "Owed to partners"],
  ["(brokers see them and Ask answers from them", "(Ask answers from them"],
  ["Order of Agency line", "Order of your line"], ["Agency line", "Your line"], ["Agency bio", "Your bio"]
];
// The page escapes apostrophes, so each phrase with one is also matched as written in the HTML.
const ALL = PAIRS.flatMap(([from, to]) => (from.includes("'") ? [[from, to], [from.replace(/'/g, "&#39;"), to.replace(/'/g, "&#39;")]] : [[from, to]]));

function soloPage(htmlText) {
  let out = htmlText;
  for (const [from, to] of ALL) if (out.includes(from)) out = out.split(from).join(to);
  return out;
}

module.exports = { soloPage };
