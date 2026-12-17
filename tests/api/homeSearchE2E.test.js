// tests/api/homeSearchE2E.test.js - Home search / assistant box, end to end over HTTP (POST /api/v1/assistant/query + /confirm + /cancel).
// Own seed: one agency, owner/manager/team lead and four brokers with compound Arabic/English names; leads, calls, showings,
// follow-ups and viewings spread over 0, 1, 3, 6, 10 and 20 days before "now" (Sat 2026-12-05 12:00 Cairo) so every window gives a different number.
// Expected numbers are counted from the seed table below, never from the code under test. Where the product is wrong the
// assertion stays correct and the case is listed in KNOWN (test.failing) with the reason.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");

jest.setTimeout(180000);

const AGENCY = "a0000000-0000-0000-0000-00000000000a";
const OTHER = "b0000000-0000-0000-0000-00000000000b";
let h;
// Everything printed during the run (console.* and raw stdout/stderr writes, minus this file's own [e2e] trace) - section 5 scans it for client PII.
const PRINTED = [];
const keepPrinted = (a) => { const t = a.map((x) => (typeof x === "string" ? x : x instanceof Error ? x.stack : JSON.stringify(x))).join(" "); if (!t.startsWith("[e2e]")) PRINTED.push(t); };
const restoreOut = [];
beforeAll(() => {
  for (const m of ["log", "info", "warn", "error", "debug"]) restoreOut.push(jest.spyOn(console, m).mockImplementation((...a) => keepPrinted(a)));
  for (const s of [process.stdout, process.stderr]) { const real = s.write.bind(s); restoreOut.push(jest.spyOn(s, "write").mockImplementation((c, ...r) => { if (String(c).startsWith("[e2e]")) return real(c, ...r); keepPrinted([String(c)]); return true; })); }
});
afterAll(() => restoreOut.forEach((r) => r.mockRestore()));
beforeAll(() => jest.useFakeTimers({ now: new Date("2026-12-05T10:00:00Z"), doNotFake: ["nextTick", "setImmediate", "clearImmediate", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "queueMicrotask", "hrtime", "performance"] }));
afterAll(() => jest.useRealTimers());
beforeAll(async () => { h = await createHarness(); });
afterAll(() => closeHarness());

// Known product bugs are pinned as test.failing through KNOWN (case id -> one line); none are open.
const KNOWN = {};

// ---------------------------------------------------------------- the seed ---------------------------------
const bid = (n) => `10000000-0000-0000-0000-0000000001${String(n).padStart(2, "0")}`;
const B = {
  owner: { id: bid(1), name: "Tamer Hegazy", role: "owner", lang: "en", tl: null },
  manager: { id: bid(2), name: "Hany Mahran", role: "manager", lang: "en", tl: null },
  dina: { id: bid(3), name: "Dina Farid", role: "team_lead", lang: "ar", tl: null },
  abdo: { id: bid(4), name: "Abd El Rahman Mostafa", role: "broker", lang: "en", tl: bid(3) },
  mona: { id: bid(5), name: "منى عادل", role: "broker", lang: "ar", tl: bid(3) },
  abdallah: { id: bid(6), name: "Abdallah Saeed", role: "broker", lang: "en", tl: null },
  nour: { id: bid(7), name: "نور الهدى", role: "broker", lang: "ar", tl: null }
};
Object.entries(B).forEach(([k, b], i) => { b.key = k; b.phone = `2010000001${String(i + 1).padStart(2, "0")}`; });

// ref, name, stage, assignee, created (days ago), follow-up {kind, daysAgo (negative = future), hour}
const LEADS = [
  [101, "محمد عبد العزيز", "contacted", "mona", 0, { kind: "call", ago: 0, hour: 15 }],
  [102, "Ahmed El Sayed", "new", "abdo", 0],
  [103, "أسماء", "new", "nour", 1, { kind: "call", ago: 1, hour: 11 }],
  [112, "Ahmed El Sayed", "new", "abdallah", 1],
  [105, "Sara Magdy", "interested", "mona", 3, { kind: "call", ago: 2, hour: 11 }],
  [106, "Karim Nabil", "negotiation", "abdo", 3, { kind: "viewing", ago: 1, hour: 14 }],
  [107, "Laila Fouad", "viewing", "abdallah", 6, { kind: "viewing", ago: 0, hour: 15 }],
  [108, "Youssef Adel", "new", "abdallah", 6, { kind: "call", ago: 0, hour: 11 }],
  [109, "هبة سالم", "contacted", "nour", 10],
  [110, "Omar Fathy", "new", "abdo", 10, { kind: "call", ago: 0, hour: 18 }],
  [111, "رنا حسين", "interested", "mona", 20],
  [113, "Tarek Samir", "negotiation", "abdallah", 20],
  [114, "Hala Wael", "won", "abdo", 10],
  [115, "Sami Reda", "lost", "mona", 6]
];
// Day offsets (days ago) -> how many. calls = 'contacted' events, showings = 'follow_up_done' (kind viewing) events.
const CALLS = {
  abdo: { 0: 1, 1: 1, 3: 1, 6: 1, 10: 2, 20: 1 },
  mona: { 0: 3, 1: 1, 3: 2, 6: 2, 10: 1, 20: 2 },
  abdallah: { 0: 2, 3: 1, 10: 1, 20: 1 },
  nour: { 1: 2, 6: 1, 20: 1 }
};
const SHOWINGS = {
  abdo: { 0: 1, 1: 2, 3: 1, 6: 2, 10: 1, 20: 3 },
  mona: { 0: 2, 3: 1, 6: 1, 20: 1 },
  abdallah: { 1: 1, 3: 2, 10: 2 },
  nour: { 0: 1, 6: 1 }
};
// Windows as day offsets from today (Saturday): this week = today (Saturday starts the week), last week = Sat 28 Nov..Fri 4 Dec, this month = 1..5 Dec.
const WIN = { today: [0, 0], yesterday: [1, 1], this_week: [0, 0], last_week: [1, 7], last3: [0, 2], last14: [0, 13], this_month: [0, 4], week7: [0, 6], last30: [0, 29] };
const inWin = (ago, w) => ago >= WIN[w][0] && ago <= WIN[w][1];
const sumWin = (series, w) => Object.entries(series).reduce((n, [ago, c]) => n + (inWin(Number(ago), w) ? c : 0), 0);
const leadsCreated = (w, who) => LEADS.filter((l) => inWin(l[4], w) && (!who || l[3] === who)).length;

function cairoAt(daysAgo, hour = 10, min = 0) {
  const d = new Date(Date.UTC(2026, 11, 5 - daysAgo));
  return new Date(`${d.toISOString().slice(0, 10)}T${String(hour).padStart(2, "0")}:${String(min).padStart(2, "0")}:00+02:00`);
}
const refLabel = (n) => `L-${String(n).padStart(4, "0")}`;

let leadIds; // ref -> uuid
async function seedBase() {
  await h.pool.query("DELETE FROM viewings; DELETE FROM lead_events; DELETE FROM lead_matches; DELETE FROM leads; DELETE FROM listings; DELETE FROM brokers; DELETE FROM agencies;");
  await h.pool.query(
    `INSERT INTO agencies (id, name, phone, pilot, team_style, crm_settings) VALUES ($1, 'Agency Alpha', '0221111111', true, 'structured', '{"brokers_see_all_leads": false}'),
            ($2, 'Agency Beta', '0222222222', true, 'structured', '{"brokers_see_all_leads": false}')`, [AGENCY, OTHER]);
  for (const b of Object.values(B)) {
    await h.pool.query(
      `INSERT INTO brokers (id, agency_id, phone_number, role, name, preferred_lang, team_lead_id, is_active, notify_prefs) VALUES ($1,$2,$3,$4,$5,$6,$7,true,'{"quiet":{"enabled":false}}')`,
      [b.id, AGENCY, b.phone, b.role, b.name, b.lang, b.tl]);
  }
  await h.pool.query(`INSERT INTO brokers (id, agency_id, phone_number, role, name, preferred_lang, is_active, notify_prefs) VALUES ('20000000-0000-0000-0000-000000000201',$1,'201000000999','broker','Khaled Sobhy','ar',true,'{"quiet":{"enabled":false}}')`, [OTHER]);
}
// Per case: leads, events, viewings and units are rebuilt; agencies, brokers and sign-ins stay.
async function seed() {
  await h.pool.query("DELETE FROM viewings; DELETE FROM lead_events; DELETE FROM lead_matches; DELETE FROM leads; DELETE FROM listings;");
  leadIds = {};
  const mine = {};
  for (const [ref, name, stage, who, created, fu] of LEADS) {
    const phone = `+20110000${ref}`;
    const { rows } = await h.pool.query(
      `INSERT INTO leads (agency_id, ref, assigned_broker_id, created_by_broker_id, name, phone_e164, phones, lawful_basis, stage, lost_reason, created_at, next_follow_up_at, follow_up_kind, follow_up_status)
       VALUES ($1,$2,$3,$3,$4,$5,ARRAY[$5],'consent',$6,$7,$8,$9,$10,$11) RETURNING id`,
      [AGENCY, ref, B[who].id, name, phone, stage, stage === "lost" ? "price" : null, cairoAt(created, 9),
        fu ? cairoAt(fu.ago, fu.hour) : null, fu ? fu.kind : null, fu ? "open" : null]);
    leadIds[ref] = rows[0].id;
    // A showing is a booking: a viewing follow-up in this fixture also has its calendar row.
    if (fu && fu.kind === "viewing") await h.pool.query("INSERT INTO viewings (agency_id, lead_id, broker_id, starts_at, status, token_hash) VALUES ($1,$2,$3,$4,'confirmed',$5)", [AGENCY, rows[0].id, B[who].id, cairoAt(fu.ago, fu.hour), "tok-fu-" + ref]);
    (mine[who] ||= []).push(rows[0].id);
  }
  await h.pool.query(
    `INSERT INTO leads (agency_id, ref, assigned_broker_id, name, phone_e164, phones, lawful_basis, stage, created_at) VALUES ($1, 901, '20000000-0000-0000-0000-000000000201', 'Hidden Sentinel', '+201200000901', ARRAY['+201200000901'], 'consent', 'new', $2)`,
    [OTHER, cairoAt(0, 9)]);
  const ev = async (who, kind, data, ago, i) => h.pool.query(
    "INSERT INTO lead_events (agency_id, lead_id, broker_id, kind, data, created_at) VALUES ($1,$2,$3,$4,$5::jsonb,$6)",
    [AGENCY, mine[who][i % mine[who].length], B[who].id, kind, JSON.stringify(data), cairoAt(ago, 8 + (i % 4))]);
  for (const [who, series] of Object.entries(CALLS)) for (const [ago, n] of Object.entries(series)) for (let i = 0; i < n; i++) await ev(who, "contacted", { outcome: "answered" }, Number(ago), i);
  for (const [who, series] of Object.entries(SHOWINGS)) for (const [ago, n] of Object.entries(series)) for (let i = 0; i < n; i++) await ev(who, "follow_up_done", { kind: "viewing" }, Number(ago), i);
  // Booked showings: 110 today 17:00 (proposed), 101 tomorrow 12:00 (confirmed, used by the cancel cases).
  const viewing = (ref, who, at, status) => h.pool.query(
    "INSERT INTO viewings (agency_id, lead_id, broker_id, starts_at, status, token_hash) VALUES ($1,$2,$3,$4,$5,$6)",
    [AGENCY, leadIds[ref], B[who].id, at, status, `tok-${ref}-${at.getTime()}`]);
  await viewing(110, "abdo", cairoAt(0, 17), "proposed");
  await viewing(101, "mona", cairoAt(-1, 12), "confirmed");
  const unit = (agency, broker, code, title, beds, price) => h.pool.query(
    `INSERT INTO listings (agency_id, broker_id, code, title, property_type, listing_type, bedrooms, price_value, area_value, compound, status) VALUES ($1,$2,$3,$4,'apartment','sale',$5,$6,150,'Sheikh Zayed','active')`,
    [agency, broker, code, title, beds, price]);
  await unit(AGENCY, B.mona.id, "U-0101", "شقة 3 أوض في زايد", 3, 5000000);
  await unit(AGENCY, B.mona.id, "U-0102", "شقة 2 أوض في زايد", 2, 3500000);
  await unit(OTHER, "20000000-0000-0000-0000-000000000201", "U-0901", "شقة 3 أوض في زايد", 3, 5000000);
}

// ---------------------------------------------------------------- http helpers ------------------------------
const api = () => request(h.app.app);
const tokens = new Map();
async function hdr(who) {
  if (!tokens.has(who)) {
    const b = B[who];
    const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: AGENCY });
    const res = await api().post("/api/v1/auth/code/verify").send({ phone: b.phone, code });
    tokens.set(who, { Authorization: `Bearer ${res.body.token}` });
  }
  return tokens.get(who);
}
beforeAll(async () => { await seedBase(); });
beforeEach(async () => { await seed(); await h.query("DELETE FROM web_rate_limits"); }); // 60 questions a minute per person is its own rule; the clock is frozen here

const log = (step, data) => process.stdout.write(`[e2e] ${step} ${JSON.stringify(data)}\n`);
const post = async (who, path, body) => api().post(`/api/v1/${path}`).set(await hdr(who)).send(body);
const get = async (who, path, query) => api().get(`/api/v1/${path}`).set(await hdr(who)).query(query || {});

/** One question; a chooser is answered with `pick(choices)` (same actionId + selection, as the app does). */
async function ask(who, q, { lang = B[who].lang, pick = null } = {}) {
  let res = await post(who, "assistant/query", { q, mode: "auto", lang });
  expect(res.status).toBe(200);
  const actionId = res.body.actionId;
  let hops = 0;
  while (res.body.awaitingSelection && pick && hops++ < 4) {
    const c = pick(res.body.choices);
    if (!c) break;
    res = await post(who, "assistant/query", { q, mode: "auto", lang, actionId, selection: c.id });
    expect(res.status).toBe(200);
  }
  return res.body;
}
const confirm = async (who, actionId) => (await post(who, "assistant/confirm", { actionId }));
const cancel = async (who, actionId) => (await post(who, "assistant/cancel", { actionId }));

const lead = async (ref) => (await h.query("SELECT * FROM leads WHERE agency_id=$1 AND ref=$2", [AGENCY, ref]))[0];
const evCount = async (ref, kind) => Number((await h.query("SELECT count(*)::int AS n FROM lead_events WHERE lead_id=$1 AND kind=$2", [leadIds[ref], kind]))[0].n);
const viewingRows = async (ref) => h.query("SELECT * FROM viewings WHERE lead_id=$1 ORDER BY created_at", [leadIds[ref]]);

/** The tapped destination as the app opens it -> the number of rows it lists. */
async function listed(who, screen, p = {}) {
  const period = p.period || {};
  if (screen === "LeadsList") {
    const res = await get(who, "leads", { tab: p.tab, queue: p.queue, broker: p.broker, performer: p.performer, team: p.team, window: p.window, days: period.days || p.days, from: period.from || p.from, to: period.to || p.to });
    expect(res.status).toBe(200);
    return { total: res.body.total, refs: res.body.items.map((i) => i.ref) };
  }
  if (screen === "Calendar") {
    const res = await get(who, "viewings", { all: "1", from: p.from, to: p.to, broker: p.broker, tomorrow: p.tomorrow ? "1" : undefined, homeQueue: p.homeQueue, scope: p.scope });
    expect(res.status).toBe(200);
    return { total: res.body.items.length, refs: res.body.items.map((i) => i.leadRef) };
  }
  return { total: null, refs: [] };
}
const countOfLabel = (l) => Number(String(l.label).split(" · ").pop());
/** Every number an answer shows (headline links and chart rows) with its own drill-down total. */
async function numbersWithDrill(who, body) {
  const out = [];
  for (const l of body.links || []) if (/ · \d+$/.test(l.label)) out.push({ what: l.label, count: countOfLabel(l), ...(await listed(who, l.screen, l.params)) });
  for (const c of body.cards || []) for (const r of c.rows || []) if (r.link) out.push({ what: `${c.title || ""}/${r.key}`, count: r.count, ...(await listed(who, r.link.screen, r.link.params)) });
  return out;
}

// KNOWN-aware test wrapper: T("W01", "title", fn)
function T(id, title, fn) { return (KNOWN[id] ? test.failing : test)(`${id} ${title}${KNOWN[id] ? "  [BUG: " + KNOWN[id] + "]" : ""}`, fn); }

// ================================================================ 1. WRITES ================================
describe("1. writes: preview -> confirm -> DB -> list", () => {
  const stageTotal = async (who, tab) => (await get(who, "leads", { tab })).body.total;
  const STAGE_CASES = [
    ["W01", "owner", "انقل محمد عبد العزيز لمهتم", 101, "interested"],
    ["W02", "mona", "انقل محمد عبد العزيز لمهتم", 101, "interested"],
    ["W03", "owner", "حول محمد عبد العزيز على تفاوض", 101, "negotiation"],
    ["W04", "mona", "حول محمد عبد العزيز على تفاوض", 101, "negotiation"],
    ["W05", "owner", "move Karim Nabil to viewing", 106, "viewing"],
    ["W06", "abdo", "move Karim Nabil to viewing", 106, "viewing"],
    ["W07", "owner", "move محمد عبد العزيز to interested", 101, "interested"],
    ["W08", "mona", "move محمد عبد العزيز to interested", 101, "interested"],
    ["W09", "manager", "غير حالة محمد عبد العزيز لمرحلة التفاوض", 101, "negotiation"]
  ];
  for (const [id, who, q, ref, to] of STAGE_CASES) T(id, `${who}: ${q} -> ${to}`, async () => {
    {
      const from = (await lead(ref)).stage;
      const before = { from: await stageTotal(who, from), to: await stageTotal(who, to) };
      const events = await evCount(ref, "stage");
      const a = await ask(who, q);
      log("stage preview", { id, who, q, kind: a.intent, preview: a.preview?.kind, headline: a.headline });
      expect(a.preview?.kind).toBe("lead_update");
      expect((await lead(ref)).stage).toBe(from); // preview writes nothing

      const c = await ask(who, q); // cancel path
      expect((await cancel(who, c.actionId)).status).toBe(200);
      expect((await confirm(who, c.actionId)).status).toBe(409);
      expect((await lead(ref)).stage).toBe(from);

      const ok = await confirm(who, a.actionId);
      expect(ok.status).toBe(200);
      expect(ok.body.ok).toBe(true);
      expect((await lead(ref)).stage).toBe(to);
      expect(await evCount(ref, "stage")).toBe(events + 1);
      const after = { from: await stageTotal(who, from), to: await stageTotal(who, to) };
      const inList = (await get(who, "leads", { tab: to })).body.items.map((i) => i.ref);
      log("stage confirmed", { id, who, db: to, listTotals: { before, after }, inList: inList.includes(refLabel(ref)) });
      expect(after).toEqual({ from: before.from - 1, to: before.to + 1 });
      expect(inList).toContain(refLabel(ref));
      expect((await confirm(who, a.actionId)).body.replay).toBe(true); // second tap writes nothing
      expect(await evCount(ref, "stage")).toBe(events + 1);
    }
  });

  // bug 8: the exact typed client name wins over look-alike siblings; no chooser.
  for (const [id, who, q] of [["E01", "owner", "انقل QA Waiting 2 لمهتم"], ["E02", "abdo", "move qa waiting 2 to interested"], ["E03", "owner", "حول QA Waiting 2 على تفاوض"]]) {
    T(id, `${who}: ${q} -> that one client, no chooser`, async () => {
      const ids = [];
      for (const n of [1, 2, 3]) ids.push((await h.pool.query(
        "INSERT INTO leads (agency_id, ref, assigned_broker_id, created_by_broker_id, name, phone_e164, phones, lawful_basis, stage, created_at) VALUES ($1,$2,$3,$3,$4,$5,ARRAY[$5],'consent','new',$6) RETURNING id",
        [AGENCY, 950 + n, B.abdo.id, `QA Waiting ${n}`, `+2011000095${n}`, cairoAt(0, 9)])).rows[0].id);
      const a = await ask(who, q);
      expect(a.awaitingSelection).toBeFalsy();
      expect(a.preview?.kind).toBe("lead_update");
      expect(a.confirmPayload?.leadId ?? a.headline).toBeTruthy();
      expect(a.headline).toContain("QA Waiting 2");
    });
  }

  const ASSIGN = [
    ["A01", "owner", "انقل Sara Magdy لـ Abd El Rahman", 105],
    ["A02", "owner", "انقل رنا حسين لـ Abdelrahman", 111],
    ["A03", "owner", "انقل محمد عبد العزيز لـ عبد الرحمن", 101],
    ["A04", "owner", "حول هبة سالم لـ عبدالرحمن", 109],
    ["A05", "manager", "assign Sara Magdy to Abd El Rahman Mostafa", 105],
    ["A06", "owner", "move هبة سالم to Abdallah", 109]
  ];
  for (const [id, who, q, ref] of ASSIGN) T(id, `${who}: ${q}`, async () => {
    {
      const target = /Abdallah/.test(q) ? B.abdallah : B.abdo;
      const before = (await get(who, "leads", { broker: target.id })).body.total;
      const a = await ask(who, q, { pick: (cs) => cs.find((c) => c.id.includes(`helper-broker:${target.id}`)) || cs[0] });
      log("assign preview", { id, who, q, kind: a.intent, preview: a.preview?.kind, headline: a.headline });
      expect(a.preview).toBeTruthy();
      const was = (await lead(ref)).assigned_broker_id;
      expect(was).not.toBe(target.id);
      const c = await ask(who, q, { pick: (cs) => cs.find((x) => x.id.includes(`helper-broker:${target.id}`)) || cs[0] });
      expect((await cancel(who, c.actionId)).status).toBe(200);
      expect((await lead(ref)).assigned_broker_id).toBe(was);
      expect((await confirm(who, a.actionId)).body.ok).toBe(true);
      expect((await lead(ref)).assigned_broker_id).toBe(target.id);
      const list = (await get(who, "leads", { broker: target.id })).body;
      log("assign confirmed", { id, who, to: target.name, before, after: list.total });
      expect(list.total).toBe(before + 1);
      expect(list.items.map((i) => i.ref)).toContain(refLabel(ref));
    }
  });

  // ---- note / call / follow-up / showing: one confirm each, DB row + the list or answer that shows it ----
  const roundTrip = async (who, q, { pick } = {}) => {
    const a = await ask(who, q, { pick });
    log("write preview", { who, q, kind: a.intent, preview: a.preview?.kind, headline: a.headline });
    expect(a.preview).toBeTruthy();
    const c = await ask(who, q, { pick });
    expect((await cancel(who, c.actionId)).status).toBe(200);
    expect((await confirm(who, c.actionId)).status).toBe(409);
    return a;
  };

  for (const [id, who, q] of [["N01", "owner", "ضيف ملاحظة لـ محمد عبد العزيز: كلمه الأحد"], ["N02", "mona", "ضيف ملاحظة لـ محمد عبد العزيز: كلمه الأحد"], ["N03", "mona", "Add note to محمد عبد العزيز: call him Sunday"]]) {
    T(id, `${who}: ${q}`, async () => {
      const before = await evCount(101, "note");
      const a = await roundTrip(who, q);
      expect(await evCount(101, "note")).toBe(before);
      expect((await confirm(who, a.actionId)).body.ok).toBe(true);
      const text = q.split(":").pop().trim();
      const ev = await h.query("SELECT data FROM lead_events WHERE lead_id=$1 AND kind='note' ORDER BY created_at DESC LIMIT 1", [leadIds[101]]);
      log("note confirmed", { id, events: await evCount(101, "note"), text: ev[0]?.data?.text });
      expect(await evCount(101, "note")).toBe(before + 1);
      expect(ev[0].data.text).toContain(text);
      const shown = (await get(who, "leads/L-0101")).body.timeline.filter((t) => t.kind === "note").map((t) => t.text);
      expect(shown.join(" ")).toContain(text);
    });
  }

  for (const [id, who, q, ref] of [["C01", "owner", "كلمت محمد عبد العزيز ومردش", 101], ["C02", "mona", "كلمت محمد عبد العزيز ومردش", 101], ["C03", "owner", "I called Karim Nabil and got no answer", 106], ["C04", "abdo", "I called Karim Nabil and got no answer", 106]]) {
    T(id, `${who}: ${q}`, async () => {
      const before = await evCount(ref, "contacted");
      const a = await roundTrip(who, q);
      expect(await evCount(ref, "contacted")).toBe(before);
      expect((await confirm(who, a.actionId)).body.ok).toBe(true);
      const row = await lead(ref);
      log("call confirmed", { id, events: await evCount(ref, "contacted"), outcome: row.last_call_outcome });
      expect(await evCount(ref, "contacted")).toBe(before + 1);
      expect(row.last_call_outcome).toBe("no_answer");
      const shown = (await get(who, `leads/${refLabel(ref)}`)).body.lead;
      expect(shown.lastCallOutcome).toBe("no_answer");
    });
  }
  // A plain call log (no outcome) previews a "contacted" write, same as "كلمت X"; a unique first name goes straight to the preview.
  for (const [id, who, q, ref] of [["C06", "mona", "سجل مكالمة مع محمد عبد العزيز", 101], ["C07", "mona", "سجلي مكالمة مع محمد عبد العزيز", 101], ["C08", "owner", "اتصلت ب محمد عبد العزيز", 101], ["C09", "abdo", "log a call with Karim Nabil", 106]]) {
    T(id, `${who}: ${q} -> call-log preview, confirm adds one contacted event`, async () => {
      const before = await evCount(ref, "contacted");
      const a = await roundTrip(who, q);
      expect(a.headline).toMatch(/محمد|Karim/); expect(a.intent).toBe("lead_command");
      expect(await evCount(ref, "contacted")).toBe(before);
      expect((await confirm(who, a.actionId)).body.ok).toBe(true);
      expect(await evCount(ref, "contacted")).toBe(before + 1);
    });
  }
  for (const [id, q] of [["B01", "انقل Karim Nabil لـ منى"], ["B02", "انقل Karim Nabil ل منى"], ["B03", "حول Karim Nabil لـ نور"]]) {
    T(id, `owner: ${q} -> one broker matches: straight to the preview, no chooser`, async () => {
      const a = await ask("owner", q);
      expect(a.awaitingSelection).toBeFalsy();
      expect(a.preview.kind).toBe("helper_assign");
    });
  }
  T("B04", "owner: broker chooser shows the team as 'Team <lead>', not a bare second name", async () => {
    const a = await ask("owner", "انقل Karim Nabil لـ عبد");
    const abdo = (a.choices || []).find((c) => c.id.includes(B.abdo.id));
    expect(abdo.label).toBe(`${B.abdo.name} · Team ${B.dina.name}`);
  });
  // The logged call shows up in the broker's own count (today: Mona 3 -> 4).
  T("C05", "call logged by Mona is counted in 'how many calls did Mona make today'", async () => {
    const a = await roundTrip("mona", "كلمت محمد عبد العزيز ورد");
    expect((await confirm("mona", a.actionId)).body.ok).toBe(true);
    const body = await ask("owner", "how many calls did Mona make today");
    log("calls today after write", { headline: body.headline, intent: body.intent });
    expect(JSON.stringify(body)).toMatch(/\b4\b/);
  });

  for (const [id, who, q, ref] of [["P01", "owner", "فكرني أكلم محمد عبد العزيز بكرة الساعة 3 العصر", 101], ["P02", "mona", "فكرني أكلم محمد عبد العزيز بكرة الساعة 3 العصر", 101], ["P03", "owner", "remind me to call Karim Nabil tomorrow at 3 pm", 106], ["P04", "abdo", "remind me to call Karim Nabil tomorrow at 3 pm", 106]]) {
    T(id, `${who}: ${q}`, async () => {
      const a = await roundTrip(who, q);
      expect((await confirm(who, a.actionId)).body.ok).toBe(true);
      const row = await lead(ref);
      log("follow-up confirmed", { id, at: row.next_follow_up_at, kind: row.follow_up_kind, status: row.follow_up_status });
      expect(new Date(row.next_follow_up_at).toISOString()).toBe(cairoAt(-1, 15).toISOString()); // Sun 6 Dec 15:00 Cairo
      expect(row.follow_up_status).toBe("open");
      const shown = (await get(who, `leads/${refLabel(ref)}`)).body.lead;
      expect(shown.nextFollowUpAt).toBe(cairoAt(-1, 15).toISOString());
    });
  }

  const calendar = async (who, fromAgo, toAgo) => (await get(who, "viewings", { all: "1", from: cairoAt(fromAgo, 0).toISOString(), to: cairoAt(toAgo, 0).toISOString() })).body.items;
  for (const [id, who, q, ref] of [["V01", "owner", "حدد معاينة لـ Sara Magdy بكرة الساعة 3 العصر", 105], ["V02", "mona", "حدد معاينة لـ Sara Magdy بكرة الساعة 3 العصر", 105], ["V03", "owner", "schedule a viewing for Karim Nabil tomorrow at 3 pm", 106], ["V04", "abdo", "schedule a viewing for Karim Nabil tomorrow at 3 pm", 106]]) {
    T(id, `${who}: ${q}`, async () => {
      const before = (await viewingRows(ref)).length;
      const a = await roundTrip(who, q);
      expect((await viewingRows(ref)).length).toBe(before);
      expect((await confirm(who, a.actionId)).body.ok).toBe(true);
      const rows = await viewingRows(ref);
      log("showing set", { id, rows: rows.length, last: rows[rows.length - 1]?.starts_at, status: rows[rows.length - 1]?.status });
      expect(rows.length).toBe(before + 1);
      expect(new Date(rows[rows.length - 1].starts_at).toISOString()).toBe(cairoAt(-1, 15).toISOString());
      const cal = await calendar(who, -1, -2);
      expect(cal.map((v) => v.leadRef)).toContain(refLabel(ref));
    });
  }
  for (const [id, who, q, ref] of [["V05", "owner", "الغي معاينة محمد عبد العزيز", 101], ["V06", "mona", "cancel the viewing for محمد عبد العزيز", 101]]) {
    T(id, `${who}: ${q}`, async () => {
      expect((await calendar(who, -1, -2)).map((v) => v.leadRef)).toContain(refLabel(ref));
      const a = await roundTrip(who, q);
      expect((await viewingRows(ref))[0].status).toBe("confirmed");
      expect((await confirm(who, a.actionId)).body.ok).toBe(true);
      const rows = await viewingRows(ref);
      log("showing cancelled", { id, status: rows[0].status });
      expect(rows[0].status).toBe("cancelled");
      expect((await calendar(who, -1, -2)).map((v) => v.leadRef)).not.toContain(refLabel(ref));
    });
  }

  // ---- error paths ----
  const noWrite = async (who, q) => {
    const a = await ask(who, q);
    log("refused", { who, q, intent: a.intent, preview: a.preview?.kind, headline: a.headline });
    expect(a.preview).toBeUndefined();
    expect(a.awaitingSelection).toBeFalsy();
    return a;
  };
  T("E01", "owner: unknown client -> no preview, nothing written", async () => {
    const before = await h.query("SELECT stage FROM leads WHERE agency_id=$1 ORDER BY ref", [AGENCY]);
    await noWrite("owner", "انقل فلان الفلاني لمهتم");
    await noWrite("owner", "move Nobody Atall to interested");
    expect(await h.query("SELECT stage FROM leads WHERE agency_id=$1 ORDER BY ref", [AGENCY])).toEqual(before);
  });
  T("E02", "owner: unknown broker -> no preview, client not moved", async () => {
    await noWrite("owner", "انقل محمد عبد العزيز لـ Zeinab");
    await noWrite("owner", "move Sara Magdy to Zeinab");
    expect((await lead(101)).assigned_broker_id).toBe(B.mona.id);
    expect((await lead(105)).assigned_broker_id).toBe(B.mona.id);
  });
  T("E03", "owner: two clients named Ahmed El Sayed -> chooser with 2 choices, each pick previews the right one", async () => {
    const first = await ask("owner", "move Ahmed El Sayed to interested");
    log("chooser", { choices: first.choices?.map((c) => c.label) });
    expect(first.awaitingSelection).toBe(true);
    expect(first.choices).toHaveLength(2);
    expect(first.preview).toBeUndefined();
    for (const [ref, who] of [[102, "abdo"], [112, "abdallah"]]) {
      const a = await ask("owner", "move Ahmed El Sayed to interested", { pick: (cs) => cs.find((c) => c.label.includes(refLabel(ref))) });
      expect(a.preview?.kind).toBe("lead_update");
      expect(a.headline).toContain(refLabel(ref));
      expect((await confirm("owner", a.actionId)).body.ok).toBe(true);
      expect((await lead(ref)).stage).toBe("interested");
      expect((await lead(ref)).assigned_broker_id).toBe(B[who].id);
    }
  });
  T("E04", "mona: another broker's client (Karim Nabil, Abd El Rahman's) -> refused, DB unchanged", async () => {
    await noWrite("mona", "move Karim Nabil to interested");
    await noWrite("mona", "انقل Karim Nabil لمهتم");
    expect((await lead(106)).stage).toBe("negotiation");
  });
  T("E05", "mona: broker cannot assign a client to a colleague -> refused politely", async () => {
    const a = await noWrite("mona", "انقل محمد عبد العزيز لـ Abd El Rahman");
    expect((await lead(101)).assigned_broker_id).toBe(B.mona.id);
    expect(a.headline).toBeTruthy();
  });
  T("E06", "mona: cannot cancel a showing of another broker's client", async () => {
    await noWrite("mona", "cancel the viewing for Omar Fathy");
    expect((await viewingRows(110))[0].status).toBe("proposed");
  });
  T("E07", "delete / merge are refused for everyone", async () => {
    for (const who of ["owner", "mona"]) {
      const a = await noWrite(who, "delete محمد عبد العزيز");
      expect(await lead(101)).toBeTruthy();
      expect(a.headline).toMatch(/delete|merge|مسح|حذف|ادمج/i);
    }
  });
});

// ================================================================ 2. WINDOWED BROKER QUESTIONS ==============
const SERIES = { calls: CALLS, showings: SHOWINGS };
/** The number an answer gives for calls/showings: the matching metric tile. */
function numberFor(body, kind) {
  const items = (body.cards || []).find((c) => c.kind === "metric_row")?.items || [];
  const it = items.find((i) => (kind === "calls" ? /call|مكالم/i : /showing|viewing|معاين/i).test(i.label));
  if (it) return Number(it.value);
  const head = (body.links || []).find((l) => / · \d+$/.test(l.label)); // the "calls made today" answer: count in the headline link
  if (head && kind === "calls") return countOfLabel(head);
  const m = kind === "calls" && String(body.headline).match(/(\d+)\s*(calls?|clients?|مكالم)/i); // "Calls made today · Mona · 3 calls"
  return m ? Number(m[1]) : NaN;
}
const subjectOf = (body) => (body.cards || []).find((c) => c.kind === "broker_scorecard")?.broker?.id || (body.links || []).map((l) => l.params?.performer).find(Boolean) || null;
/** Links in an answer (headline links and chart rows) that carry this broker. */
const carriersOf = (body, brokerId) => [
  ...(body.links || []),
  ...(body.cards || []).flatMap((c) => (c.rows || []).filter((r) => r.link).map((r) => r.link))
].filter((l) => [l.params?.broker, l.params?.brokerId, l.params?.performer].includes(brokerId));

/** The evidence filter behind this broker's calls / showings tile (the app opens it as the rows under the tapped number). */
const evidenceOf = (body, kind, brokerId) => (body.cards || []).filter((c) => c.kind === "metric_row").flatMap((c) => c.items || [])
  .map((i) => i.evidence).filter((e) => e && e.kind === (kind === "calls" ? "calls_made" : "showings_done") && (e.ids || []).includes(brokerId));
/** Rows behind an evidence filter, paged the way the app pages them. */
async function evidenceTotal(who, filter) {
  let offset = 0;
  let total = 0;
  for (let pages = 0; pages < 20; pages++) {
    const res = await post(who, "assistant/evidence", { filter, offset });
    expect(res.status).toBe(200);
    total += res.body.items.length;
    if (res.body.nextOffset == null) return total;
    offset = res.body.nextOffset;
  }
  throw new Error("evidence did not end");
}

// id, asker, question, subject broker key, kind, window
const WINDOWED = [
  ["S01", "owner", "how many showings did Abd El Rahman do last 3 days", "abdo", "showings", "last3"],
  ["S02", "owner", "كام معاينة عمل عبد الرحمن آخر ٣ أيام", "abdo", "showings", "last3"],
  ["S03", "owner", "عبد الرحمن عمل كام معاينة الاسبوع ده", "abdo", "showings", "this_week"],
  ["S04", "owner", "عبدالرحمن عمل كام معاينة النهارده", "abdo", "showings", "today"],
  ["S05", "owner", "كام معاينة عبد الرحمن عمل امبارح", "abdo", "showings", "yesterday"],
  ["S06", "owner", "how many showings did Abdelrahman do last week", "abdo", "showings", "last_week"],
  ["S07", "owner", "كام معاينة عمل عبد الرحمن اخر اسبوعين", "abdo", "showings", "last14"],
  ["S08", "owner", "how many showings did Abd El Rahman do this month", "abdo", "showings", "this_month"],
  ["S09", "owner", "كام showing عمل Abd El Rahman اخر 3 ايام", "abdo", "showings", "last3"],
  ["S10", "manager", "how many معاينات did عبد الرحمن do this week", "abdo", "showings", "this_week"],
  ["S11", "owner", "كام معاينة عملت منى اخر ٣ ايام", "mona", "showings", "last3"],
  ["S12", "owner", "how many showings did Mona do last 3 days", "mona", "showings", "last3"],
  ["K01", "owner", "منى عملت كام مكالمة اخر اسبوعين", "mona", "calls", "last14"],
  ["K02", "owner", "Mona calls this week", "mona", "calls", "this_week"],
  ["K03", "owner", "how many calls did Mona make today", "mona", "calls", "today"],
  ["K04", "owner", "كام مكالمة عملت منى النهارده", "mona", "calls", "today"],
  ["K05", "owner", "كام مكالمة منى عملت امبارح", "mona", "calls", "yesterday"],
  ["K06", "owner", "how many calls did Mona make last week", "mona", "calls", "last_week"],
  ["K07", "owner", "منى عملت كام مكالمة الشهر ده", "mona", "calls", "this_month"],
  ["K08", "owner", "Mona calls last 3 days", "mona", "calls", "last3"],
  ["K09", "manager", "how many مكالمات did منى make this week", "mona", "calls", "this_week"],
  ["K10", "owner", "عبدالله عمل كام مكالمة اخر ٣ ايام", "abdallah", "calls", "last3"],
  ["K11", "owner", "نور الهدى عملت كام مكالمة امبارح", "nour", "calls", "yesterday"],
  ["K12", "owner", "how many calls did Abdallah make last 2 weeks", "abdallah", "calls", "last14"],
  ["K13", "owner", "Abd El Rahman calls last week", "abdo", "calls", "last_week"],
  // a broker asking about herself / himself
  ["O01", "mona", "كام مكالمة عملت اخر اسبوعين", "mona", "calls", "last14"],
  ["O02", "mona", "how many showings did I do last 3 days", "mona", "showings", "last3"],
  ["O03", "abdo", "how many showings did I do this week", "abdo", "showings", "this_week"],
  // emulator run 1 (bugs 1-4, 6): names sharing words, a broker naming himself, no-name past verb, time phrase glued to the name
  ["B1a", "owner", "how many showings did Abdallah Saeed do in the last 30 days", "abdallah", "showings", "last30"],
  ["B1b", "owner", "how many showings did Abdallah Saeed do last 30 days", "abdallah", "showings", "last30"],
  ["B1c", "owner", "كام معاينة عمل عبدالله سعيد اخر 30 يوم", "abdallah", "showings", "last30"],
  ["B1d", "owner", "how many showings did Abd El Rahman Mostafa do in the last 30 days", "abdo", "showings", "last30"],
  ["B2a", "abdo", "how many showings did Abd El Rahman Mostafa do this week", "abdo", "showings", "this_week"],
  ["B2b", "abdo", "how many showings did abdelrahman mostafa do this week", "abdo", "showings", "this_week"],
  ["B2c", "mona", "كام معاينة عملت منى عادل النهارده", "mona", "showings", "today"],
  ["B2d", "mona", "منى عادل عملت كام مكالمة النهارده", "mona", "calls", "today"],
  ["B3a", "mona", "عملت كام معاينة النهارده", "mona", "showings", "today"],
  ["B3b", "mona", "انا عملت كام مكالمة النهارده", "mona", "calls", "today"],
  ["B3c", "mona", "كام معاينة عملت النهارده", "mona", "showings", "today"],
  ["B3d", "mona", "انا كام مكالمة عملت اخر ٣ ايام", "mona", "calls", "last3"],
  ["B4a", "owner", "كام معاينة عملت منى اخر تلات ايام", "mona", "showings", "last3"],
  ["B4b", "owner", "كام معاينة عملت منى آخر ثلاث أيام", "mona", "showings", "last3"],
  ["B4c", "owner", "منى عملت كام معاينة اخر ٣ ايام", "mona", "showings", "last3"],
  ["B4d", "owner", "كام مكالمة عملت منى اخر 3 ايام", "mona", "calls", "last3"],
  ["B4e", "owner", "كام معاينة عملت منى الاسبوع اللي فات", "mona", "showings", "last_week"],
  ["B4f", "owner", "كام مكالمة عملت منى امبارح", "mona", "calls", "yesterday"],
  ["B4g", "owner", "مني عملت كام مكالمه اخر 3 ايام", "mona", "calls", "last3"],
  ["B4h", "owner", "مني عملت كام مكالمة اخر ٣ ايام", "mona", "calls", "last3"],
  ["B4i", "owner", "كام مكالمه عملت مني آخر ثلاث أيام", "mona", "calls", "last3"],
  // bug 6: abdo has a proposed (future, not done) showing today 17:00 - it is not a showing done
  // verb table: masculine / feminine / 1st person, any order
  ["V1", "owner", "منى كلمت كام مكالمة امبارح", "mona", "calls", "yesterday"],
  ["V2", "owner", "كام معاينة قفل عبد الرحمن اخر ٣ ايام", "abdo", "showings", "last3"],
  ["V3", "mona", "اتصلت كام مكالمة النهارده", "mona", "calls", "today"],
  ["V4", "abdo", "سجلت كام معاينة الاسبوع ده", "abdo", "showings", "this_week"],
  ["V5", "mona", "كام مكالمة سجلت انا اخر ٣ ايام", "mona", "calls", "last3"],
  ["B6a", "abdo", "how many showings did I do today", "abdo", "showings", "today"],
  ["B6b", "owner", "how many showings did Abd El Rahman do today", "abdo", "showings", "today"],
  ["B6c", "abdo", "عملت كام معاينة النهارده", "abdo", "showings", "today"],
  ["B6d", "abdo", "how many showings did I do last 30 days", "abdo", "showings", "last30"],
];
describe("2. windowed 'how many calls/showings did X do' questions", () => {
  for (const [id, who, q, subject, kind, win] of WINDOWED) {
    const expected = sumWin(SERIES[kind][subject], win);
    T(`${id}.num`, `${who}: ${q} -> ${expected}`, async () => {
      const body = await ask(who, q);
      const got = numberFor(body, kind);
      log("windowed", { headline: body.headline, id, role: who, q, routed: body.intent, subject: subjectOf(body), window: body.windowLabel, number: got, expected, link: (body.links || []).map((l) => `${l.screen}${JSON.stringify(l.params)}`) });
      expect(subjectOf(body)).toBe(B[subject].id);
      expect(got).toBe(expected);
    });
    T(`${id}.drill`, `${who}: ${q} -> drill-down lists ${expected} for ${subject}`, async () => {
      const body = await ask(who, q);
      const carriers = carriersOf(body, B[subject].id);
      log("windowed drill", { id, carriers: carriers.map((l) => `${l.screen}${JSON.stringify(l.params)}`), links: (body.links || []).map((l) => l.screen) });
      const evidence = evidenceOf(body, kind, B[subject].id);
      expect(carriers.length + evidence.length).toBeGreaterThan(0); // some tap must carry this broker
      const total = evidence.length ? await evidenceTotal(who, evidence[0]) : (await listed(who, carriers[0].screen, carriers[0].params)).total;
      log("windowed drill list", { id, total, expected });
      expect(total).toBe(expected);
    });
  }

  // bug 6: a lead moved to "viewing" (proposed / scheduled) and a cancelled booking are not showings done.
  T("B6.stage", "owner: a lead moved to viewing stage today + a cancelled booking do not add to Abd El Rahman's showings done", async () => {
    await h.pool.query("INSERT INTO lead_events (agency_id, lead_id, broker_id, kind, data, created_at) VALUES ($1,$2,$3,'stage','{\"to\":\"viewing\"}'::jsonb,$4)", [AGENCY, leadIds[110], B.abdo.id, cairoAt(0, 9)]);
    await h.pool.query("INSERT INTO viewings (agency_id, lead_id, broker_id, starts_at, status, token_hash) VALUES ($1,$2,$3,$4,'cancelled','tok-cancelled')", [AGENCY, leadIds[110], B.abdo.id, cairoAt(0, 10)]);
    const expected = sumWin(SHOWINGS.abdo, "today");
    const body = await ask("owner", "how many showings did Abd El Rahman do today");
    expect(numberFor(body, "showings")).toBe(expected);
    const ev = evidenceOf(body, "showings", B.abdo.id);
    expect(ev.length).toBeGreaterThan(0);
    expect(await evidenceTotal("owner", ev[0])).toBe(expected);
  });
  // bug 7: the team card's calls and showings tiles carry their rows (tappable) and the rows add up to the tile.
  for (const [id, q] of [["B7a", "how did the team do this month?"], ["B7b", "شغل الفريق الشهر ده"]]) {
    T(id, `owner: '${q}' -> calls and showings tiles carry evidence that totals the tile`, async () => {
      const body = await ask("owner", q);
      const items = (body.cards || []).filter((c) => c.kind === "metric_row").flatMap((c) => c.items || []);
      for (const [kind, ev] of [["calls", "calls_made"], ["showings", "showings_done"]]) {
        const it = items.find((i) => i.evidence?.kind === ev);
        expect(it).toBeTruthy();
        const sum = Object.keys(SERIES[kind]).reduce((n, who) => n + sumWin(SERIES[kind][who], "this_month"), 0);
        expect(Number(it.value)).toBe(sum);
        expect(await evidenceTotal("owner", it.evidence)).toBe(sum);
      }
    });
  }

  // bug 5: "this week" is Saturday to today (Cairo) on Home too: the tile, its chart and its drill-down list agree with the assistant.
  T("H01", "owner: Home 'this week' = Sat 5 Dec: chart total, new-leads tile and its list", async () => {
    const home = (await get("owner", "today/home", { window: "week" })).body;
    expect(home.newLeadsSeries.week.from).toBe("2026-12-04T22:00:00.000Z");
    expect(home.newLeadsSeries.week.total).toBe(leadsCreated("this_week"));
    const list = (await get("owner", "leads", { queue: "uncontacted", window: "week" })).body;
    expect(home.newLeads).toBe(list.total);
    const ans = await ask("owner", "how many new leads this week");
    log("home week", { tile: home.newLeads, series: home.newLeadsSeries.week.total, list: list.total, headline: ans.headline });
    expect(home.newLeadsSeries.week.values.length).toBe(7);
  });

  // gap (c): "calls" is one definition for every window - a done call follow-up counts today exactly as it does in the last 3 days.
  for (const [id, q, w] of [["D01", "how many calls did Mona make today", "today"], ["D02", "how many calls did Mona make last 3 days", "last3"], ["D03", "كام مكالمة عملت منى النهارده", "today"]]) {
    T(id, `owner: ${q} counts done call follow-ups too`, async () => {
      await h.pool.query("INSERT INTO lead_events (agency_id, lead_id, broker_id, kind, data, created_at) VALUES ($1,$2,$3,'follow_up_done','{\"kind\":\"call\"}'::jsonb,$4)", [AGENCY, leadIds[101], B.mona.id, cairoAt(0, 10)]);
      const body = await ask("owner", q);
      const shown = /(\d+)\s*(?:calls?|مكالم)/i.exec(String(body.headline));
      expect(shown ? Number(shown[1]) : numberFor(body, "calls")).toBe(sumWin(CALLS.mona, w) + 1); // the headline is the calls; a link label may be distinct clients
    });
  }

  // gap (a): a broker's own commission is answered (their own share), never refused as manager-only.
  for (const [id, who, q] of [["M01", "mona", "عمولتي الشهر ده"], ["M02", "mona", "عمولاتي الشهر ده"], ["M03", "abdo", "my commission this month"], ["M04", "mona", "كسبت كام الشهر ده"]]) {
    T(id, `${who}: ${q} -> own commission answer`, async () => {
      const body = await ask(who, q);
      log("own commission", { id, routed: body.intent, headline: body.headline, notForRole: body.notForRole });
      expect(body.notForRole).toBeFalsy();
      expect(body.intent).toBe("crm_commissions");
    });
  }
  // gap (b): "leads of <broker>" (owner) = that broker's leads, count equals the list behind the tap.
  for (const [id, q, who] of [["LB1", "ليدز منى", "mona"], ["LB2", "leads of Mona", "mona"], ["LB3", "ليدز عبد الرحمن", "abdo"], ["LB4", "عملاء عبدالله", "abdallah"]]) {
    T(id, `owner: ${q} -> ${who}'s leads, count = list`, async () => {
      const body = await ask("owner", q);
      const expected = LEADS.filter((l) => l[3] === who).length;
      const link = (body.links || []).find((l) => l.screen === "LeadsList" && l.params?.broker === B[who].id);
      log("leads of", { id, headline: body.headline, link: link?.label });
      expect(link).toBeTruthy();
      expect(countOfLabel(link)).toBe(expected);
      expect((await listed("owner", link.screen, link.params)).total).toBe(expected);
    });
  }

  T("R01", "abdo (broker) asks about a colleague's calls -> refused, no colleague data", async () => {
    const body = await ask("abdo", "how many calls did Mona make this week");
    log("broker asks colleague", { routed: body.intent, headline: body.headline });
    expect(JSON.stringify(body)).not.toContain(B.mona.id);
    expect(numberFor(body, "calls")).toBeNaN();
    expect(body.headline).toBeTruthy();
  });
  T("R02", "mona (broker) asks 'كام معاينة عمل عبد الرحمن آخر ٣ أيام' -> refused politely", async () => {
    const body = await ask("mona", "كام معاينة عمل عبد الرحمن آخر ٣ أيام");
    log("broker asks colleague", { routed: body.intent, headline: body.headline });
    expect(JSON.stringify(body)).not.toContain(B.abdo.id);
    expect(numberFor(body, "showings")).toBeNaN();
  });
  T("R03", "mona (broker): team question 'how did the team do this month?' -> no other broker's data", async () => {
    const body = await ask("mona", "how did the team do this month?");
    log("broker asks team", { routed: body.intent, headline: body.headline });
    const text = JSON.stringify(body);
    for (const k of ["abdo", "abdallah", "nour", "dina"]) expect(text).not.toContain(B[k].id);
    expect(text).not.toMatch(/Abd El Rahman|Abdallah|نور الهدى/);
  });
  T("R04", "mona (broker): Arabic team question 'شغل الفريق الشهر ده' -> no other broker's data", async () => {
    const body = await ask("mona", "شغل الفريق الشهر ده");
    const text = JSON.stringify(body);
    log("broker asks team", { routed: body.intent, headline: body.headline });
    for (const k of ["abdo", "abdallah", "nour", "dina"]) expect(text).not.toContain(B[k].id);
  });
});

// ================================================================ 3. FIXED QUESTIONS ========================
const OPEN = ["new", "contacted", "interested", "viewing", "negotiation", "reservation", "future_opportunity"];
const stageCounts = (who) => LEADS.filter((l) => !who || l[3] === who).reduce((m, l) => ({ ...m, [l[2]]: (m[l[2]] || 0) + 1 }), {});
const rowsOf = (body) => (body.cards || []).flatMap((c) => c.rows || []);

describe("3. fixed questions: the number equals the drill-down list", () => {
  const FUNNEL = [
    ["F01", "owner", "الفانل عامل إيه؟", null, OPEN],
    ["F02", "owner", "Show the lead pipeline", null, OPEN],
    ["F03", "owner", "عندنا كام ليد في الفانل", null, OPEN],
    ["F04", "mona", "الفانل عامل إيه؟", "mona", OPEN],
    ["F05", "abdo", "show the lead pipeline", "abdo", OPEN],
    ["F06", "owner", "حالة الليدز ايه", null, [...OPEN, "won", "lost", "junk"]],
    ["F07", "mona", "lead status", "mona", [...OPEN, "won", "lost", "junk"]]
  ];
  for (const [id, who, q, mine, stages] of FUNNEL) {
    T(id, `${who}: ${q}`, async () => {
      const body = await ask(who, q);
      const want = stageCounts(mine);
      const rows = rowsOf(body);
      log("funnel", { id, role: who, q, routed: body.intent, rows: rows.map((r) => `${r.key}=${r.count}`) });
      expect(rows.map((r) => r.key).sort()).toEqual([...stages].sort());
      for (const r of rows) {
        const drill = await listed(who, r.link.screen, r.link.params);
        expect([r.key, r.count, drill.total]).toEqual([r.key, want[r.key] || 0, want[r.key] || 0]);
      }
    });
  }
  for (const [id, who, q, stage, mine] of [["F08", "owner", "كام ليد في مرحلة التفاوض؟", "negotiation", null], ["F09", "owner", "leads in negotiation", "negotiation", null], ["F10", "mona", "مين مهتم", "interested", "mona"], ["F11", "owner", "مين مهتم", "interested", null]]) {
    T(id, `${who}: ${q} -> ${stageCounts(mine)[stage]}`, async () => {
      const body = await ask(who, q);
      const want = stageCounts(mine)[stage];
      const nums = await numbersWithDrill(who, body);
      log("one stage", { id, role: who, q, routed: body.intent, headline: body.headline, numbers: nums.map((n) => `${n.what}:${n.count}/${n.total}`) });
      const head = (body.links || []).find((l) => / · \d+$/.test(l.label));
      expect(countOfLabel(head)).toBe(want);
      for (const n of nums) expect([n.what, n.count]).toEqual([n.what, n.total]);
    });
  }

  const NEW = [
    ["N-A", "owner", "جالنا كام ليد النهارده", "today"],
    ["N-B", "owner", "how many new leads today", "today"],
    ["N-C", "owner", "جالنا كام ليد امبارح", "yesterday"],
    ["N-D", "owner", "جالنا كام ليد الاسبوع ده", "this_week"],
    ["N-E", "owner", "how many new leads this week", "this_week"],
    ["N-F", "owner", "جالنا كام ليد الشهر ده", "this_month"],
    ["N-G", "owner", "جالنا كام ليد اخر 3 ايام", "last3"],
    ["N-H", "owner", "how many new leads in the last 2 weeks", "last14"],
    ["N-I", "mona", "جالنا كام ليد النهارده", "today", "mona"],
    ["N-J", "mona", "how many new leads this week", "this_week", "mona"]
  ];
  for (const [id, who, q, win, mine] of NEW) {
    const want = leadsCreated(win, mine);
    T(`${id}.num`, `${who}: ${q} -> ${want}`, async () => {
      const body = await ask(who, q);
      const head = (body.links || []).find((l) => / · \d+$/.test(l.label));
      log("new leads", { id, role: who, q, routed: body.intent, headline: body.headline, number: head ? countOfLabel(head) : null, expected: want });
      expect(head).toBeTruthy();
      expect(countOfLabel(head)).toBe(want);
    });
    T(`${id}.drill`, `${who}: ${q} -> count equals its list`, async () => {
      const body = await ask(who, q);
      const nums = await numbersWithDrill(who, body);
      log("new leads drill", { id, numbers: nums.map((n) => `${n.what}:${n.count}/${n.total}`) });
      expect(nums.length).toBeGreaterThan(0);
      for (const n of nums) expect([n.what, n.count]).toEqual([n.what, n.total]);
    });
  }

  const LIVE = [
    ["Q01", "owner", "مكالمات متأخرة", 3], ["Q02", "owner", "overdue calls", 3], ["Q03", "mona", "مكالمات متأخرة", 1], ["Q04", "abdo", "overdue calls", 0],
    ["Q05", "owner", "معاينات متأخرة", 1], ["Q06", "owner", "past viewings", 1], ["Q07", "abdo", "معاينات متأخرة", 1], ["Q08", "mona", "overdue showings", 0]
  ];
  for (const [id, who, q, want] of LIVE) {
    T(id, `${who}: ${q} -> ${want}`, async () => {
      const body = await ask(who, q);
      const head = (body.links || []).find((l) => / · \d+$/.test(l.label));
      const nums = await numbersWithDrill(who, body);
      log("live queue", { id, role: who, q, routed: body.intent, headline: body.headline, numbers: nums.map((n) => `${n.what}:${n.count}/${n.total}`) });
      expect(Number((String(body.headline).match(/\d+/) || [NaN])[0])).toBe(want);
      if (want > 0) expect(head ? countOfLabel(head) : NaN).toBe(want);
      for (const n of nums) expect([n.what, n.count]).toEqual([n.what, n.total]);
    });
  }

  const DAY = [
    ["D01", "mona", "ورايا ايه النهارده", { calls_today: 1, overdue_calls: 1 }],
    ["D02", "mona", "what do i have today", { calls_today: 1, overdue_calls: 1 }],
    ["D03", "abdo", "ورايا ايه النهارده", { calls_today: 1, overdue_viewings: 1, viewings_today: 1 }]
  ];
  for (const [id, who, q, want] of DAY) {
    T(id, `${who}: ${q} -> ${JSON.stringify(want)}`, async () => {
      const body = await ask(who, q);
      const nums = await numbersWithDrill(who, body);
      const byTab = Object.fromEntries(rowsOf(body).filter((r) => r.link).map((r) => [r.link.params.tab, r.count]));
      log("my day", { id, role: who, q, routed: body.intent, rows: byTab, numbers: nums.map((n) => `${n.what}:${n.count}/${n.total}`) });
      for (const n of nums) expect([n.what, n.count]).toEqual([n.what, n.total]);
      for (const [tab, c] of Object.entries(want)) expect([tab, byTab[tab]]).toEqual([tab, c]);
    });
  }

  T("M01", "owner: كام مكالمة اتعملت النهارده؟ -> 6 calls, list = clients called", async () => {
    const body = await ask("owner", "كام مكالمة اتعملت النهارده؟");
    const nums = await numbersWithDrill("owner", body);
    log("calls made today", { routed: body.intent, headline: body.headline, numbers: nums.map((n) => `${n.what}:${n.count}/${n.total}`) });
    expect(Number((String(body.headline).match(/\d+/) || [NaN])[0])).toBe(sumWin(CALLS.abdo, "today") + sumWin(CALLS.mona, "today") + sumWin(CALLS.abdallah, "today") + sumWin(CALLS.nour, "today"));
    for (const n of nums) expect([n.what, n.count]).toEqual([n.what, n.total]);
  });
  for (const [id, who, q, want] of [["M02", "owner", "كام معاينة النهارده", 2], ["M03", "owner", "how many showings tomorrow", 1], ["M04", "abdo", "معايناتي النهارده", 1]]) {
    T(id, `${who}: ${q} -> ${want} on the calendar`, async () => {
      const body = await ask(who, q);
      const cal = (body.links || []).find((l) => l.screen === "Calendar");
      const out = cal ? await listed(who, "Calendar", cal.params) : { total: null, refs: [] };
      log("showings calendar", { id, role: who, q, routed: body.intent, headline: body.headline, calendar: cal?.params, listTotal: out.total, refs: out.refs });
      expect(cal).toBeTruthy();
      expect(out.total).toBe(want);
      expect(JSON.stringify(body)).toMatch(new RegExp(`\\b${want}\\b`));
    });
  }
});

// ================================================================ 4. UNITS ================================
describe("4. units search", () => {
  const codes = (body) => (body.units?.items || []).map((u) => u.code);
  for (const [id, who, q] of [["U01", "mona", "شقة 3 أوض في زايد"], ["U02", "owner", "3 bedroom apartment for sale in Zayed"], ["U03", "abdo", "شقة للبيع في الشيخ زايد"]]) {
    T(id, `${who}: ${q} -> only this agency's matching units`, async () => {
      const body = await ask(who, q);
      log("units", { id, role: who, q, routed: body.intent, headline: body.headline, codes: codes(body) });
      expect(body.intent).toBe("unit_search");
      expect(codes(body)).toContain("U-0101");
      expect(codes(body)).not.toContain("U-0901"); // other agency
      if (/3/.test(q)) expect(codes(body)).not.toContain("U-0102"); // 2 bedrooms
    });
  }
});

// ================================================================ 5. LOGGING / AUDIT TRAIL ================
// What the product keeps for the Home box: helper_actions (one row per question: billing reserved -> captured, confirm none ->
// awaiting_confirm -> confirmed | cancelled), lead_events (the write's audit row), assistant_feedback (scrubbed misses only),
// operation_logs (append-only audit; AGENTS.md: no client names or phones) and error_events via lib/errorReports.
describe("5. logging and audit trail", () => {
  const action = async (actionId) => (await h.query("SELECT * FROM helper_actions WHERE agency_id=$1 AND action_id=$2", [AGENCY, actionId]))[0];
  const maxEvent = async () => Number((await h.query("SELECT COALESCE(max(id),0)::int AS n FROM lead_events"))[0].n);
  const eventsAfter = async (id, ref) => h.query("SELECT * FROM lead_events WHERE id > $1 AND lead_id = $2 ORDER BY id", [id, leadIds[ref]]);

  // id, who, question, ref, expected lead_events kinds written by the confirm, picker for chooser
  const TRAIL = [
    ["L01", "owner", "انقل محمد عبد العزيز لمهتم", 101, ["stage"]],
    ["L02", "mona", "move محمد عبد العزيز to interested", 101, ["stage"]],
    ["L03", "owner", "انقل Sara Magdy لـ Abd El Rahman", 105, ["assigned"], (cs) => cs.find((c) => c.id.includes(`helper-broker:${B.abdo.id}`)) || cs[0]],
    ["L04", "mona", "Add note to محمد عبد العزيز: call him Sunday", 101, ["note"]],
    ["L05", "mona", "كلمت محمد عبد العزيز ومردش", 101, ["contacted"]],
    ["L06", "abdo", "remind me to call Karim Nabil tomorrow at 3 pm", 106, null],
    ["L07", "mona", "حدد معاينة لـ Sara Magdy بكرة الساعة 3 العصر", 105, null],
    ["L08", "owner", "الغي معاينة محمد عبد العزيز", 101, null]
  ];
  for (const [id, who, q, ref, kinds, pick] of TRAIL) {
    T(`${id}.trail`, `${who}: ${q} -> audit row (kind, actor, agency) and helper_actions reserved/captured -> confirmed`, async () => {
      const a = await ask(who, q, { pick });
      const preRow = await action(a.actionId);
      expect(preRow).toMatchObject({ billing_status: "captured", confirm_status: "awaiting_confirm", broker_id: B[who].id });
      const mark = await maxEvent();
      const ok = await confirm(who, a.actionId);
      expect(ok.body.ok).toBe(true);
      const row = await action(a.actionId);
      expect(row.confirm_status).toBe("confirmed");
      expect(row.billing_status).toBe("captured");
      const ev = await eventsAfter(mark, ref);
      log("trail", { id, kinds: ev.map((e) => e.kind), action: [row.kind, row.billing_status, row.confirm_status] });
      expect(ev.length).toBeGreaterThan(0); // the write left at least one audit row on the client
      if (kinds) expect(ev.map((e) => e.kind)).toEqual(expect.arrayContaining(kinds));
      for (const e of ev) { expect(e.broker_id).toBe(B[who].id); expect(e.agency_id).toBe(AGENCY); }
      const again = await confirm(who, a.actionId); // a second tap is a replay: no second audit row
      expect(again.body.replay).toBe(true);
      expect((await eventsAfter(mark, ref)).length).toBe(ev.length);
    });
  }

  T("L09.cancel", "cancel -> helper_actions cancelled, nothing written to lead_events, a later confirm is refused", async () => {
    const a = await ask("mona", "انقل محمد عبد العزيز لمهتم");
    const mark = await maxEvent();
    expect((await cancel("mona", a.actionId)).status).toBe(200);
    const row = await action(a.actionId);
    log("cancel", { billing: row.billing_status, confirm: row.confirm_status });
    expect(row.confirm_status).toBe("cancelled");
    expect((await confirm("mona", a.actionId)).status).toBe(409);
    expect((await eventsAfter(mark, 101)).length).toBe(0);
    expect((await lead(101)).stage).toBe("contacted");
  });

  T("L10.other-agency", "another broker cannot confirm or cancel my action; no audit row, state unchanged", async () => {
    const a = await ask("mona", "انقل محمد عبد العزيز لمهتم");
    const mark = await maxEvent();
    for (const res of [await confirm("abdo", a.actionId), await cancel("abdo", a.actionId)]) expect([403, 404]).toContain(res.status);
    expect((await action(a.actionId)).confirm_status).toBe("awaiting_confirm");
    expect((await eventsAfter(mark, 101)).length).toBe(0);
  });

  // ---- 2. every question logs ----
  T("Q.row", "every question leaves one helper_actions row (broker, channel, captured, correlation id, intent in the reply cache)", async () => {
    const qs = [["owner", "الفانل عامل إيه؟"], ["mona", "how many new leads today"], ["abdo", "معاينات متأخرة"], ["owner", "how many calls did Mona make today"], ["mona", "شقة 3 أوض في زايد"]];
    for (const [who, q] of qs) {
      const body = await ask(who, q);
      const row = await action(body.actionId);
      expect(row).toBeTruthy();
      expect(row).toMatchObject({ broker_id: B[who].id, agency_id: AGENCY, channel: "text", billing_status: "captured" });
      expect(row.correlation_id).toBe(body.correlationId);
      expect(row.response_json?.intent).toBe(body.intent);
    }
  });
  T("Q.no-search-log", "the Home box does not write search_log (that is the units-search log)", async () => {
    const before = Number((await h.query("SELECT count(*)::int AS n FROM search_log"))[0].n);
    await ask("mona", "شقة 3 أوض في زايد");
    expect(Number((await h.query("SELECT count(*)::int AS n FROM search_log"))[0].n)).toBe(before);
  });
  T("Q.feedback", "an unclear question is kept in assistant_feedback with role, lang, intent and route, and no client name", async () => {
    await h.query("DELETE FROM assistant_feedback");
    const body = await ask("mona", "محمد عبد العزيز اتأخر ليه بقى يا عم");
    const rows = await h.query("SELECT * FROM assistant_feedback WHERE agency_id=$1", [AGENCY]);
    log("feedback", { intent: body.intent, rows: rows.length });
    if (body.intent !== "clarify" || body.understood?.job !== "clarify_question") return; // this wording was understood: nothing to keep
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ role: "broker", broker_id: B.mona.id, intent: "clarify", route: "clarify", verdict: "clarify" });
    expect(rows[0].question).not.toMatch(/محمد|عبد العزيز/);
  });
  T("Q.down", "thumbs-down feedback is saved scrubbed (a typed phone number never lands in the table)", async () => {
    await h.query("DELETE FROM assistant_feedback");
    const res = await post("mona", "assistant/feedback", { q: "كلم العميل على 01100000101", verdict: "down", reason: "wrong", intent: "x", route: "y", lang: "ar" });
    expect(res.status).toBe(204);
    const rows = await h.query("SELECT * FROM assistant_feedback WHERE agency_id=$1", [AGENCY]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ role: "broker", verdict: "down", reason: "wrong" });
    expect(rows[0].question).not.toMatch(/0?1100000101/);
  });
  T("Z.feedback-name", "thumbs-down feedback keeps the typed question (names stay, owner decision) with the phone as ****** + last 4", async () => {
    await h.query("DELETE FROM assistant_feedback");
    await post("mona", "assistant/feedback", { q: "كلم محمد عبد العزيز على 01100000101", verdict: "down", reason: "wrong" });
    const rows = await h.query("SELECT question FROM assistant_feedback WHERE agency_id=$1", [AGENCY]);
    await h.query("DELETE FROM assistant_feedback"); // keep the rest of the run (Z.pii) about everything else
    expect(rows[0].question).toBe("كلم محمد عبد العزيز على ******0101");
  });

  // ---- 3. errors ----
  T("X.refused", "refused / unknown-client paths answer 200 with a headline, release nothing wrongly and never throw", async () => {
    const ErrorReports = require("../../lib/errorReports");
    const spy = jest.spyOn(ErrorReports, "capture").mockResolvedValue(null);
    try {
      for (const [who, q] of [["owner", "انقل فلان الفلاني لمهتم"], ["mona", "move Karim Nabil to interested"], ["owner", "delete محمد عبد العزيز"]]) {
        const body = await ask(who, q);
        expect(body.headline).toBeTruthy();
        const row = await action(body.actionId);
        expect(row).toBeTruthy();
        expect(row.confirm_status).not.toBe("confirmed");
        expect(row.billing_status).not.toBe("reserved"); // never left holding credits
      }
      expect(spy).not.toHaveBeenCalled();
    } finally { spy.mockRestore(); }
  });
  T("X.ai-off", "AI off / failing: the question still answers (fixed rules) and the failure is not an error report", async () => {
    const ErrorReports = require("../../lib/errorReports");
    const AI = require("../../lib/ai");
    const spy = jest.spyOn(ErrorReports, "capture").mockResolvedValue(null);
    const fns = Object.keys(AI).filter((k) => typeof AI[k] === "function").map((k) => jest.spyOn(AI, k).mockRejectedValue(new Error("ai down")));
    try {
      const body = await ask("owner", "الفانل عامل إيه؟");
      expect(body.headline).toBeTruthy();
      expect(spy).not.toHaveBeenCalled();
    } finally { fns.forEach((f) => f.mockRestore()); spy.mockRestore(); }
  });
  T("X.server-error", "a service throwing -> friendly JSON (no stack, no SQL), reported once, credits released", async () => {
    const ErrorReports = require("../../lib/errorReports");
    const AssistantQuery = require("../../services/assistantQuery");
    const cap = jest.spyOn(ErrorReports, "capture").mockResolvedValue(null);
    const boom = jest.spyOn(AssistantQuery, "query").mockRejectedValue(Object.assign(new Error('relation "leads" does not exist: SELECT * FROM leads WHERE phone_e164 = \'+20110000101\''), { code: "42P01" }));
    try {
      const actionId = "boom-1";
      const res = await post("mona", "assistant/query", { q: "الفانل عامل إيه؟", mode: "auto", lang: "ar", actionId });
      expect(res.status).toBe(500);
      expect(res.body).toEqual({ error: "server_error" });
      const text = JSON.stringify(res.body) + res.text;
      expect(text).not.toMatch(/SELECT|relation|42P01|\.js:\d+|at\s+\w+.*\(|Error:|110000101/);
      expect(cap).toHaveBeenCalledTimes(1);
      expect(cap.mock.calls[0][1]).toMatchObject({ source: "http", path: "POST /assistant/query" });
      expect((await action(actionId)).billing_status).toBe("released"); // no credit kept for a failed question
    } finally { boom.mockRestore(); cap.mockRestore(); }
  });
  T("X.confirm-error", "a write failing at confirm -> friendly JSON, reported, and the audit row is not half-written", async () => {
    const ErrorReports = require("../../lib/errorReports");
    const Leads = require("../../services/leads");
    const cap = jest.spyOn(ErrorReports, "capture").mockResolvedValue(null);
    const a = await ask("mona", "انقل محمد عبد العزيز لمهتم");
    const mark = await maxEvent();
    const boom = jest.spyOn(Leads, "applyUpdate").mockRejectedValue(new Error("db exploded: INSERT INTO lead_events"));
    try {
      const res = await confirm("mona", a.actionId);
      expect(res.status).toBe(500);
      expect(res.text).not.toMatch(/INSERT|exploded|\.js:\d+/);
      expect(cap).toHaveBeenCalledTimes(1);
      expect((await eventsAfter(mark, 101)).length).toBe(0);
      expect((await lead(101)).stage).toBe("contacted");
    } finally { boom.mockRestore(); cap.mockRestore(); }
  });

  // ---- 4. PII ----
  T("Z.pii", "no client name (ar/en) or phone digits in anything printed or in operation_logs / search_log / assistant_feedback / error_events", async () => {
    // one more pass of name-bearing questions and writes so the scan covers them even when this case runs alone
    await ask("owner", "انقل محمد عبد العزيز لمهتم");
    const w = await ask("mona", "Add note to Sara Magdy: call 01100000105");
    await confirm("mona", w.actionId);
    const names = [...new Set(LEADS.map((l) => l[1]).concat(["Hidden Sentinel"]))];
    const phones = LEADS.map((l) => `20110000${l[0]}`).concat(["201200000901"]);
    const phoneRe = (p) => new RegExp(String(p).slice(2).split("").join("[\\s.-]?"));
    const tables = {};
    for (const t of ["operation_logs", "search_log", "assistant_feedback", "error_events"]) {
      tables[t] = JSON.stringify(await h.query(`SELECT * FROM ${t}`));
    }
    const hay = { printed: PRINTED.join("\n"), ...tables };
    for (const [where, text] of Object.entries(hay)) {
      for (const n of names) if (text.includes(n)) throw new Error(`client name "${n}" found in ${where}`);
      for (const p of phones) if (phoneRe(p).test(text)) throw new Error(`phone ${p.slice(0, 5)}… found in ${where}`);
    }
    expect(PRINTED.length).toBeGreaterThanOrEqual(0);
  });
});
