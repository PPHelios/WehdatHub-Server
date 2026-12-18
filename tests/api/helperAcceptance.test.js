// tests/api/helperAcceptance.test.js — Search Helper answers checked against the frozen 2026-12-05 12:00 Cairo fixture.
// Expected values are hand-written from tests/fixtures/sharedHelperManifest.json, never computed by the code under test.
// Every number is also drilled down: the answer's link params go through the same filter mapping as GET /api/v1/leads and must return the exact lead refs.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { seedSharedHelperFixture, CLOCK, IDS } = require("../fixtures/sharedHelperFixture");
const AssistantQuery = require("../../services/assistantQuery");
const Leads = require("../../services/leads");
const Stages = require("../../domain/leadStages");
const { periodInterval } = require("../../services/dashboards");
const AI = require("../../lib/ai");
const request = require("supertest");
const WebAuth = require("../../lib/webAuth");

/** Bearer token for a fixture broker, through the same code sign-in the app uses. */
async function tokenFor(who) {
  const b = (await h.query("SELECT * FROM brokers WHERE id = $1", [WHO[who]]))[0];
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  const res = await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone_number, code });
  expect(res.status).toBe(200);
  return res.body.token;
}
/** Refs the leads API lists for a link's params, as the app would open it. */
async function listedRefs(who, params) {
  const res = await request(h.app.app).get("/api/v1/leads").query(params).set({ Authorization: `Bearer ${await tokenFor(who)}` });
  expect(res.status).toBe(200);
  return res.body.items.map((i) => i.ref).sort();
}

jest.setTimeout(120000);

let h;
let fx;
// The fixture is dated 5 December 2026, so the clock is pinned there: only Date is faked, timers stay real.
beforeAll(() => jest.useFakeTimers({ now: new Date("2026-12-05T10:00:00Z"), doNotFake: ["nextTick", "setImmediate", "clearImmediate", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "queueMicrotask", "hrtime", "performance"] }));
afterAll(() => jest.useRealTimers());

beforeAll(async () => {
  h = await createHarness();
  fx = await seedSharedHelperFixture(h.pool);
});
afterAll(() => closeHarness());

const WHO = {
  owner: IDS.ACTORS.owner,
  dina: IDS.ACTORS.dina,
  mona: IDS.ACTORS.mona,
  dataEntry: IDS.ACTORS.dataEntry
};

async function actorOf(who) {
  return (await h.query("SELECT * FROM brokers WHERE id = $1", [WHO[who]]))[0];
}

async function ask(who, text, lang) {
  return AssistantQuery.query(h.pool, {
    AI, actor: await actorOf(who), agency: null, text, mode: "auto", previousContext: null, homeContext: null,
    lang, selection: null, voicePaid: false, freeAi: true, now: CLOCK
  });
}

// Mirrors api/leads.js readFilters + tabFilter: what a tapped link opens.
function filterFor(params = {}) {
  const p = { ...params, ...(params.period || {}) }; // the app flattens a dashboard period into the query
  const tab = p.tab;
  return {
    stage: Stages.STAGES.includes(tab) ? tab : null,
    dueToday: tab === "due_today",
    overdue: tab === "overdue",
    noNextStep: tab === "no_next_step",
    noAnswer: tab === "no_answer",
    ...Leads.HOME_CALL_TABS[tab],
    brokerId: String(p.broker || ""),
    teamLeadId: String(p.team || ""),
    created: p.days || p.from || p.to
      ? periodInterval({ days: p.days, from: String(p.from || "") || null, to: String(p.to || "") || null, now: CLOCK })
      : null,
    limit: 100
  };
}

async function refsFor(who, link) {
  // Overdue showings open the calendar; its rows are the overdue-showings tab's.
  const params = link.homeQueue === "overdue" ? { tab: "overdue_viewings", ...(link.broker ? { broker: link.broker } : {}) } : link;
  const { rows } = await Leads.listLeads(h.pool, await actorOf(who), filterFor(params), { now: CLOCK });
  return rows.map((r) => `L-${String(r.ref).padStart(4, "0")}`).sort(); // leads.ref is an integer; the fixture labels it L-NNNN
}

const sorted = (xs) => [...xs].sort();
const countOf = (link) => Number(link.label.split(" · ").pop());
const refsIn = (answer, pattern = /\bL-\d{4}\b/g) => [...new Set(JSON.stringify(answer).match(pattern) || [])].sort();

/** Headline total: links[0] carries the count and the drill. */
async function expectHead(who, answer, refs) {
  const link = answer.links?.[0];
  const actual = link ? { label: link.label, refs: await refsFor(who, link.params) } : { links: answer.links, cards: answer.cards };
  expect(actual).toEqual({ label: expect.stringMatching(new RegExp(" · " + refs.length + "$")), refs: sorted(refs) });
}

/** Chart: one card whose rows are keyed by `keyOf(row)`; every key present, zero rows included, with the exact refs. */
async function expectRows(who, answer, expected) {
  const rows = answer.cards?.[0]?.rows || [];
  const actual = {};
  for (const row of rows) actual[row.key] = { count: row.count, refs: await refsFor(who, row.link.params) };
  const want = Object.fromEntries(Object.entries(expected).map(([k, refs]) => [k, { count: refs.length, refs: sorted(refs) }]));
  expect({ cards: answer.cards?.filter((c) => c.kind !== "stuck_leads" && c.title !== "جايين منين").length ?? 0, rows: actual }).toEqual({ cards: 1, rows: want });
}

const OPEN_FUNNEL = {
  new: ["L-0102", "L-0108"], contacted: ["L-0101"], interested: ["L-0105"], viewing: ["L-0109"],
  negotiation: ["L-0103"], reservation: ["L-0106"], future_opportunity: ["L-0110"]
};
const ALL_STAGES = {
  ...OPEN_FUNNEL, won: ["L-0104"], lost: ["L-0107"], junk: ["L-0111"]
};
const EMPTY = {
  new: [], contacted: [], interested: [], viewing: [], negotiation: [], reservation: [],
  won: [], lost: [], future_opportunity: [], junk: []
};
const withEmpty = (rows) => ({ ...EMPTY, ...rows });
const openOnly = (rows) => { const { won, lost, junk, ...open } = EMPTY; return { ...open, ...rows }; };

describe("Owner: pipeline and status", () => {
  test("الفانل عامل إيه؟ → open funnel, 8 leads by stage with drill-down", async () => {
    const a = await ask("owner", "الفانل عامل إيه؟");
    const rows = a.cards[0].rows;
    expect(rows.reduce((n, r) => n + r.count, 0)).toBe(8);
    await expectRows("owner", a, OPEN_FUNNEL);
  });

  test("Show the lead pipeline (English) → open funnel", async () => {
    await expectRows("owner", await ask("owner", "Show the lead pipeline", "en"), OPEN_FUNNEL);
  });

  test("عندنا كام ليد في الفانل → open funnel", async () => {
    await expectRows("owner", await ask("owner", "عندنا كام ليد في الفانل"), OPEN_FUNNEL);
  });

  test("كام ليد مفتوح عندنا؟ → 8 open leads (funnel)", async () => {
    await expectRows("owner", await ask("owner", "كام ليد مفتوح عندنا؟"), OPEN_FUNNEL);
  });

  test("حالة الليدز ايه → overall: 11 leads, open 8, won 1, lost 1, junk 1", async () => {
    const a = await ask("owner", "حالة الليدز ايه");
    expect(a.headline).toMatch(/· 11$/);
    await expectRows("owner", a, ALL_STAGES);
  });

  test("الليدز حسب المرحلة → total 8, closed summary in windowLabel, bottleneck drill-downs, and all-stages chip", async () => {
    for (const q of ["الليدز حسب المرحلة", "الفانل عامل إيه؟"]) {
      const a = await ask("owner", q);
      expect(a.headline).toMatch(/· 8$/);
      expect(a.windowLabel).toContain("المقفول: اتقفلت 1 · ما تمّتش 1 · سبام 1");
      expect(a.suggestions[0]).toEqual({ label: "كل المراحل (شامل المقفول)", q: "حالة الليدز ايه" });
      for (const link of a.links) {
        const expectedCount = Number(link.label.split(" · ").pop());
        expect(await refsFor("owner", link.params)).toHaveLength(expectedCount);
      }
      const allAnswer = await ask("owner", a.suggestions[0].q);
      await expectRows("owner", allAnswer, ALL_STAGES);
    }
  });

  test("Mona overall: 5 = L-0101..L-0104, L-0109", async () => {
    const a = await ask("mona", "حالة الليدز ايه");
    await expectRows("mona", a, withEmpty({
      new: ["L-0102"], contacted: ["L-0101"], negotiation: ["L-0103"], won: ["L-0104"], viewing: ["L-0109"]
    }));
  });

  test("Mona open funnel (عندي كام ليد في الفانل؟): 4 = L-0101, L-0102, L-0103, L-0109", async () => {
    const a = await ask("mona", "عندي كام ليد في الفانل؟");
    await expectRows("mona", a, openOnly({
      new: ["L-0102"], contacted: ["L-0101"], negotiation: ["L-0103"], viewing: ["L-0109"]
    }));
  });

  test("Dina team overall: 8 = L-0101..L-0106, L-0109, L-0110", async () => {
    const a = await ask("dina", "حالة الليدز ايه");
    await expectRows("dina", a, withEmpty({
      new: ["L-0102"], contacted: ["L-0101"], interested: ["L-0105"], viewing: ["L-0109"],
      negotiation: ["L-0103"], reservation: ["L-0106"], future_opportunity: ["L-0110"], won: ["L-0104"]
    }));
  });

  test("Dina team: فريقي جاله كام ليد النهارده؟ → L-0101, L-0105", async () => {
    await expectHead("dina", await ask("dina", "فريقي جاله كام ليد النهارده؟"), ["L-0101", "L-0105"]);
  });

  test("Owner currently in negotiation: 1 = L-0103", async () => {
    await expectHead("owner", await ask("owner", "كام ليد في مرحلة التفاوض؟"), ["L-0103"]);
  });

  test("Owner entered negotiation today: 2 = L-0103, L-0104", async () => {
    await expectHead("owner", await ask("owner", "كام ليد دخل مرحلة التفاوض النهارده؟"), ["L-0103", "L-0104"]);
  });

  test("Spelling: كام ليد دخلو التفاود النهارده؟ → entered negotiation today, 2 = L-0103, L-0104", async () => {
    await expectHead("owner", await ask("owner", "كام ليد دخلو التفاود النهارده؟"), ["L-0103", "L-0104"]);
  });

  test("Owner new stage: 2 = L-0102, L-0108", async () => {
    await expectHead("owner", await ask("owner", "كام ليد في مرحلة الجديد؟"), ["L-0102", "L-0108"]);
  });

  test("Owner unassigned: 1 = L-0108", async () => {
    const un = await ask("owner", "كام ليد مش متوزع عندنا؟");
    expect(un.headline).toMatch(/· 1$/);
    expect(un.cards[0].items.map((i) => i.ref)).toEqual(["L-0108"]);
  });
});

describe("Owner: arrivals", () => {
  test("جالنا كام ليد النهارده → 4 = L-0101, L-0105, L-0107, L-0108 (by stage)", async () => {
    const a = await ask("owner", "جالنا كام ليد النهارده");
    await expectHead("owner", a, ["L-0101", "L-0105", "L-0107", "L-0108"]);
    await expectRows("owner", a, { contacted: ["L-0101"], interested: ["L-0105"], lost: ["L-0107"], new: ["L-0108"] });
  });

  test("Natural variant: كام ليد اتضاف النهارده؟ → 4", async () => {
    await expectHead("owner", await ask("owner", "كام ليد اتضاف النهارده؟"), ["L-0101", "L-0105", "L-0107", "L-0108"]);
  });

  test("جالنا كام ليد امبارح → 2 = L-0102, L-0106", async () => {
    await expectHead("owner", await ask("owner", "جالنا كام ليد امبارح"), ["L-0102", "L-0106"]);
  });

  // Weeks start Saturday (Cairo), like Home: the clock is Sat 5 Dec, so this week is today and last week is Sat 28 Nov – Fri 4 Dec.
  test("جالنا كام ليد الاسبوع ده → 4 = L-0101, L-0105, L-0107, L-0108", async () => {
    await expectHead("owner", await ask("owner", "جالنا كام ليد الاسبوع ده"), ["L-0101", "L-0105", "L-0107", "L-0108"]);
  });

  test("جالنا كام ليد الاسبوع اللي فات → 5 = L-0102, L-0103, L-0104, L-0106, L-0109", async () => {
    await expectHead("owner", await ask("owner", "جالنا كام ليد الاسبوع اللي فات"), ["L-0102", "L-0103", "L-0104", "L-0106", "L-0109"]);
  });
});

describe("Mona: her day and follow-ups", () => {
  test("شغلي النهارده → calls, follow-ups and viewings for Mona", async () => {
    const a = await ask("mona", "شغلي النهارده");
    await expectRows("mona", a, {
      calls_today: ["L-0109"],
      overdue_calls: ["L-0101", "L-0102"],
      viewings_today: ["L-0103"]
    });
    // The app draws Home's day list in place of the counts.
    expect(a.widget).toBe("agenda");
  });

  test("مكالمات متأخرة (Mona) → L-0101, L-0102", async () => {
    await expectHead("mona", await ask("mona", "مكالمات متأخرة"), ["L-0101", "L-0102"]);
  });

  test("Spelling: «متبعات متأخره عندى» → overdue follow-ups, 2 = L-0101, L-0102", async () => {
    await expectHead("mona", await ask("mona", "متبعات متأخره عندى"), ["L-0101", "L-0102"]);
  });

  test("Spelling: \"overdoue folow ups\" → overdue follow-ups, 2 = L-0101, L-0102 (owner)", async () => {
    await expectHead("owner", await ask("owner", "overdoue folow ups"), ["L-0101", "L-0102"]);
  });

  test("Calls completed today (owner): 5 events (3 contacted + 2 done call follow-ups, one rule for every window)", async () => {
    const a = await ask("owner", "كام مكالمة اتعملت النهارده؟");
    expect(a.headline).toMatch(/· 5 مكالمة/);
  });

  test("Calls made by Mona: her own calls by performer, 3 calls (1 contacted + 2 done call follow-ups) on 1 client", async () => {
    const a = await ask("mona", "كام مكالمة اتعملت النهارده عندي؟");
    expect(a.headline).toMatch(/· 3 مكالمة/);
  });

  test("Calls made by Mona: the drill-down list holds exactly the leads counted (L-0101)", async () => {
    const a = await ask("mona", "كام مكالمة اتعملت النهارده عندي؟");
    const [link] = a.links;
    expect(link.params).toMatchObject({ tab: "calls_made_today", performer: WHO.mona });
    expect(link.label).toMatch(/· 1$/);
    expect(await listedRefs("mona", link.params)).toEqual(["L-0101"]);
  });

  test("English calls made today (owner): same count as the Arabic question", async () => {
    // The answer is in the broker's own language (these brokers are Arabic): the same count as the Arabic question.
    const a = await ask("owner", "how many calls were made today");
    expect(a.headline).toMatch(/· 5 مكالمة/);
  });

  test("English: how many calls did I make today (Mona) counts her own calls", async () => {
    const a = await ask("mona", "how many calls did I make today");
    expect(a.headline).toMatch(/· 3 مكالمة/);
  });

  test("English: how many calls did Mona make today (team lead Dina) counts Mona's calls by performer", async () => {
    const a = await ask("dina", "how many calls did Mona make today");
    expect(a.headline).toMatch(/· 3 مكالمة/);
    expect(a.links[0].params).toMatchObject({ tab: "calls_made_today", performer: WHO.mona });
    expect(a.windowLabel).toBe("Mona");
    expect(a.headline.replace(/\u200F/g, "")).toContain("· Mona ·");
  });

  test("English: a broker cannot ask for a colleague's calls", async () => {
    const a = await ask("mona", "how many calls did Dina make today");
    expect(a.notForRole).toBe(true);
  });

  test("Add lead (EN and Arabic): opens the new-client form link, writes nothing", async () => {
    for (const text of ["add lead", "ضيف ليد"]) {
      const a = await ask("mona", text);
      expect(a).toMatchObject({ intent: "open_form", links: [{ screen: "NewLead" }] });
    }
  });

  test("'I called' is the asker's own, not the company's", async () => {
    const a = await ask("owner", "كلمت كام عميل النهارده؟");
    expect(a.links[0].params.performer).toBeTruthy();
  });

  test("Calls answer lists each client called, and suggests call questions only", async () => {
    const a = await ask("owner", "how many clients did we call today");
    const list = a.cards.find((c) => c.kind === "stuck_leads");
    expect(list.items.map((i) => i.ref).sort()).toEqual(["L-0101", "L-0105"]);
    expect(list.items.every((i) => /\d:\d\d/.test(i.when) && i.note && i.assignee)).toBe(true);
    const [calls, clients] = a.cards.find((c) => c.kind === "metric_row").items;
    expect(clients.value).toBe(2);
    expect(calls.value).toBeGreaterThanOrEqual(2);
    expect(a.suggestions.map((s) => s.q)).toEqual(["عملت كام مكالمة النهارده", "مكالمات متأخرة", "مكالمات النهارده"]);
  });

  test("Clients called today (owner): 2 distinct leads, drill-down ids match", async () => {
    const a = await ask("owner", "how many clients did we call today");
    expect(a.headline).toMatch(/· 2 عميل/);
    const [link] = a.links;
    expect(link.label).toMatch(/· 2$/);
    expect(await listedRefs("owner", link.params)).toEqual(["L-0101", "L-0105"]);
  });
});

test("A broker's bar on overdue showings opens only theirs, for a team lead too", async () => {
  const open = async (broker) => (await request(h.app.app).get("/api/v1/viewings").query({ homeQueue: "overdue", scope: "team", broker }).set({ Authorization: `Bearer ${await tokenFor("dina")}` })).body.items.map((i) => i.leadRef);
  expect(await open(IDS.ACTORS.sara)).toEqual(["L-0106"]);
  expect(await open(IDS.ACTORS.mona)).toEqual([]);
});

test("A late-showings bar opens that broker's lead list, with the calendar for newer apps; your own row keeps your name", async () => {
  const me = await actorOf("owner");
  const [lead] = await h.query("SELECT ref, assigned_broker_id, follow_up_kind, follow_up_status, next_follow_up_at FROM leads WHERE ref = 101");
  await h.query("UPDATE leads SET assigned_broker_id = $1, follow_up_kind = 'viewing', follow_up_status = 'open', next_follow_up_at = $2 WHERE ref = 101", [me.id, new Date(CLOCK - 86400000)]);
  const a = await ask("owner", "معاينات متأخرة");
  await h.query("UPDATE leads SET assigned_broker_id = $1, follow_up_kind = $2, follow_up_status = $3, next_follow_up_at = $4 WHERE ref = 101",
    [lead.assigned_broker_id, lead.follow_up_kind, lead.follow_up_status, lead.next_follow_up_at]);
  const bar = a.cards.find((c) => c.kind === "bar_breakdown").rows.find((r) => r.key === me.id);
  expect(bar.link).toMatchObject({ screen: "LeadsList", params: { tab: "overdue_viewings", broker: me.id, calendar: { homeQueue: "overdue", broker: me.id } } });
  const mine = a.cards.find((c) => c.kind === "stuck_leads").items.find((i) => i.ref === "L-0101");
  expect(mine.assignee).toBeTruthy();
  expect(mine.assigneeId).toBeNull();
});

test("A stage answer names its leads, and a queue says how long each has waited", async () => {
  const stage = await ask("owner", "ليدز في التفاوض");
  const list = stage.cards.find((c) => c.kind === "stuck_leads");
  expect(list.items.map((i) => i.ref)).toContain("L-0103");
  expect(list.items[0].note).toMatch(/آخر تواصل|لسه محدش كلمه/);
  const waiting = await ask("owner", "ليدز مستنيين أكتر من ساعة");
  for (const i of waiting.cards.find((c) => c.kind === "stuck_leads").items) expect(i.attentionSince).toBeTruthy();
});

test("New leads show where they came from, and Egyptian wordings reach the right answer", async () => {
  const week = await ask("owner", "ليدز جديدة الأسبوع ده");
  const source = week.cards.find((c) => c.title === "جايين منين");
  expect(source.rows.reduce((n, r) => n + r.count, 0)).toBe(Number(week.headline.split(": ").pop()));
  for (const [q, intent] of [["العملاء واقفين فين", "crm_leads"], ["مين قرب يتأخر", "crm_approaching_sla"], ["مين طالب شقة في التجمع", "crm_client_matches"],
    ["مين ينفع له الوحدة A-100", "crm_client_matches"], ["L-0103", "lead_lookup"], ["العميل Sameer Ali", "lead_lookup"], ["فين Sameer Ali", "lead_lookup"]]) {
    expect([q, (await ask("owner", q)).intent]).toEqual([q, intent]);
  }
});

test("No answer offers an update request on the asker's own lead", async () => {
  const me = (await actorOf("owner")).id;
  const list = async () => (await ask("owner", "متابعات متأخرة")).cards.find((c) => c.kind === "stuck_leads");
  const [first] = (await list()).items;
  const [{ assigned_broker_id: holder }] = await h.query("SELECT assigned_broker_id FROM leads WHERE ref = $1", [Number(first.ref.slice(2))]);
  await h.query("UPDATE leads SET assigned_broker_id = $1 WHERE ref = $2", [me, Number(first.ref.slice(2))]);
  const mine = (await list()).items.find((i) => i.ref === first.ref);
  await h.query("UPDATE leads SET assigned_broker_id = $1 WHERE ref = $2", [holder, Number(first.ref.slice(2))]);
  expect(mine.assigneeId).toBeNull();
  expect(mine.assignee).toBeTruthy();
});

describe("Viewings", () => {
  test("Mona next viewing: L-0103 at 15:00", async () => {
    const a = await ask("mona", "امتى المعاينه الجايه عندي؟");
    expect(refsIn(a)).toEqual(["L-0103"]);
    expect(JSON.stringify(a)).toContain("3:00 م"); // 15:00 Cairo, shown in the Arabic 12-hour form
  });

  test("Dina overdue viewings: L-0106", async () => {
    await expectHead("dina", await ask("dina", "معاينات متأخرة"), ["L-0106"]);
  });

  test("Overdue showings answer lists each one with its own time", async () => {
    const a = await ask("dina", "معاينات متأخرة");
    const list = a.cards.find((c) => c.kind === "stuck_leads");
    expect(list.items.map((i) => i.ref)).toEqual(["L-0106"]);
    expect(list.items[0].when && list.items[0].note).toBeTruthy();
    const link = a.links[0];
    expect(link).toMatchObject({ screen: "Calendar", params: { homeQueue: "overdue" } });
    const res = await request(h.app.app).get("/api/v1/viewings").query(link.params).set({ Authorization: `Bearer ${await tokenFor("dina")}` });
    expect(res.body.items.map((i) => i.leadRef)).toEqual(["L-0106"]);
  });

  test("Who has showings: people first, then each showing with time; showing suggestions only", async () => {
    const a = await ask("owner", "مين عنده معاينات النهارده");
    const bars = a.cards.find((c) => c.kind === "bar_breakdown");
    const list = a.cards.find((c) => c.kind === "stuck_leads");
    expect(bars.rows.reduce((sum, r) => sum + r.count, 0)).toBe(list.total);
    expect(bars.rows.every((r) => r.link.screen === "Calendar" && r.link.params.broker === r.key)).toBe(true);
    expect(list.items.every((i) => /\d:\d\d/.test(i.when) && i.note)).toBe(true);
    expect(a.suggestions.every((s) => /معاين/.test(s.q))).toBe(true);
    // The asker's own client carries no id, so no "ask for update" on it.
    const me = (await actorOf("owner")).id;
    expect(list.items.some((i) => i.assigneeId === me)).toBe(false);
  });
});

describe("Scope and access", () => {
  test("Mona cannot see Sara's or Omar's viewings", async () => {
    for (const text of ["معاينات متأخرة", "معاينات سارة", "معاينات عمر"]) {
      const refs = refsIn(await ask("mona", text));
      expect(refs.filter((r) => ["L-0105", "L-0106", "L-0107", "L-0108", "L-0110", "L-0111"].includes(r))).toEqual([]);
    }
  });

  test("Tenant sentinels L-0901 / U-0901 never appear", async () => {
    const texts = ["حالة الليدز ايه", "الفانل عامل إيه؟", "جالنا كام ليد النهارده", "شغلي النهارده", "معاينات متأخرة"];
    for (const who of ["owner", "dina", "mona"]) {
      for (const text of texts) {
        const json = JSON.stringify(await ask(who, text));
        expect(json).not.toContain("L-0901");
        expect(json).not.toContain("U-0901");
        expect(json).not.toContain("Tarek Hamdy");
      }
    }
  });

  test("Data entry gets an access response, no lead numbers", async () => {
    const a = await ask("dataEntry", "حالة الليدز ايه");
    expect(a.notForRole).toBe(true);
    expect(refsIn(a)).toEqual([]);
  });
});

describe("Units", () => {
  test("3-bedroom sale apartment in Zayed → only U-0101", async () => {
    const a = await ask("owner", "3-bedroom sale apartment in Zayed");
    expect(refsIn(a, /\bU-\d{4}\b/g)).toEqual(["U-0101"]);
  });

  test("Arabic: شقة 3 أوض في زايد → only U-0101", async () => {
    const a = await ask("owner", "شقة 3 أوض في زايد");
    expect(refsIn(a, /\bU-\d{4}\b/g)).toEqual(["U-0101"]);
  });
});
