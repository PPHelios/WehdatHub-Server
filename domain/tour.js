// domain/tour.js — The short guided tour of the sample office (no I/O): which pages each kind of account is shown, in which
// order, and what each one is for. The website and the app draw the same stops from here, so a stop is written once.
"use strict";

const Checklist = require("./checklist");

const pick = (pair, lang) => pair[lang === "en" ? 1 : 0];

/** target → the website's page: the checklist's targets and three of its own. */
const HREFS = { ...Checklist.HREFS, home: "/app/", calendar: "/app/calendar", reports: "/app/dashboard" };

const stop = (target, title, text) => ({ id: target, target, title, text });

const STOPS = {
  solo: [
    stop("home", ["يومك كله هنا", "Your day at a glance"], ["اللي عليك النهارده من مكالمات ومعاينات، والبحث عن أي وحدة.", "Today's calls and showings, and a search for any unit."]),
    stop("units", ["وحداتك", "Your units"], ["كل وحدة بسعرها وصورها وحالتها. من هنا بتبعتها لليد.", "Every unit with its price, photos and status, ready to send to a lead."]),
    stop("leads", ["الليدز بتوعك", "Your leads"], ["كل ليد بطلبه ومرحلته، ومين محتاج متابعة.", "Each lead's request and stage, and who needs a follow-up."]),
    stop("calendar", ["مواعيدك", "Your calendar"], ["المعاينات والمتابعات الجاية، علشان متنساش ميعاد.", "Coming showings and follow-ups, so nothing is missed."]),
    stop("search", ["دوّر بكلامك", "Search your way"], ["اكتب طلب الليد زي ما بيقوله، يطلعلك الوحدات اللي تناسبه.", "Type what the lead asked for and get the units that fit."])
  ],
  owner: [
    stop("home", ["يوم الشركة", "The agency's day"], ["اللي محتاج منك متابعة النهارده، والبحث عن أي وحدة.", "What needs your attention today, and a search for any unit."]),
    stop("units", ["وحدات الشركة", "The agency's units"], ["كل وحدات الفريق في مكان واحد، بأسعارها وحالتها.", "Every unit of your team in one place, with price and status."]),
    stop("leads", ["ليدز الشركة", "The agency's leads"], ["كل الليدز ومين ماسكهم، واللي لسه متوزعوش.", "All leads, who holds each one, and which are unassigned."]),
    stop("team", ["فريقك", "Your team"], ["كل واحد ودوره، وإيه اللي شغال عليه.", "Who is on the team, their role and what they're working on."]),
    stop("reports", ["أرقام الشركة", "Your numbers"], ["ملخص الليدز والمعاينات والصفقات، علشان تعرف الشغل ماشي إزاي.", "Leads, showings and deals summed up, so you know how business is going."])
  ],
  manager: [
    stop("home", ["يوم الشركة", "The agency's day"], ["اللي محتاج منك متابعة النهارده، والبحث عن أي وحدة.", "What needs your attention today, and a search for any unit."]),
    stop("leads", ["ليدز الفريق", "The team's leads"], ["وزّع الليدز على البروكرز وشوف مين اتأخر في المتابعة.", "Hand leads to brokers and see who is late on follow-ups."]),
    stop("team", ["فريقك", "Your team"], ["كل واحد وإيه اللي شغال عليه.", "Each person and what they're working on."]),
    stop("units", ["وحدات الشركة", "The agency's units"], ["المتاح والمحجوز والمباع، واللي محتاج تحديث.", "Available, reserved and sold units, and those needing an update."]),
    stop("reports", ["أرقام الشركة", "Agency numbers"], ["ملخص شغل الفريق من ليدز ومعاينات وصفقات.", "The team's leads, showings and deals summed up."])
  ],
  team_lead: [
    stop("home", ["يومك ويوم فريقك", "Your team's day"], ["اللي عليك وعلى فريقك النهارده، والبحث عن أي وحدة.", "What you and your team have today, and a search for any unit."]),
    stop("leads", ["ليدز فريقك", "Your team's leads"], ["تابع ليدز الفريق واعرف مين محتاج مكالمة.", "Follow your team's leads and see who needs a call."]),
    stop("team", ["فريقك", "Your team"], ["البروكرز اللي معاك وشغل كل واحد.", "The brokers in your team and each one's work."]),
    stop("units", ["الوحدات", "Units"], ["الوحدات اللي فريقك يقدر يعرضها، بأسعارها وحالتها.", "The units your team can offer, with price and status."]),
    stop("search", ["دوّر بكلامك", "Search your way"], ["اكتب طلب الليد زي ما بيقوله، يطلعلك الوحدات اللي تناسبه.", "Type what the lead asked for and get the units that fit."])
  ],
  broker: [
    stop("home", ["يومك كله هنا", "Your day at a glance"], ["اللي عليك النهارده من مكالمات ومعاينات.", "The calls and showings you have today."]),
    stop("leads", ["الليدز بتوعك", "Your leads"], ["طلب كل ليد ومرحلته، ومين محتاج مكالمة.", "Each lead's request and stage, and who needs a call."]),
    stop("units", ["الوحدات", "Units"], ["الوحدات اللي تقدر تبعتها لليد، بصورها وأسعارها.", "Units you can send to a lead, with photos and prices."]),
    stop("search", ["دوّر بكلامك", "Search your way"], ["اكتب طلب الليد زي ما بيقوله، يطلعلك الوحدات اللي تناسبه.", "Type what the lead asked for and get the units that fit."]),
    stop("calendar", ["مواعيدك", "Your calendar"], ["المعاينات والمتابعات الجاية.", "Your coming showings and follow-ups."])
  ],
  data_entry: [
    stop("units", ["الوحدات", "Units"], ["كل وحدات الشركة اللي بتحافظ على بياناتها صح.", "The agency's units, whose details you keep right."]),
    stop("unit_new", ["إضافة وحدة", "Adding a unit"], ["هنا بتدخل الوحدة الجديدة ببياناتها وصورها.", "This is where a new unit goes in, with its details and photos."]),
    stop("units_missing", ["البيانات الناقصة", "Missing details"], ["الوحدات اللي ناقصها سعر أو مساحة أو مكان.", "Units without a price, an area or a place."])
  ]
};

/** The checklist's kinds, with the team lead on their own. */
function kindOf(broker) {
  const kind = Checklist.kindOf(broker);
  return kind === "manager" && String(broker?.role || "").toLowerCase() === "team_lead" ? "team_lead" : kind;
}

/** build(kind or broker, lang) → [{ id, title, text, target, href }] */
function build(who, lang = "ar") {
  const kind = typeof who === "string" ? who : kindOf(who);
  return (STOPS[kind] || STOPS.broker).map((s) => ({ id: s.id, title: pick(s.title, lang), text: pick(s.text, lang), target: s.target, href: HREFS[s.target] }));
}

/** A stop's page on the website with its number (1-based) in the query. */
const withStop = (href, n) => `${href}${href.includes("?") ? "&" : "?"}tour=${n}`;

module.exports = { build, kindOf, withStop, HREFS, STOPS };
