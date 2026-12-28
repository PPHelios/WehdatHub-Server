// scripts/build-sample-offices.js — Makes data/sample-offices.json: the four sample offices new people can look around in
// (solo and team, each in Arabic and in English). A smaller cut of the large Aqar Prime set, run through the app's own
// paths on an in-memory database, then read back table by table. services/sampleOffice.js loads the file.
// Usage: node scripts/build-sample-offices.js   (needs the dev dependencies; run it after a change to the set or to a table it uses)
"use strict";

const crypto = require("crypto");
const { fork } = require("child_process");
const fs = require("fs");
const path = require("path");
const { WORDS, generate } = require("../tests/fixtures/aqar-prime/large");
const { FEATURES } = require("../domain/features");

const OUT = path.join(__dirname, "..", "data", "sample-offices.json");
const BASE_DAY = "2026-12-23";
const NOW = new Date(`${BASE_DAY}T12:30:00+02:00`);
const SIZES = { solo: { units: 26, leads: 30, sheets: [[0, 14]] }, team: { units: 48, leads: 64, sheets: [[0, 24], [4, 12]] } };
const OFFICES = [
  { key: "solo-ar", kind: "solo", lang: "ar", name: "عقارات كريم الشافعي" },
  { key: "solo-en", kind: "solo", lang: "en", name: "Karim El Shafey Real Estate" },
  { key: "team-ar", kind: "team", lang: "ar", name: "النيل للتسويق العقاري" },
  { key: "team-en", kind: "team", lang: "en", name: "Nile View Realty" }
];
const TEAM = [
  ["owner", "owner", "كريم الشافعي", "Karim El Shafey"], ["manager", "manager", "نهى عبد العزيز", "Noha Abd El Aziz"], ["tl1", "team_lead", "طارق الجندي", "Tarek El Gendy"],
  ["b1", "broker", "سلمى فريد", "Salma Farid"], ["b2", "broker", "عمر زكي", "Omar Zaki"], ["b3", "broker", "ياسمين السيد", "Yasmin El Sayed"], ["b4", "broker", "مصطفى الغمري", "Mostafa El Ghamry"],
  ["de1", "data_entry", "هبة محمود", "Heba Mahmoud"]
];

/* ---------- words: every name and text in one language ---------- */

/** Texts the seeds write in one language: [Arabic, English]. */
const TEXTS = [
  ["شقق التجمع تحت ٨ مليون", "New Cairo apartments under 8M"], ["فيلات الشيخ زايد", "Villas in Sheikh Zayed"], ["إيجار مفروش في مدينة نصر", "Furnished rentals in Nasr City"], ["شاليهات الساحل الشمالي", "North Coast chalets"],
  ["نورهان عبد المنعم", "Nourhan Abd El Moneim"], ["عبد الرحمن إبراهيم الدسوقي", "Abd El Rahman Ibrahim El Desouky"], ["مريم صلاح الدين", "Mariam Salah El Din"], ["حسام أيمن البنا", "Hossam Ayman El Banna"],
  ["زياد طارق شلبي", "Ziad Tarek Shalaby"], ["رضوى هاني عطية", "Radwa Hany Attia"], ["أبو بكر شريف قنديل", "Abu Bakr Sherif Kandil"], ["دينا ماجد الألفي", "Dina Maged El Alfy"],
  ["يوسف عامر توفيق", "Youssef Amer Tawfik"], ["هبة محمود الخولي", "Heba Mahmoud El Kholy"], ["عمر فتحي غانم", "Omar Fathy Ghanem"], ["سلمى كريم المصري", "Salma Karim El Masry"], ["ملك وائل عيسى", "Malak Wael Eissa"],
  ["رسالة من ليد: بيدور على ٣ نوم جنب مدرسة، الميزانية حوالي ٦ مليون.", "Forwarded from the client: looking for 3 bedrooms near a school, budget around 6 million."],
  ["المالك بيقول السعر نزل ٢٠٠ ألف، محتاج يتحدث في السيستم.", "The owner says the price dropped by 200,000. Update it here."],
  ["وحدة جديدة من صديق: دوبلكس في ميفيدا ٢٤٠ متر، اطلب الصور.", "New unit from a friend: duplex in Mivida, 240 m, ask for photos."],
  ["عميل عايز معاينة يوم الخميس بعد الضهر في زايد.", "A client wants a showing on Thursday afternoon in Zayed."],
  ["ليد جديد ليك", "New lead for you"], ["كلّمه خلال ساعة.", "Call within the hour."], ["متابعة جه وقتها", "Follow-up due"], ["فيه مكالمة مطلوبة النهارده.", "A call is due today."],
  ["معاينة النهارده", "Showing today"], ["أكّد الميعاد مع الليد.", "Confirm the time with the client."], ["وحدة جديدة مناسبة", "New matching unit"], ["فيه وحدة تناسب طلب ليد عندك.", "A unit fits a client request."],
  ["الليد عايز خصم أكبر. نقدر نقدمه؟", "The client asks for a bigger discount. Can we offer it?"], ["محتاج مساعدة في التفاوض مع الليد ده.", "I need help negotiating with this client."],
  ["ملاك الشيخ زايد", "Sheikh Zayed owners"], ["قايمة جديدة لسه محدش كلمها", "Fresh list, nothing called yet"], ["مش مهتم دلوقتي", "Not interested for now"],
  ["المرحلة الأولى", "Phase 1"], ["المرحلة التانية", "Phase 2"], ["المرحلة التالتة", "Phase 3"], ["خطة 5 سنين", "5-year plan"], ["خطة 8 سنين", "8-year plan"], ["كاش", "Cash"], ["خطة 8 سنوات", "8-year plan"]
];
/** A text of the seeds that is not one of the pairs as written there. */
const SAME_AS = {
  "محتاج مساعدة في التفاوض مع العميل ده.": "I need help negotiating with this client."
};
/** The project price lines are read by the app in Arabic, so the English offices get theirs translated after that. */
const LINE_WORDS = [[/ (\d) غرف/g, ", $1 bedrooms"], [/ (\d+) م(?= )/g, ", $1 m²"], [/ سعرها = /g, ", price "], [/ مقدم ([\d.]+%) = /g, ", down payment $1 = "], [/ قسط شهري = /g, ", monthly instalment "], [/ على (\d+) سنين/g, ", over $1 years"],
  ...Object.entries(WORDS.TYPE_AR).map(([k, ar]) => [new RegExp(ar, "g"), WORDS.TYPE_EN[k].replace(/^./, (c) => c.toUpperCase())])];
const DROP = new Set(["Aqar Prime test campaign", "Aqar Prime large test deal"]);
const pairOf = new Map();
for (const [ar, en] of TEXTS) { pairOf.set(ar, [ar, en]); pairOf.set(en, [ar, en]); }
for (const [text, en] of Object.entries(SAME_AS)) pairOf.set(text, pairOf.get(en));

const NAMES = [...WORDS.MALE, ...WORDS.FEMALE];
/** Full names in both languages, no two alike, the same every run. */
function namer() {
  let n = 0;
  return () => {
    const i = n++;
    const first = NAMES[(i * 7 + 3) % NAMES.length], middle = WORDS.MALE[(i * 5 + 1 + Math.floor(i / NAMES.length)) % WORDS.MALE.length], last = WORDS.FAMILY[(i * 3 + 2) % WORDS.FAMILY.length];
    const parts = i % 4 === 0 || first === middle ? [first, last] : [first, middle, last];
    return { ar: parts.map((p) => p[0]).join(" "), en: parts.map((p) => p[1]).join(" ") };
  };
}

function unitText(u, lang) {
  const ar = lang === "ar";
  const type = ar ? WORDS.TYPE_AR[u.t] : WORDS.TYPE_EN[u.t];
  const place = ar ? u.compoundAr || DISTRICT_AR[u.district] : u.compound || u.district;
  const beds = u.beds && u.t !== "studio" ? (ar ? `${u.beds} نوم ` : `${u.beds}-bedroom `) : "";
  const features = u.features.map((k) => FEATURES.find((f) => f.key === k)).filter(Boolean).map((f) => (ar ? f.ar : f.en));
  const fin = u.fin && (ar ? WORDS.FIN_AR[u.fin] : WORDS.FIN_EN[u.fin]);
  const cap = (s) => s.replace(/^./, (c) => c.toUpperCase());
  return {
    title: ar ? `${type} ${beds}${u.rent ? "للإيجار" : "للبيع"} في ${place}` : cap(`${beds}${type} for ${u.rent ? "rent" : "sale"} in ${place}`),
    description: (ar
      ? [`${type} ${u.area} متر في ${place}${fin ? `، ${fin}` : ""}.`, features.length && `المميزات: ${features.join("، ")}.`, "المعاينة بميعاد."]
      : [`${cap(type)}, ${u.area} m² in ${place}${fin ? `, ${fin}` : ""}.`, features.length && `Features: ${features.join(", ")}.`, "Showings by appointment."]).filter(Boolean).join(" ")
  };
}
const DISTRICT_AR = { "New Cairo": "التجمع", "Sheikh Zayed": "الشيخ زايد", "6th of October": "أكتوبر", "New Capital": "العاصمة الإدارية", "North Coast": "الساحل الشمالي", "Nasr City": "مدينة نصر" };
const DISTRICT_EN = { "القاهرة الجديدة": "New Cairo", ...Object.fromEntries(Object.entries(DISTRICT_AR).map(([en, ar]) => [ar, en])) };

/* ---------- the smaller cut of the large set ---------- */

function cut({ key, kind, lang }) {
  const g = generate({ today: BASE_DAY });
  const size = SIZES[kind];
  const name = namer();
  const say = (n) => n[lang];
  const solo = kind === "solo";
  const nth = OFFICES.findIndex((o) => o.key === key); // phones differ between the offices: a person has one account
  const people = (solo ? [["b1", "owner", "كريم الشافعي", "Karim El Shafey"]] : TEAM).map(([key, role, ar, en], i) => ({
    key, role, lang, name: lang === "ar" ? ar : en, phone: `0102000${nth}${String(i + 1).padStart(3, "0")}`, ...(role === "broker" ? { team: "tl1" } : {})
  }));
  const holders = solo ? ["b1"] : ["b1", "b1", "b2", "b2", "b3", "b4", "tl1"];
  const holderOf = (who) => who && holders[[...who].reduce((n, c) => n + c.charCodeAt(0), 0) % holders.length];

  // Deals first: the units and leads they need, then the newest of the rest.
  const wanted = { signed: 2, paid: solo ? 3 : 6, pending: 2, cancelled: 1 };
  const deals = g.deals.filter((d) => wanted[d.status]-- > 0);
  const units = g.units.filter((u) => deals.some((d) => d.unit === u.code));
  // Keep 5+ active resale units in the same place(s) so "Prices per m²" is populated.
  for (const place of solo ? ["Mivida"] : ["Mivida", "Sheikh Zayed", "Marassi"]) {
    for (const u of g.units.filter((x) => x.st === "active" && !x.cur && x.market === "resale" && !x.rent && (x.compound || x.district) === place).slice(0, 6)) {
      if (!units.includes(u)) units.push(u);
    }
  }
  for (const u of g.units.filter((x) => x.st === "active" && !x.cur)) if (units.length < size.units && !units.includes(u)) units.push(u);
  const leads = g.leads.filter((l) => deals.some((d) => d.ref === l.ref));
  for (const l of [...g.leads].sort((a, b) => a.ago - b.ago)) if (leads.length < size.leads && !leads.includes(l) && l.stage !== "junk" && (l.who || !solo)) leads.push(l);
  const unitCode = new Map(units.map((u, i) => [u.code, `AQP-${String(i + 1).padStart(3, "0")}`]));
  const ref = new Map(leads.sort((a, b) => b.ago - a.ago).map((l, i) => [l.ref, i + 1]));
  const owners = Array.from({ length: solo ? 9 : 16 }, (_, i) => ({ name: say(name()), phone: `0105552${nth}${String(i + 1).padStart(3, "0")}` }));
  const move = (list) => list.filter((x) => ref.has(x.ref)).map((x) => ({ ...x, ref: ref.get(x.ref), who: holderOf(x.who) }));
  const names = new Map();
  const nameOf = (r) => names.get(r) || names.set(r, say(name())).get(r);
  const cold = size.sheets.map(([i, n]) => ({ ...g.cold[i], rows: g.cold[i].rows.slice(0, n).map((r) => ({ ...r, name: say(name()), area: lang === "ar" ? "الشيخ زايد" : "Sheikh Zayed", assigned: holderOf(r.assigned) })) }));
  const projects = g.projects.filter((p) => units.some((u) => u.market === "primary" && u.compound === p.compound)).slice(0, solo ? 2 : 5);
  return {
    people, owners, cold,
    alias: solo ? { manager: "b1", owner: "b1" } : {},
    creators: solo ? people : people.filter((p) => ["broker", "team_lead", "data_entry"].includes(p.role)),
    units: units.map((u, i) => ({ ...u, code: unitCode.get(u.code), owner: i % owners.length, text: unitText(u, lang) })),
    leads: move(leads.map((l) => ({ ...l, name: nameOf(l.ref) }))),
    events: move(g.events), viewings: move(g.viewings),
    deals: deals.map((d) => ({ ...d, ref: ref.get(d.ref), unit: unitCode.get(d.unit), closer: holderOf(d.closer) })),
    projects: projects.map((p) => ({ ...p, developer: lang === "ar" ? p.developer : [p.developer[1], p.developer[1]], name: lang === "ar" ? p.name : p.name_en }))
  };
}

/* ---------- reading it back ---------- */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UUIDS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const SKIP = new Set(["operation_logs", "audit_logs", "search_log", "ai_call_logs", "notification_log", "crm_jobs"]);

async function dump(pool, agencyId) {
  const { rows: cols } = await pool.query(`SELECT c.table_name AS t, c.column_name AS c, c.data_type AS type, c.is_generated = 'ALWAYS' AS gen FROM information_schema.columns c
    JOIN information_schema.tables x ON x.table_schema = c.table_schema AND x.table_name = c.table_name WHERE c.table_schema = 'public' AND x.table_type = 'BASE TABLE' ORDER BY c.table_name, c.ordinal_position`);
  const tables = Map.groupBy(cols, (c) => c.t);
  const out = {};
  for (const [t, list] of tables) {
    if (SKIP.has(t)) continue;
    const key = t === "agencies" ? "id" : list.some((c) => c.c === "agency_id") && "agency_id";
    if (!key) continue;
    const { rows } = await pool.query(`SELECT to_jsonb(x) AS r FROM "${t}" x WHERE ${key} = $1 ORDER BY ${t === "cold_call_rows" ? "created_at, row_num" : "ctid"}`, [agencyId]);
    if (rows.length) out[t] = { columns: list.filter((c) => !c.gen).map((c) => c.c), rows: rows.map((x) => x.r) };
  }
  const { rows: openRows } = await pool.query(
    `SELECT to_jsonb(o) AS r FROM share_link_opens o JOIN share_links s ON s.token_hash = o.token_hash WHERE s.agency_id = $1 ORDER BY o.opened_at, o.id`,
    [agencyId]
  );
  if (openRows.length) out.share_link_opens = { columns: tables.get("share_link_opens").filter((c) => !c.gen).map((c) => c.c), rows: openRows.map((x) => x.r) };
  return out;
}

const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
const uuidOf = (s) => { const h = sha(s); return `5a3e0000-${h.slice(0, 4)}-4${h.slice(4, 7)}-8${h.slice(7, 10)}-${h.slice(10, 22)}`; };

/** One office: seeded in a database of its own, then its rows with everything that differs between runs or offices replaced. */
async function buildOffice(o) {
  const phones = new Map();
  const started = Date.now();
  const { createTestDb } = require("../tests/harness/db");
  const { pool } = await createTestDb();
  const { rows } = await pool.query("INSERT INTO agencies (name, slug, code_prefix, plan, approval, team_style, paid_until, referral_code) VALUES ($1, $2, 'AQP', $3, 'approved', 'shared', $4, $5) RETURNING id", [o.name, `sample-${o.key}`, o.kind === "solo" ? "solo" : "office", new Date(NOW.getTime() + 240 * 86400000), `SAMPLE${OFFICES.indexOf(o) + 1}`]);
  const agencyId = rows[0].id;
  const data = cut(o);
  await require("./seed-aqar-prime-large").seedLarge(pool, agencyId, { now: NOW, data });
  await require("./seed-staging-extras").seedExtras(pool, agencyId, { now: NOW, selfPhones: [`2${data.people.find((p) => p.key === "b1").phone}`] });
  await require("../services/commissions").syncAgency(pool, agencyId); // the pages add a missing row when they open, which the sample can't
  const tables = await dump(pool, agencyId);
  // Areas and compounds are the same everywhere, but not their ids: kept by name, looked up again when the offices are loaded.
  const areas = new Map((await pool.query("SELECT id, 'area:' || name_key AS ref FROM areas UNION ALL SELECT id, 'place:' || name_key FROM map_places")).rows.map((a) => [a.id, a.ref]));
  await pool.end();

  // The same file every run: ids and tokens come from the row's place, and a time the database filled in is the set's own "now".
  // Phones ring nowhere (0140 is no operator's code), and every text is in the office's language.
  const phone = (digits) => phones.get(digits) || phones.set(digits, `14000${OFFICES.indexOf(o) + 1}${String(phones.size + 1).padStart(4, "0")}`).get(digits);
  const newId = new Map([[agencyId, uuidOf(`agency-${o.key}`)]]);
  for (const [t, x] of Object.entries(tables)) x.rows.forEach((r, i) => { if (UUID.test(r.id) && !newId.has(r.id)) newId.set(r.id, uuidOf(`${o.key}-${t}-${i}`)); });
  const filledIn = (v) => /^\d{4}-\d\d-\d\dT/.test(v) && !/:00[+Z]/.test(v.replace(/\.\d+/, "")) && Math.abs(new Date(v) - started) < 600000;
  const convert = (v) => {
    if (Array.isArray(v)) return v.map(convert);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, convert(x)]));
    if (typeof v !== "string") return v;
    if (areas.has(v)) return areas.get(v);
    if (filledIn(v)) return NOW.toISOString();
    if (DROP.has(v)) return null;
    if (o.lang === "en" && /سعرها = /.test(v)) return LINE_WORDS.reduce((text, [from, to]) => text.replace(from, to), v);
    const pair = pairOf.get(v);
    if (pair) return pair[o.lang === "ar" ? 0 : 1];
    return v.replace(UUIDS, (id) => newId.get(id) || id).replace(/(\+?20|\b0)(1[0125]\d{8})(?!\d)/g, (_, pre, digits) => pre + phone(digits));
  };
  const linkTokens = new Map();
  if (tables.share_links) tables.share_links.rows.forEach((r, i) => linkTokens.set(r.token_hash, sha(`sample-${o.key}-share_links-${i}-token_hash`)));
  for (const [t, x] of Object.entries(tables)) {
    x.rows = x.rows.map((r, i) => {
      const row = convert(r);
      if (typeof row.id === "number") row.id += OFFICES.indexOf(o) * 100000; // counted from 1 in each office's own database
      if (row.expires_at) row.expires_at = `${row.expires_at.slice(0, 10)}T00:00:00Z`;
      if (t === "listings" && o.lang === "en") {
        if (row.compound_en) row.compound = row.compound_en;
        if (DISTRICT_EN[row.district]) row.district = DISTRICT_EN[row.district];
      }
      if (t === "share_link_opens") row.token_hash = linkTokens.get(row.token_hash) || sha(`sample-${o.key}-${t}-${i}-token_hash`);
      else for (const c of ["token_hash", "code_hash"]) if (row[c]) row[c] = sha(`sample-${o.key}-${t}-${i}-${c}`);
      return row;
    });
  }
  spread(tables, o);
  pictures(tables);
  // Who a person looks through: the first of each role.
  const people = {};
  for (const b of tables.brokers.rows) people[b.role] ||= b.id;
  console.log(o.key, data.units.length, "units", data.leads.length, "leads", data.deals.length, "deals");
  return { office: { key: o.key, kind: o.kind, lang: o.lang, agencyId: newId.get(agencyId), people }, tables };
}

async function main() {
  process.env.PUBLIC_BASE_URL ||= "http://localhost:3000";
  const one = OFFICES.find((o) => o.key === process.argv[2]);
  if (one) return process.send(await buildOffice(one));
  const offices = [], tables = {};
  for (const o of OFFICES) {
    // Each in a process of its own: the app's modules remember the places of the first database they saw.
    const built = await new Promise((resolve, reject) => fork(__filename, [o.key]).on("message", resolve).on("exit", (code) => reject(new Error(`${o.key}: exit ${code}`))));
    offices.push(built.office);
    for (const [t, x] of Object.entries(built.tables)) (tables[t] ||= { columns: x.columns, rows: [] }).rows.push(...x.rows);
  }
  const text = `{"baseDay":${JSON.stringify(BASE_DAY)},"offices":${JSON.stringify(offices)},"tables":{\n${Object.entries(tables)
    .map(([t, x]) => `${JSON.stringify(t)}:{"columns":${JSON.stringify(x.columns)},"rows":[\n${x.rows.map((r) => JSON.stringify(x.columns.map((c) => r[c] ?? null))).join(",\n")}\n]}`).join(",\n")}\n}}\n`;
  fs.writeFileSync(OUT, text);
  console.log(Object.fromEntries(Object.entries(tables).map(([t, x]) => [t, x.rows.length])), `${Math.round(text.length / 1024)} KB`);
}

/** The staging set puts nearly everything on today. Here some stays on today and the rest fills the next two weeks, also for the owner and the manager. */
function spread(tables, o) {
  const at = (days, hour) => new Date(Date.parse(`${BASE_DAY}T${String(hour).padStart(2, "0")}:00:00+02:00`) + days * 86400000).toISOString();
  const today = (v) => v && v.slice(0, 10) === BASE_DAY;
  const heads = o.kind === "team" ? tables.brokers.rows.filter((b) => ["owner", "manager"].includes(b.role)).map((b) => b.id) : [];
  tables.viewings.rows.filter((v) => today(v.starts_at)).forEach((v, i) => {
    v.starts_at = at(i % 3 ? 1 + ((i * 5) % 13) : 0, i % 3 ? 11 + (i % 7) : 16 + (i % 5));
    if (i >= heads.length * 2) return;
    v.broker_id = heads[i % heads.length];
    tables.leads.rows.find((l) => l.id === v.lead_id).assigned_broker_id = v.broker_id;
  });
  tables.leads.rows.filter((l) => today(l.next_follow_up_at)).forEach((l, i) => { if (i % 3) l.next_follow_up_at = at(1 + ((i * 4) % 11), 10 + (i % 8)); });
}

/** Our own files under web/static/sample/units: how many there are of each. */
const PHOTOS = { building: 2, villa: 2, chalet: 1, office: 1, living: 3, kitchen: 2, bedroom: 2, bath: 2 };
const ROOMS = ["living", "kitchen", "bedroom", "bath"];
const OUTSIDE = { villa: "villa", townhouse: "villa", twin_villa: "villa", chalet: "chalet", office: "office" };
/** A unit's picture: the outside first, then its rooms, varied by its code. */
const PICTURE = (u, position) => {
  const kind = position === 0 ? OUTSIDE[u.property_type] || "building" : ROOMS[position - 1];
  const look = Number(String(u.code).replace(/\D/g, "")) + position;
  return `sample/units/${kind}-${(look % PHOTOS[kind]) + 1}.webp`;
};
/** Unit photos by type (five each), and one person with a photo; the others show their initials. */
function pictures(tables) {
  const unit = new Map(tables.listings.rows.map((l) => [l.id, l]));
  tables.listing_images.rows = tables.listing_images.rows.filter((i) => i.position < 5);
  for (const i of tables.listing_images.rows) i.url = PICTURE(unit.get(i.listing_id), i.position);
  const lead = TEAM.find(([key]) => key === "tl1").slice(2);
  for (const b of tables.brokers.rows) b.avatar_path = lead.includes(b.name) ? "sample/people/person-1.webp" : null;
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });

module.exports = { OUT };
