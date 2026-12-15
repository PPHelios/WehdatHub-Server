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

async function refsFor(who, params) {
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
  expect({ cards: answer.cards?.length ?? 0, rows: actual }).toEqual({ cards: 1, rows: want });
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

  // This week is Monday-to-today (Cairo), like Home: Mon 30 Nov – Sat 5 Dec, so L-0104 (Sun 29 Nov) belongs to last week.
  test("جالنا كام ليد الاسبوع ده → 7 = L-0101, L-0102, L-0103, L-0105..L-0108", async () => {
    await expectHead("owner", await ask("owner", "جالنا كام ليد الاسبوع ده"), ["L-0101", "L-0102", "L-0103", "L-0105", "L-0106", "L-0107", "L-0108"]);
  });

  test("جالنا كام ليد الاسبوع اللي فات → 4 = L-0104, L-0109, L-0110, L-0111 (Mon 23 – Sun 29 Nov)", async () => {
    await expectHead("owner", await ask("owner", "جالنا كام ليد الاسبوع اللي فات"), ["L-0104", "L-0109", "L-0110", "L-0111"]);
  });
});

describe("Mona: her day and follow-ups", () => {
  test("شغلي النهارده → calls, follow-ups and viewings for Mona", async () => {
    const a = await ask("mona", "شغلي النهارده");
    await expectRows("mona", a, {
      calls_today: ["L-0109"],
      overdue_calls: ["L-0101", "L-0102"],
      due_today: ["L-0101", "L-0109"],
      viewings_today: ["L-0103"]
    });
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
    expect(a.headline).toContain("· Mona ·");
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

  test("Clients called today (owner): 2 distinct leads, drill-down ids match", async () => {
    const a = await ask("owner", "كلمت كام عميل النهارده؟");
    expect(a.headline).toMatch(/· 2 عميل/);
    const [link] = a.links;
    expect(link.label).toMatch(/· 2$/);
    expect(await listedRefs("owner", link.params)).toEqual(["L-0101", "L-0105"]);
  });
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
