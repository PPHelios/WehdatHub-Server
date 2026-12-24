// tests/fixtures/aqar-prime/large.js — The large Aqar Prime set: ~30 people, 300 units, ~150 leads with calls, showings, stage moves,
// follow-ups, viewings and deals over 90 days back and 30 days ahead. Generated from a fixed seed: the same `today` gives the same data.
// Days are offsets from today (ago 0 = today, ago < 0 = in the future). Pure: no database, no clock. The expected numbers in the
// tests are counted from this output, never from the code under test.
// Only brokers (and team leads for their own team) hold leads: the owner, the manager and data entry hold none.
"use strict";

const { FEATURES } = require("../../../domain/features");

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MALE = [["محمد", "Mohamed"], ["أحمد", "Ahmed"], ["محمود", "Mahmoud"], ["مصطفى", "Mostafa"], ["عبد الرحمن", "Abd El Rahman"], ["عبد الله", "Abdallah"], ["عمر", "Omar"], ["يوسف", "Youssef"], ["كريم", "Karim"], ["طارق", "Tarek"], ["هشام", "Hesham"], ["خالد", "Khaled"], ["حسام", "Hossam"], ["أيمن", "Ayman"], ["ياسر", "Yasser"], ["شريف", "Sherif"], ["وائل", "Wael"], ["تامر", "Tamer"], ["إسلام", "Islam"], ["رامي", "Ramy"], ["مازن", "Mazen"], ["زياد", "Ziad"], ["عمرو", "Amr"], ["هاني", "Hany"], ["سامح", "Sameh"], ["ماجد", "Maged"], ["أسامة", "Osama"], ["بهاء", "Bahaa"], ["صلاح الدين", "Salah El Din"], ["أبو بكر", "Abu Bakr"], ["عز الدين", "Ezz El Din"], ["نور الدين", "Nour El Din"], ["فتحي", "Fathy"], ["إبراهيم", "Ibrahim"], ["حسين", "Hussein"]];
const FEMALE = [["فاطمة", "Fatma"], ["سارة", "Sara"], ["منى", "Mona"], ["نور", "Nour"], ["هبة", "Heba"], ["دينا", "Dina"], ["ياسمين", "Yasmin"], ["مريم", "Mariam"], ["رنا", "Rana"], ["سلمى", "Salma"], ["نادية", "Nadia"], ["هدى", "Hoda"], ["أميرة", "Amira"], ["إيمان", "Eman"], ["آية", "Aya"], ["شيماء", "Shaimaa"], ["رحاب", "Rehab"], ["ولاء", "Walaa"], ["نهى", "Noha"], ["لمياء", "Lamia"], ["دعاء", "Doaa"], ["عبير", "Abeer"], ["جيهان", "Gehan"], ["مروة", "Marwa"], ["بسمة", "Basma"], ["نورهان", "Nourhan"], ["ملك", "Malak"], ["حبيبة", "Habiba"], ["جنى", "Jana"], ["رضوى", "Radwa"]];
const FAMILY = [["السيد", "El Sayed"], ["الشافعي", "El Shafey"], ["عبد العزيز", "Abd El Aziz"], ["فريد", "Farid"], ["الجندي", "El Gendy"], ["الغمري", "El Ghamry"], ["زكي", "Zaki"], ["ناجي", "Nagy"], ["البدري", "El Badry"], ["الحلواني", "El Halawany"], ["الشريف", "El Sherif"], ["فؤاد", "Fouad"], ["رضا", "Reda"], ["لطفي", "Lotfy"], ["حلمي", "Helmy"], ["مهدي", "Mahdy"], ["أنور", "Anwar"], ["هلال", "Helal"], ["سعيد", "Said"], ["نبيل", "Nabil"], ["جمال", "Gamal"], ["حامد", "Hamed"], ["عبد المنعم", "Abd El Moneim"], ["أبو العلا", "Abu El Ela"], ["الدسوقي", "El Desouky"], ["المصري", "El Masry"], ["الطحان", "El Tahhan"], ["الخولي", "El Kholy"], ["عطية", "Attia"], ["شلبي", "Shalaby"], ["مرسي", "Morsy"], ["بكر", "Bakr"], ["عيسى", "Eissa"], ["قنديل", "Kandil"], ["سالم", "Salem"], ["رمضان", "Ramadan"], ["عثمان", "Osman"], ["الألفي", "El Alfy"], ["منصور", "Mansour"], ["البنا", "El Banna"], ["غانم", "Ghanem"], ["شحاتة", "Shehata"], ["درويش", "Darwish"], ["عامر", "Amer"], ["توفيق", "Tawfik"]];
// The English spellings a person may really use: the same name written two or three ways.
const EN_VARIANT = { Mohamed: ["Mohammed", "Muhammad"], Ahmed: ["Ahmad"], Youssef: ["Yousef", "Yusuf"], Abdallah: ["Abdullah", "Abd Allah"], "Abd El Rahman": ["Abdelrahman", "Abd Elrahman"], Mostafa: ["Mustafa"], Hesham: ["Hisham"], Khaled: ["Khalid"], Karim: ["Kareem"], Hussein: ["Hussain"], Fatma: ["Fatima"], "El Sayed": ["Elsayed", "El-Sayed"] };

/** Arabic as people type it fast: no hamza on the alef, ة written as ه. */
const sloppyAr = (s) => s.replace(/[أإآ]/g, "ا").replace(/ة(?=\s|$)/g, "ه");

const SOURCES = [["Facebook", 28], ["Instagram", 14], ["Property Finder", 14], ["Google", 8], ["TikTok", 5], ["WhatsApp", 10], ["Referral", 10], ["Walk-in", 5], ["Call", 6]];
const STAGE_RANK = { new: 0, contacted: 1, interested: 2, viewing: 3, negotiation: 4, reservation: 5, won: 6 };
const CHAIN = ["new", "contacted", "interested", "viewing", "negotiation", "reservation", "won"];

const COMPOUNDS = [
  ["Hyde Park", "New Cairo", "هايد بارك", 1.15], ["Mivida", "New Cairo", "ميفيدا", 1.1], ["Katameya Heights", "New Cairo", "قطامية هايتس", 1.3], ["Fifth Square", "New Cairo", "فيفث سكوير", 1], ["Sodic Eastown", "New Cairo", "إيستاون", 1.05], ["Palm Hills New Cairo", "New Cairo", "بالم هيلز القاهرة الجديدة", 1], ["Lake View", "New Cairo", "ليك فيو", 1.2], ["Taj City", "New Cairo", "تاج سيتي", 0.9],
  ["Allegria", "Sheikh Zayed", "أليجريا", 1.15], ["Beverly Hills", "Sheikh Zayed", "بيفرلي هيلز", 1.05], ["Westown", "Sheikh Zayed", "ويستاون", 1.1], ["Zayed Dunes", "Sheikh Zayed", "زايد دونز", 0.9],
  ["Palm Hills October", "6th of October", "بالم هيلز أكتوبر", 1], ["Zizinia", "6th of October", "زيزينيا", 0.85], ["The Crown", "6th of October", "ذا كراون", 0.9],
  ["Capital Gardens", "New Capital", "كابيتال جاردنز", 0.9], ["Midtown", "New Capital", "ميدتاون", 1],
  ["Marassi", "North Coast", "مراسي", 1.3], ["Hacienda Bay", "North Coast", "هاسيندا باي", 1.1], ["Telal", "North Coast", "تلال", 1],
  ["Madinaty", "Nasr City", "مدينتي", 0.95], [null, "New Cairo", null, 0.8], [null, "Sheikh Zayed", null, 0.8], [null, "Nasr City", null, 0.75]
];
const SQM = { "New Cairo": 52000, "Sheikh Zayed": 58000, "6th of October": 38000, "New Capital": 31000, "North Coast": 68000, "Nasr City": 38000 };
const TYPES = [["apartment", 55], ["villa", 9], ["townhouse", 5], ["twin_villa", 4], ["duplex", 5], ["penthouse", 4], ["studio", 4], ["chalet", 5], ["office", 4]];
const TYPE_AR = { apartment: "شقة", villa: "فيلا", townhouse: "تاون هاوس", twin_villa: "توين هاوس", duplex: "دوبلكس", penthouse: "بنتهاوس", studio: "استوديو", chalet: "شاليه", office: "مكتب" };
const TYPE_EN = { apartment: "apartment", villa: "villa", townhouse: "townhouse", twin_villa: "twin villa", duplex: "duplex", penthouse: "penthouse", studio: "studio", chalet: "chalet", office: "office" };
const FIN_AR = { fully_finished: "تشطيب كامل", semi_finished: "نص تشطيب", super_lux: "سوبر لوكس", ultra_super_lux: "الترا سوبر لوكس", core_and_shell: "على الطوب" };
const FIN_EN = { fully_finished: "fully finished", semi_finished: "semi finished", super_lux: "super lux", ultra_super_lux: "ultra super lux", core_and_shell: "core and shell" };

function generate({ today = "2026-12-12", seed = 20261212 } = {}) {
  const r = rng(seed);
  const int = (lo, hi) => lo + Math.floor(r() * (hi - lo + 1));
  const pick = (a) => a[Math.floor(r() * a.length)];
  const chance = (p) => r() < p;
  const weighted = (pairs) => {
    let t = r() * pairs.reduce((s, [, w]) => s + w, 0);
    for (const [v, w] of pairs) if ((t -= w) < 0) return v;
    return pairs[pairs.length - 1][0];
  };
  const dow = (ago) => (new Date(`${today}T12:00:00Z`).getUTCDay() - ago + 7 * 200) % 7; // 0 = Sunday ... 5 = Friday, 6 = Saturday
  const dayWeight = (ago) => (dow(ago) === 5 ? 0.2 : dow(ago) === 6 ? 0.7 : 1); // Friday is the weekend: little work

  // ---- names: unique, real-looking, Arabic or English, with the spelling variants people really use
  const used = new Set();
  function fullName(female, lang) {
    for (let i = 0; i < 50; i++) {
      const first = pick(female ? FEMALE : MALE);
      const parts = [first, pick(MALE), pick(FAMILY)];
      const shape = r();
      if (shape < 0.15) parts.splice(1, 1); // two parts
      else if (shape > 0.9) parts.push(pick(FAMILY)); // four parts: a double family name
      let name;
      if (lang === "ar") {
        name = parts.map((p) => p[0]).join(" ");
        if (chance(0.12)) name = sloppyAr(name);
      } else {
        name = parts.map((p) => (EN_VARIANT[p[1]] && chance(0.35) ? pick(EN_VARIANT[p[1]]) : p[1])).join(" ");
      }
      if (!used.has(name)) {
        used.add(name);
        return name;
      }
    }
    throw new Error("name pool exhausted");
  }
  const person = (lang) => ({ name: fullName(chance(0.4), lang), lang });

  // ---- people: 1 owner, 1 manager, 4 team leads, 22 brokers, 2 data entry
  const people = [];
  const add = (key, role, lang, extra = {}) => {
    const p = person(lang);
    people.push({ key, role, lang, name: p.name, phone: `0102000${String(people.length + 1).padStart(4, "0")}`, ...extra });
  };
  add("owner", "owner", "ar");
  add("manager", "manager", "en");
  for (let i = 1; i <= 4; i++) add(`tl${i}`, "team_lead", i % 2 ? "ar" : "en");
  for (let i = 1; i <= 22; i++) add(`b${i}`, "broker", chance(0.55) ? "ar" : "en", { team: `tl${(i % 4) + 1}` });
  for (let i = 1; i <= 2; i++) add(`de${i}`, "data_entry", "ar");
  // Lead owners: brokers and team leads. The heavy three get most leads; the last three are new hires with none (the zero case).
  const holders = [...people.filter((p) => p.role === "team_lead").map((p) => [p.key, 2]), ...people.filter((p) => p.role === "broker").map((p, i) => [p.key, i < 3 ? 9 : i >= 19 ? 0 : 4])];

  // ---- unit owners
  const owners = Array.from({ length: 110 }, (_, i) => ({ name: fullName(chance(0.35), chance(0.55) ? "ar" : "en"), phone: `0105552${String(i + 1).padStart(4, "0")}` }));

  // ---- units
  const units = [];
  for (let i = 1; i <= 300; i++) {
    const t = weighted(TYPES);
    const [compound, district, compoundAr, factor] = t === "chalet" ? pick(COMPOUNDS.filter((c) => c[1] === "North Coast")) : pick(COMPOUNDS);
    const rent = t !== "chalet" ? chance(0.22) : chance(0.3);
    const area = { apartment: int(70, 240), villa: int(250, 520), townhouse: int(200, 300), twin_villa: int(260, 380), duplex: int(190, 320), penthouse: int(180, 330), studio: int(35, 70), chalet: int(70, 160), office: int(40, 200) }[t];
    const beds = t === "office" ? null : t === "studio" ? 1 : Math.min(6, Math.max(1, Math.round(area / 55)));
    const egp = Math.round((area * SQM[district] * factor * (0.8 + r() * 0.45)) / 50000) * 50000;
    const primary = !rent && t !== "office" && chance(0.14);
    const cur = rent ? "EGP" : weighted([["EGP", 90], ["USD", 8], ["EUR", 2]]);
    const u = {
      code: `AQP-${String(i).padStart(3, "0")}`, t, area, beds, baths: beds ? Math.max(1, Math.min(beds, int(1, beds))) : null, compound, compoundAr, district,
      fin: primary ? "core_and_shell" : chance(0.1) ? null : pick(Object.keys(FIN_EN)), floor: ["villa", "townhouse", "twin_villa", "chalet"].includes(t) ? 0 : int(0, 12),
      owner: int(0, owners.length - 1), createdAgo: chance(0.2) ? int(91, 140) : int(0, 90), market: primary ? "primary" : "resale",
      st: weighted([["active", 80], ["sold", rent ? 0 : 8], ["archived", 7]])
    };
    if (rent) {
      const monthly = Math.max(5000, Math.round((egp * 0.0035) / 500) * 500);
      if (t === "chalet") { u.rent = monthly * 10; u.rentPeriod = "yearly"; } else u.rent = monthly;
      u.furn = pick(["furnished", "unfurnished"]);
    } else if (cur === "USD") u.sale = Math.max(40000, Math.round(egp / 50 / 5000) * 5000), u.cur = "USD";
    else if (cur === "EUR") u.sale = Math.max(40000, Math.round(egp / 55 / 5000) * 5000), u.cur = "EUR";
    else u.sale = egp;
    if (primary) u.delivery = int(2027, 2030);
    // Features: at most one orientation, up to five others. `other` is a free-text feature the dictionary does not know.
    const orient = FEATURES.filter((f) => f.group === "orientation"), rest = FEATURES.filter((f) => f.group !== "orientation");
    const keys = new Set();
    if (chance(0.4)) keys.add(pick(orient).key);
    for (let k = int(0, 5); k > 0; k--) keys.add(pick(rest).key);
    u.features = [...keys];
    u.text = unitText(u);
    units.push(u);
  }

  function unitText(u) {
    const lang = weighted([["ar", 45], ["en", 40], [null, 15]]);
    const labels = u.features.map((k) => FEATURES.find((f) => f.key === k)).filter(Boolean);
    const place = (l) => (l === "ar" ? u.compoundAr || u.district : u.compound || u.district);
    const dealAr = u.rent ? "للإيجار" : "للبيع", dealEn = u.rent ? "for rent" : "for sale";
    const short = chance(0.5);
    const out = { title: null, description: null };
    if (lang) {
      out.title = lang === "ar"
        ? short ? `${TYPE_AR[u.t]} ${dealAr} في ${place("ar")}` : `${TYPE_AR[u.t]} ${u.fin ? FIN_AR[u.fin] + " " : ""}${u.beds ? u.beds + " غرف " : ""}${dealAr} في ${place("ar")} - ${u.district}${labels[0] ? " - " + labels[0].ar : ""}`
        : short ? `${u.beds ? u.beds + "BR " : ""}${TYPE_EN[u.t]} ${dealEn}` : `${u.fin ? FIN_EN[u.fin].replace(/^./, (c) => c.toUpperCase()) + " " : ""}${u.beds ? u.beds + "-bedroom " : ""}${TYPE_EN[u.t]} ${dealEn} in ${place("en")}, ${u.district}${labels[0] ? " - " + labels[0].en : ""}`;
    }
    const d = r();
    if (d < 0.2) return out; // no description
    const l = lang || pick(["ar", "en"]);
    const n = d < 0.5 ? 1 : d < 0.85 ? 3 : 6;
    const s = l === "ar"
      ? [`${TYPE_AR[u.t]} مساحتها ${u.area} متر في ${place("ar")}.`, labels.length ? `المميزات: ${labels.map((f) => f.ar).join("، ")}.` : "الوحدة جاهزة للمعاينة في أي وقت.", u.fin ? `${FIN_AR[u.fin]}.` : "التشطيب يحدد مع المالك.", "قريبة من الخدمات والمدارس والنادي.", u.market === "primary" ? `الاستلام ${u.delivery} بنظام تقسيط.` : "جاهزة للسكن فورا.", "السعر قابل للتفاوض مع الجاد فقط."]
      : [`${u.area} sqm ${TYPE_EN[u.t]} in ${place("en")}, ${u.district}.`, labels.length ? `Features: ${labels.map((f) => f.en).join(", ")}.` : "Available to view at any time.", u.fin ? `${FIN_EN[u.fin].replace(/^./, (c) => c.toUpperCase())} finishing.` : "Finishing to be confirmed with the owner.", "Close to services, schools and the club.", u.market === "primary" ? `Delivery ${u.delivery}, paid in instalments.` : "Ready to move in.", "Price is negotiable for serious buyers only."];
    let text = "";
    for (const part of s.slice(0, n)) if ((text + " " + part).trim().length <= 590) text = (text + " " + part).trim();
    out.description = text;
    return out;
  }

  // ---- leads
  const leads = [];
  const phones = new Set();
  const phone = () => {
    for (;;) {
      const p = `+20${pick(["10", "11", "12", "15"])}${String(int(0, 99999999)).padStart(8, "0")}`;
      if (!phones.has(p)) return phones.add(p) && p;
    }
  };
  const agoPick = (lo, hi) => {
    for (let i = 0; i < 20; i++) { const a = int(lo, hi); if (chance(dayWeight(a))) return a; }
    return int(lo, hi);
  };
  for (let ref = 1; ref <= 150; ref++) {
    const ago = agoPick(0, 89);
    const age = ago;
    const stage = weighted(age < 7
      ? [["new", 39], ["contacted", 25], ["interested", 15], ["viewing", 8], ["negotiation", 3], ["reservation", 1], ["future_opportunity", 3], ["lost", 4], ["junk", 2]]
      : age < 30
        ? [["new", 13], ["contacted", 19], ["interested", 16], ["viewing", 12], ["negotiation", 6], ["reservation", 3], ["future_opportunity", 6], ["lost", 20], ["junk", 5]]
        : [["new", 5], ["contacted", 12], ["interested", 11], ["viewing", 9], ["negotiation", 6], ["reservation", 3], ["future_opportunity", 6], ["lost", 40], ["junk", 8]]);
    leads.push({
      ref, name: fullName(chance(0.45), chance(0.55) ? "ar" : "en"), phone: phone(), ago, stage,
      who: chance(0.07) ? null : weighted(holders), source: weighted(SOURCES), lost: stage === "lost" ? pick(["price", "budget", "location", "bought_elsewhere", "no_answer"]) : null
    });
  }
  // The same name on two different people (two phones): the lookup must not merge them.
  leads[76].name = leads[4].name;
  leads[110].name = leads[19].name;

  // Deals: signed/paid ones move their lead to won; the lead starts at negotiation and the deal moves it, as the app does.
  const open = (l) => !["won", "lost", "junk"].includes(l.stage);
  const dealPlan = [
    ["primary", "signed"], ["primary", "signed"], ["primary", "signed"], ["primary", "signed"], ["primary", "pending"], ["primary", "pending"], ["primary", "cancelled"],
    ["resale", "paid"], ["resale", "paid"], ["resale", "paid"], ["resale", "paid"], ["resale", "paid"], ["resale", "signed"], ["resale", "pending"], ["resale", "cancelled"],
    ["rent", "paid"], ["rent", "paid"], ["rent", "paid"], ["rent", "pending"], ["resale-usd", "paid"], ["resale-eur", "paid"]
  ];
  const dealLeads = leads.filter((l) => l.who && l.ago >= 4 && l.ago <= 85 && l.stage !== "junk");
  const free = units.filter((u) => u.st === "active");
  const deals = [];
  for (const [kind, status] of dealPlan) {
    const lead = dealLeads.splice(int(0, dealLeads.length - 1), 1)[0];
    const match = free.find((u) => (kind === "primary" ? u.market === "primary" : kind === "rent" ? u.rent : kind === "resale-usd" ? u.cur === "USD" && !u.rent : kind === "resale-eur" ? u.cur === "EUR" && !u.rent : !u.rent && u.market === "resale" && !u.cur));
    if (!lead || !match) continue;
    free.splice(free.indexOf(match), 1);
    match.st = "active"; // createDeal marks it sold for a signed or paid deal
    lead.stage = status === "signed" || status === "paid" ? "won" : "negotiation";
    deals.push({ ref: lead.ref, unit: match.code, status, closer: lead.who, ago: Math.max(0, lead.ago - int(2, Math.max(2, lead.ago - 1))), pct: pick([1.5, 2, 2.5]), market: match.market });
  }

  // Follow-ups on open leads are calls only: overdue (ago > 0) or coming (ago < 0). Showings are calendar bookings, never a follow-up kind.
  for (const l of leads) {
    if (!open(l) || !l.who) continue;
    if (chance(0.6)) l.fu = { kind: "call", ago: chance(0.3) ? int(1, 12) : -int(0, 30), hour: int(9, 19) };
  }

  // ---- events: stage moves, calls ("contacted") and showings ("follow_up_done"), after each lead's creation and never in the future
  const events = [];
  const callsBy = { new: [0, 1], contacted: [1, 3], interested: [2, 5], viewing: [3, 6], negotiation: [4, 8], reservation: [4, 8], won: [4, 8], lost: [1, 4], junk: [1, 1], future_opportunity: [1, 3] };
  const dayAfter = (l) => { for (let i = 0; i < 15; i++) { const a = l.ago - int(0, Math.min(l.ago, 30)); if (chance(dayWeight(a))) return a; } return l.ago; };
  for (const l of leads) {
    if (!l.who) continue;
    const rank = STAGE_RANK[l.stage];
    let at = l.ago;
    if (rank !== undefined) {
      for (let i = 1; i <= Math.min(rank, 5); i++) { at = Math.max(0, at - int(0, 6)); events.push({ ref: l.ref, who: l.who, kind: "stage", data: { from: CHAIN[i - 1], to: CHAIN[i] }, ago: at, hour: int(9, 19) }); }
    } else if (l.stage === "lost") events.push({ ref: l.ref, who: l.who, kind: "stage", data: { from: "contacted", to: "lost", reason: l.lost }, ago: Math.max(0, l.ago - int(1, 20)), hour: int(9, 19) });
    const [lo, hi] = callsBy[l.stage] || [0, 1];
    for (let n = int(lo, hi); n > 0; n--) events.push({ ref: l.ref, who: l.who, kind: "contacted", data: { outcome: chance(0.75) ? "answered" : "no_answer" }, ago: dayAfter(l), hour: int(9, 19) });
    const shows = ["viewing", "negotiation", "reservation", "won"].includes(l.stage) ? int(1, 3) : l.stage === "interested" && chance(0.25) ? 1 : 0;
    for (let n = shows; n > 0; n--) events.push({ ref: l.ref, who: l.who, kind: "follow_up_done", data: { kind: "viewing" }, ago: dayAfter(l), hour: int(10, 18) });
  }

  // ---- viewings in the calendar: past (done or cancelled) and coming (proposed or confirmed), on leads that are far enough along
  const viewings = [];
  for (const l of leads.filter((x) => x.who && ["viewing", "negotiation", "interested"].includes(x.stage))) {
    if (!chance(0.7)) continue;
    const future = chance(0.5);
    const ago = future ? -int(0, 30) : int(1, Math.min(60, l.ago));
    if (!chance(dayWeight(ago))) continue;
    viewings.push({ ref: l.ref, who: l.who, ago, hour: int(10, 19), status: future ? pick(["proposed", "confirmed", "confirmed"]) : pick(["confirmed", "confirmed", "confirmed", "cancelled", "reschedule"]), place: pick(["Gate 1", "Gate 2", "Sales office", "Club entrance", "Unit"]) });
  }

  // ---- cold-call sheets: lists of people to call, worked over the days after each sheet came in. Each row has its calls in order.
  // A call is { status, ago, hour } (call_back also has days: the callback is that many days after the call). Never in the future.
  const callers = people.filter((p) => p.role === "broker").slice(0, 14).map((p) => p.key);
  const AREAS = ["New Cairo", "Sheikh Zayed", "الشيخ زايد", "6th of October", "Madinaty", "مدينتي", "التجمع الخامس", "North Coast", ""];
  const cold = [["Sheikh Zayed owners", 80, 140], ["New Cairo expired listings", 45, 90], ["Facebook form leftovers", 20, 60], ["Maadi and Heliopolis", 8, 40], ["Fresh list, nothing called yet", 1, 15]].map(([title, ago, n], si) => ({
    title, ago,
    rows: Array.from({ length: n }, (_, i) => {
      const worked = si < 4 && chance(0.6);
      const calls = [];
      if (worked) {
        let at = ago - int(0, Math.min(ago, 6));
        for (let k = chance(0.3) ? 2 : 1; k > 0 && at >= 0; k--) {
          const status = weighted([["no_answer", 35], ["call_back", 22], ["not_interested", 22], ["wrong_number", 10], ["do_not_contact", 4], ["no_answer", 7]]);
          calls.push({ status, ago: at, hour: int(9, 19), days: status === "call_back" ? int(1, 5) : 0 });
          if (status !== "no_answer" && status !== "call_back") break; // the other results end the row: it cannot be called again
          at = Math.max(0, at - int(1, 8));
        }
      }
      return { name: fullName(chance(0.4), chance(0.5) ? "ar" : "en"), phone: phone().replace("+", ""), area: pick(AREAS), assigned: pick(callers), calls };
    })
  }));

  // ---- primary projects: developers (made-up names), phases, plans and offers written as the lines a broker writes in the notes.
  // Prices are invented. Some projects have no offers, some offers have no size, one is sold out, one is only launching.
  const DEVELOPERS = [["نايل كرست للتطوير", "Nile Crest Developments"], ["دلتا سكاي لاين", "Delta Skyline"], ["بوابة الأهرام العقارية", "Pyramid Gate Properties"], ["المراسم للإسكان", "Al Maraseem Homes"], ["أوركيد أوربان", "Orchid Urban"], ["خليج الصحراء", "Sahara Bay Estates"], ["كايرو ميريديان", "Cairo Meridian"]];
  const OFFER_TYPES = [["شقة", "apartment", 90, 230], ["شقة", "apartment", 90, 230], ["شقة", "apartment", 90, 230], ["فيلا", "villa", 250, 450], ["دوبلكس", "duplex", 190, 300], ["مكتب", "office", 40, 120], ["استوديو", "studio", 40, 70]];
  const money = (n) => Math.round(n).toLocaleString("en");
  const projects = COMPOUNDS.filter((c) => c[0]).map(([nameEn, district, nameAr, factor], pi) => {
    const dev = pick(DEVELOPERS);
    const status = pi === 3 ? "sold_out" : pi === 7 ? "launching" : weighted([["selling", 80], ["launching", 12], ["sold_out", 8]]);
    const noOffers = pi === 5 || pi === 12; // a project nobody wrote prices for
    const noSizes = pi === 9 || pi === 14; // prices without sizes: Ask must say so
    const types = new Set();
    const lines = [];
    const offerCount = noOffers ? 0 : int(2, 6);
    for (let i = 0; i < offerCount; i++) {
      const [word, type, lo, hi] = pick(OFFER_TYPES);
      types.add(type);
      const area = int(lo, hi), beds = type === "office" || type === "studio" ? null : Math.min(5, Math.max(1, Math.round(area / 55)));
      const price = Math.round((area * SQM[district] * factor * 0.85) / 50000) * 50000;
      const downPct = pick([5, 10, 10, 15, 20]), years = pick([5, 6, 7, 8, 9, 10]);
      const monthly = Math.round((price * (1 - downPct / 100)) / (years * 12) / 500) * 500;
      lines.push(`${word}${beds ? " " + beds + " غرف" : ""}${noSizes ? "" : " " + area + " م"} سعرها = ${money(price)} مقدم ${downPct}% = ${money((price * downPct) / 100)}${chance(0.5) ? " قسط شهري = " + money(monthly) : ""} على ${years} سنين`);
    }
    const year = chance(0.15) ? null : int(2027, 2031);
    return {
      name: nameAr || nameEn, name_en: nameEn, compound: nameEn, district, developer: dev, status,
      delivery_year: year, delivery_quarter: year && chance(0.7) ? int(1, 4) : null, maintenance_pct: chance(0.4) ? null : pick([8, 10, 12]),
      notes: lines.join("\n"), features: [...new Set(Array.from({ length: int(1, 5) }, () => pick(FEATURES.filter((f) => f.group !== "orientation")).key))], area_acres: chance(0.2) ? null : int(20, 900),
      phases: Array.from({ length: pick([0, 0, 1, 2, 3]) }, (_, k) => ({ name: `Phase ${k + 1}`, status: k === 0 && status === "selling" ? "sold_out" : "selling", delivery_year: (year || 2028) + k })),
      plans: Array.from({ length: pick([1, 2, 3]) }, (_, k) => ({ name: ["خطة 5 سنين", "خطة 8 سنين", "كاش"][k], down_payment_pct: [10, 5, 100][k], years: [5, 8, 0][k], frequency: pick(["quarterly", "monthly"]), discount_pct: k === 2 ? 15 : pick([0, 0, 3, 5]) })),
      property_types: [...types], bedrooms: [...new Set(lines.map((l) => Number((l.match(/(\d) غرف/) || [])[1])).filter(Boolean))]
    };
  });

  return { today, people, owners, units, leads, events, viewings, deals, cold, projects, dow, holders: holders.filter(([, w]) => w > 0).map(([k]) => k) };
}

module.exports = { generate, WORDS: { MALE, FEMALE, FAMILY, TYPE_AR, TYPE_EN, FIN_AR, FIN_EN } };
