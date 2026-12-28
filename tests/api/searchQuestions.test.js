// Every question the help page and Search shortcuts offer is answered, for every role it is offered to.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));
jest.mock("../../lib/rateLimit", () => ({ ...jest.requireActual("../../lib/rateLimit"), apiGate: async () => true }));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const Leads = require("../../services/leads");
const Set = require("../harness/assistantDataset");
const { GROUPS } = require("../../domain/searchQuestions");

jest.setTimeout(600000);

let h;
let client;
const hdr = {};
const api = () => request(h.app.app);

beforeAll(async () => {
  h = await createHarness();
  await Set.seed(h);
  await h.query("UPDATE brokers SET name = 'منى سعيد' WHERE id = $1", [h.BROKERS.colleague.id]);
  await h.query("UPDATE brokers SET role = 'data_entry' WHERE id = $1", [Set.EXTRA.b3.id]);
  const [mine] = await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]);
  client = "محمد عبد الله";
  await Leads.captureLead(h.pool, mine, { phones: "01077776666", name: client });
  for (const [role, id] of Object.entries({ o: h.BROKERS.admin.id, t: Set.EXTRA.tl1.id, b: h.BROKERS.broker.id, d: Set.EXTRA.b3.id })) {
    const [row] = await h.query("SELECT * FROM brokers WHERE id = $1", [id]);
    const code = await WebAuth.issueLoginCode(h.pool, { id: row.id, agency_id: row.agency_id });
    hdr[role] = { Authorization: `Bearer ${(await api().post("/api/v1/auth/code/verify").send({ phone: row.phone_number, code })).body.token}` };
  }
});
afterAll(() => closeHarness());

let sent = 0;
async function ask(role, template, lang) {
  const q = template.replace(/\{name\}/g, "منى").replace(/\{client\}/g, client).replace(/\{area\}/g, lang === "ar" ? "التجمع" : "New Cairo").replace(/\{code\}/g, "A-100");
  await h.query("DELETE FROM helper_actions");
  const res = await api().post("/api/v1/assistant/query").set(hdr[role]).send({ q, mode: "auto", actionId: `sq-${++sent}-xxxxxxxx` });
  return { status: res.status, ...res.body };
}
const wordings = (item) => [[item.ar, item.en], ...(item.also || [])].flatMap(([ar, en]) => [["ar", ar], ["en", en]]).filter(([, text]) => text);
const answered = (r) => r.status === 200 && !r.notForRole && r.intent !== "clarify";

test.each(GROUPS.map((g) => [g.id, g]))("%s: every wording is answered for the roles it is offered to", async (_id, group) => {
  const failed = [];
  for (const item of group.items) {
    for (const [lang, template] of wordings(item)) {
      for (const role of item.who) {
        const r = await ask(role, template, lang);
        if (!answered(r)) failed.push(`${role} "${template}" -> ${r.status} ${r.intent} ${r.headline || r.error || ""}`);
      }
    }
  }
  expect(failed).toEqual([]);
});

test("shortcuts name real people and places, and every one of them is answered", async () => {
  const failed = [];
  for (const role of "otbd") {
    const { body } = await api().get("/api/v1/assistant/shortcuts").set(hdr[role]);
    expect(body.groups.length).toBeGreaterThan(0);
    expect(body.groups.some((g) => g.id === "money")).toBe(role === "o");
    for (const group of body.groups) {
      expect(group.items.length).toBeLessThanOrEqual(5);
      expect(group.helpUrl).toContain(`app=1#q-${group.id}`);
      for (const item of group.items) {
        expect(`${item.ar} ${item.en}`).not.toContain("{");
        if (group.command || item.need) continue;
        for (const lang of ["ar", "en"]) {
          const r = await ask(role, item[lang], lang);
          if (!answered(r)) failed.push(`${role} "${item[lang]}" -> ${r.intent} ${r.headline || ""}`);
        }
      }
    }
  }
  expect(failed).toEqual([]);
});

test("an agency without teams gets no team group", async () => {
  const rows = await h.query("UPDATE brokers SET is_active = false WHERE role = 'team_lead' AND is_active RETURNING id");
  try {
    const { body } = await api().get("/api/v1/assistant/shortcuts").set(hdr.o);
    expect(body.groups.map((g) => g.id)).not.toContain("team");
  } finally {
    await h.query("UPDATE brokers SET is_active = true WHERE id = ANY($1::uuid[])", [rows.map((r) => r.id)]);
  }
});

test("a solo freelancer owner gets no company money group or manager attention shortcut", async () => {
  const SearchShortcuts = require("../../services/searchShortcuts");
  const actor = { id: h.BROKERS.owner.id, agency_id: h.AGENCY_A, role: "owner", workspace: { tier: "solo", members: 1 } };
  const out = await SearchShortcuts.forActor(h.pool, actor);
  expect(out.groups.map((g) => g.id)).not.toContain("money");
  const dayItems = out.groups.find((g) => g.id === "day")?.items || [];
  expect(dayItems.map((i) => i.id)).not.toContain("what needs my attention");
});

test("shortcuts return personalized favorites, recent queries and suggested counts", async () => {
  await h.query(
    "INSERT INTO saved_searches (agency_id, broker_id, name, filters, alerts_enabled) VALUES ($1, $2, 'My Zayed search', '{\"bedrooms_min\":3}'::jsonb, false)",
    [h.AGENCY_A, h.BROKERS.broker.id]
  );
  await h.query(
    "INSERT INTO search_log (agency_id, broker_id, channel, query_text, source) VALUES ($1, $2, 'web', 'شقة في زايد', 'parser')",
    [h.AGENCY_A, h.BROKERS.broker.id]
  );
  const { body } = await api().get("/api/v1/assistant/shortcuts").set(hdr.b);
  expect(body.favorites.map((f) => f.name)).toContain("My Zayed search");
  expect(body.recent).toContain("شقة في زايد");
  expect(Array.isArray(body.suggested)).toBe(true);
  expect(body.suggested.some((s) => s.id === "uncontacted" && s.count > 0)).toBe(true);
});

test("data entry with no active units still gets unit shortcuts marked need=unit", async () => {
  const rows = await h.query("UPDATE listings SET status = 'archived' WHERE status = 'active' RETURNING id");
  try {
    const { body } = await api().get("/api/v1/assistant/shortcuts").set(hdr.d);
    const units = body.groups.find((g) => g.id === "units");
    expect(units).toBeDefined();
    expect(units.items.length).toBeGreaterThan(0);
    for (const item of units.items) {
      expect(item.need).toBe("unit");
      expect(`${item.ar} ${item.en}`).not.toContain("{");
    }
  } finally {
    await h.query("UPDATE listings SET status = 'active' WHERE id = ANY($1::uuid[])", [rows.map((r) => r.id)]);
  }
});

test("an area with «new» in its name still means ready resale units, not developer projects", () => {
  const { classifyAssistantQuery } = require("../../domain/assistantRouter");
  for (const area of ["القاهرة الجديدة", "العاصمة الإدارية الجديدة", "مصر الجديدة"]) {
    expect(classifyAssistantQuery({ text: `شقق استلام فوري في ${area}` })).toMatchObject({ route: "unit_search", market: "resale" });
  }
});

test("company money is never shown to a broker or a team lead", async () => {
  for (const role of ["t", "b"]) {
    for (const [lang, q] of [["ar", "الشركه اخدت كام"], ["en", "how much did the brokers get"]]) {
      expect((await ask(role, q, lang)).notForRole).toBe(true);
    }
  }
});

test("one person's deals are only that person's, however it is worded", async () => {
  const count = (r) => r.headline.match(/\d+/)[0];
  const exact = count(await ask("o", "{name} قفل كام صفقة الشهر ده", "ar"));
  for (const [lang, q] of [["ar", "صفقات {name} الشهر ده"], ["en", "how many deals did {name} close this month"], ["en", "deals closed by {name} this month"]]) {
    const r = await ask("o", q, lang);
    expect(r.headline).toContain("منى سعيد");
    expect(count(r)).toBe(exact);
  }
});

test("company money follows the period picked on Home and offers no link to an empty list", async () => {
  await h.query("DELETE FROM helper_actions");
  const homeContext = { scope: "agency", from: "2000-01-01T00:00:00.000Z", to: "2000-01-08T00:00:00.000Z" };
  const res = await api().post("/api/v1/assistant/query").set(hdr.o).send({ q: "الشركه اخدت كام", mode: "auto", lang: "ar", homeContext });
  expect(res.body.windowLabel).toContain("2000-01-01");
  expect(res.body.headline).toBe("الباقي للشركة: 0 ج.م");
  expect(res.body.links).toEqual([]);
});

test("report answers say the result in words and open the same days", async () => {
  const say = async (q, extra = {}) => (await api().post("/api/v1/assistant/query").set(hdr.o).send({ q, mode: "auto", lang: "ar", ...extra })).body;
  const month = await say("ملخص الشهر");
  expect(month.windowLabel).toBe("الشهر ده");
  expect(month.headline).toMatch(/^نشاط الشركة: \d+ صفقة/);
  const homeContext = { scope: "agency", from: "2000-01-01T00:00:00.000Z", to: "2000-01-08T00:00:00.000Z" };
  const lost = await say("ليه بنخسر الصفقات", { homeContext });
  expect(lost.headline).toBe("مفيش صفقات اتقفلت ولا اتخسرت في الفترة دي");
  expect(lost.links[0].params).toEqual({ from: homeContext.from, to: homeContext.to });
  const sources = await say("أحسن مصدر للليدز", { homeContext });
  expect(sources.headline).toBe("مفيش ليدز جديدة في الفترة دي");
  expect(sources.links[0].params).toEqual({ from: homeContext.from, to: homeContext.to });
  expect((await say("قارن أداء الشركة الشهر ده بالشهر اللي فات")).headline).toMatch(/مقابل/);
});

test("a month compares with the whole month before, and a period up to now is written in days", async () => {
  const say = async (q, extra = {}) => (await api().post("/api/v1/assistant/query").set(hdr.o).send({ q, mode: "auto", lang: "en", ...extra })).body;
  const { cairoDay } = require("../../domain/leadStages");
  const [y, m] = cairoDay(new Date()).split("-").map(Number);
  const name = new Date(Date.UTC(y, m - 2, 1)).toLocaleString("en-GB", { month: "long", timeZone: "UTC" });
  const days = new Date(Date.UTC(y, m - 1, 0)).getUTCDate();
  const month = await say("month summary");
  expect(month.cards[0].comparisonLabel).toBe(`Compared with 1 – ${days} ${name}${m === 1 ? ` ${y - 1}` : ""}`);
  const homeContext = { scope: "agency", from: "1999-12-31T22:00:00.000Z", to: new Date(Date.now() - 1000).toISOString() };
  const home = await say("الشركه اخدت كام", { homeContext });
  expect(home.windowLabel).not.toMatch(/\d\d:\d\d/);
});

test("Arabic answers name sources in Arabic", async () => {
  const body = (await api().post("/api/v1/assistant/query").set(hdr.o).send({ q: "ليدز فيسبوك الشهر ده", mode: "auto", lang: "ar" })).body;
  expect(body.headline).toContain("من فيسبوك");
});

test("another wording gives the question's own answer; sentences that only look like one are left alone", async () => {
  const same = async (said, question) => expect([said, (await ask("o", said, "ar")).headline]).toEqual([said, (await ask("o", question, "ar")).headline]);
  await same("عدد ليدز منى", "منى عنده كام ليد");
  await same("التارجت بتاعي", "فاضلي كام على التارجت");
  await same("ذكرني أكلم {client} بكرة الساعة 4", "فكرني أكلم {client} بكرة الساعة 4");
  const { readings } = require("../../domain/searchQuestions");
  for (const said of ["overdue leads", "new leads", "leads", "متابعات متأخرة", "ليدز جديدة", "شقة في التجمع", "صفقات في التجمع", "how many deals this month"]) expect([said, readings(said).filter((r) => !r.slots.name && !r.slots.client)]).toEqual([said, []]);
  for (const said of ["overdue leads", "resale deals", "how many deals this month"]) expect([said, (await ask("o", said, "en")).intent]).not.toEqual([said, "clarify"]);
});
