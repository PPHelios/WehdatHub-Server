"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const { createSession } = require("../../lib/webAuth");
const Router = require("../../domain/assistantRouter");
const D = require("../harness/assistantDataset");

jest.setTimeout(90000);

test("owner compares signed deals by agency, broker and team through the mobile API", async () => {
  const h = await createHarness();
  try {
    const S = await D.seed(h);
    await h.query("UPDATE brokers SET name = 'خالد منصور' WHERE id = $1", [h.BROKERS.broker.id]);
    await h.query("UPDATE brokers SET name = 'سارة علي' WHERE id = $1", [h.BROKERS.colleague.id]);
    await h.query("UPDATE deals SET status = 'pending' WHERE agency_id = $1 AND ref = 1", [h.AGENCY_A]);
    const bearer = async (id) => (await createSession(h.pool, (await h.query("SELECT * FROM brokers WHERE id = $1", [id]))[0])).sid;
    const owner = await bearer(h.BROKERS.owner.id);
    const broker = await bearer(h.BROKERS.broker.id);

    const ask = async (q, token = owner, previousContext) => {
      const res = await request(h.app.app).post("/api/v1/assistant/query")
        .set("Authorization", `Bearer ${token}`).send({ q, lang: "ar", previousContext }).expect(200);
      return res.body;
    };
    const evidence = (filter, offset = 0, token = owner, status = 200) =>
      request(h.app.app).post("/api/v1/assistant/evidence").set("Authorization", `Bearer ${token}`)
        .send({ filter, offset }).expect(status).then((res) => res.body);
    const metricCards = (body) => body.cards.filter((card) => card.kind === "metric_row");
    const numbers = (body) => metricCards(body).map((card) => card.items.map((item) => item.value));
    const expected = (month, keys) => {
      const rows = S.deals.filter((deal) => deal.k !== 1 && D.ymdOf(deal.closed).startsWith(month) && (!keys || keys.includes(deal.who)));
      return [rows.length, rows.reduce((sum, deal) => sum + deal.price, 0), rows.reduce((sum, deal) => sum + deal.commission, 0)];
    };
    const current = S.cal.monthStart.slice(0, 7);
    const previous = S.cal.prevMonthStart.slice(0, 7);
    const agency = await ask("قارن أداء الشركة الشهر ده بالشهر اللي فات");
    expect(agency.intent).toBe("crm_performance_compare");
    expect(agency.aiUsed).toBe(false);
    expect(numbers(agency)).toEqual([expected(previous), expected(current)]);
    expect(metricCards(agency)[1].title).toMatch(new RegExp(`(– |· )${Number(S.cal.today.slice(8))} `));
    const dealRows = (await evidence(metricCards(agency)[1].items[0].evidence)).items;
    expect(dealRows).toHaveLength(expected(current)[0]);
    expect(dealRows.map((row) => row.status)).not.toContain("pending");
    expect(dealRows.reduce((sum, row) => sum + Number(row.value), 0)).toBe(expected(current)[1]);
    const opened = await request(h.app.app).get(`/api/v1/deals/${dealRows[0].ref}`).set("Authorization", `Bearer ${owner}`).expect(200);
    expect(opened.body.deal.id).toBe(dealRows[0].id);

    const individual = await ask("أداء خالد الشهر ده مقارنة بالشهر اللي فات");
    expect(numbers(individual)).toEqual([expected(previous, ["broker"]), expected(current, ["broker"])]);
    expect(metricCards(individual)[1].items[0].delta).toBe(1);

    const people = await ask("قارن أداء خالد وسارة الشهر ده");
    expect(numbers(people)).toEqual([expected(current, ["broker"]), expected(current, ["colleague"])]);
    expect(metricCards(people).map((card) => card.title.split(" · ")[0])).toEqual(["خالد منصور", "سارة علي"]);

    const team = await ask("قارن تيم Team Lead One وتيم Team Lead Two الشهر ده");
    expect(numbers(team)).toEqual([expected(current, ["broker", "colleague"]), expected(current, ["b3"])]);

    const three = await ask("أداء خالد آخر تلات شهور");
    expect(numbers(three)).toEqual([[0, 0, 0], expected(previous, ["broker"]), expected(current, ["broker"])]);
    expect(three.cards.find((card) => card.kind === "trend").points).toHaveLength(3);

    const year = await ask("أداء خالد الشهر ده مقارنة بنفس الشهر السنة اللي فاتت");
    expect(numbers(year)).toEqual([[0, 0, 0], expected(current, ["broker"])]);
    const elapsedDay = Number(S.cal.today.slice(8));
    expect(metricCards(year)[0].title).toMatch(elapsedDay === 1 ? /· 1 \S+ \d{4}$/ : /1 – \d{1,2} \S+ \d{4}$/);

    expect(metricCards(individual)[1].comparisonLabel).toMatch(/1 – \d{2} \S+/);
    const ranking = await ask("مين قفل أكتر صفقات الشهر ده؟");
    expect(ranking.cards.find((card) => card.kind === "trend").points.reduce((n, point) => n + point.value, 0)).toBe(expected(current)[0]);
    expect((await ask(ranking.suggestions[0].q)).intent).toBe("crm_performance_compare");
    const closed = await ask("قفلنا كام صفقة الشهر ده؟");
    const byBroker = closed.suggestions.find((s) => s.label === "الصفقات المقفولة لكل بروكر");
    const breakdown = await ask(byBroker.q, owner, closed.nextContext);
    expect(breakdown.intent).toBe("crm_team");
    expect(breakdown.cards.find((card) => card.kind === "trend").points.reduce((n, point) => n + point.value, 0)).toBe(expected(current)[0]);

    const namedClose = await ask("خالد قفل كام صفقة الشهر ده؟");
    expect(namedClose.headline).toContain("خالد منصور");
    expect(numbers(namedClose)[0][0]).toBe(expected(current, ["broker"])[0]);
    const lastMonth = namedClose.suggestions.find((s) => s.label === "الشهر اللي فات");
    expect(numbers(await ask(lastMonth.q, owner, namedClose.nextContext))[0][0]).toBe(expected(previous, ["broker"])[0]);
    const { from, to, brokerId, closedOnly } = metricCards(namedClose)[0].link.params;
    const register = await request(h.app.app).get("/api/v1/deals").set("Authorization", `Bearer ${owner}`)
      .query({ from, to, broker: brokerId, closedOnly: closedOnly ? "1" : undefined }).expect(200);
    expect(register.body.dealSummary.deals).toBe(numbers(namedClose)[0][0]);
    expect(register.body.items.every((d) => ["signed", "paid"].includes(d.status))).toBe(true);
    expect((await ask("قفلنا كام صفقة من يوم القبض؟")).intent).toBe("clarify");
    expect((await ask("ربحنا كام الشهر ده من الإيجار بس؟")).cards[0].items.map((i) => i.value)).toEqual([0, 0]);

    const leads = S.leads.filter((l) => l.who === "colleague").slice(0, 2);
    for (const lead of leads) {
      await h.query("UPDATE leads SET created_by_broker_id = $1, created_at = now() WHERE agency_id = $2 AND id = $3", [h.BROKERS.broker.id, h.AGENCY_A, lead.id]);
    }
    for (const [lead, kind, undone] of [[leads[0], "follow_up_done", false], [leads[0], "follow_up_done", false], [leads[1], "follow_up_done", false], [leads[1], "follow_up_done", true], [leads[1], "follow_up_set", false]]) {
      await h.query("INSERT INTO lead_events (agency_id, lead_id, broker_id, kind, created_at, undone_at) VALUES ($1, $2, $3, $4, now(), CASE WHEN $5::boolean THEN now() ELSE NULL END)",
        [h.AGENCY_A, lead.id, h.BROKERS.broker.id, kind, undone]);
    }
    expect(numbers(await ask("خالد ضاف كام ليد النهارده؟"))).toEqual([[2]]);
    expect(numbers(await ask("How many leads did Khaled add today?"))).toEqual([[2]]);
    const completed = await ask("خالد خلص كام متابعة النهارده وعلى كام ليد؟");
    expect(numbers(completed)).toEqual([[3, 2]]);
    const [eventsFilter, leadsFilter] = metricCards(completed)[0].items.map((item) => item.evidence);
    const events = (await evidence(eventsFilter)).items;
    const distinct = (await evidence(leadsFilter)).items;
    expect(events).toHaveLength(3);
    expect(distinct).toHaveLength(2);
    expect(new Set(events.map((item) => item.ref))).toEqual(new Set(distinct.map((item) => item.ref)));
    await evidence(eventsFilter, 0, broker, 403);
    await evidence({ ...eventsFilter, ids: ["invalid"] }, 0, owner, 422);
    await h.query(`INSERT INTO lead_events (agency_id, lead_id, broker_id, kind, created_at)
                   SELECT $1, $2, $3, 'follow_up_done', now() FROM generate_series(1, 19)`,
      [h.AGENCY_A, leads[0].id, h.BROKERS.broker.id]);
    const first = await evidence(eventsFilter);
    const second = await evidence(eventsFilter, first.nextOffset);
    expect(first.nextOffset).toBe(20);
    expect(second.nextOffset).toBeNull();
    expect(new Set([...first.items, ...second.items].map((item) => item.id)).size).toBe(22);
    expect(numbers(await ask("How many followups did Khaled do? And per how many leads?"))).toEqual([[22, 2]]);
    // Open now first (no all-time total), then how many of them arrived in Home's period.
    const held = await h.query("SELECT count(*) FILTER (WHERE stage NOT IN ('won','lost'))::int AS open, count(*)::int AS all FROM leads WHERE agency_id = $1 AND assigned_broker_id = $2", [h.AGENCY_A, h.BROKERS.broker.id]);
    const homeContext = { scope: "agency", from: "2000-01-01T00:00:00.000Z", to: "2000-01-08T00:00:00.000Z" };
    const inOldWeek = (await request(h.app.app).post("/api/v1/assistant/query").set("Authorization", `Bearer ${owner}`).send({ q: "خالد عنده كام ليد؟", lang: "ar", homeContext }).expect(200)).body;
    expect(numbers(inOldWeek)).toEqual([[held[0].open, 0]]);
    const fresh = metricCards(inOldWeek)[0].items[1].evidence;
    expect((await evidence(fresh)).items).toEqual([]);
    expect((await evidence({ kind: "assigned", ids: fresh.ids })).items.length).toBe(Math.min(held[0].all, 20));
    const responseTime = await ask("متوسط وقت الرد لخالد الشهر ده");
    expect(responseTime.headline).toContain("خالد منصور");
    const contacted = metricCards(responseTime)[0].items.find((item) => item.label === "ليدز اترد عليهم");
    const timed = await evidence(contacted.evidence);
    expect(timed.items).toHaveLength(contacted.value);
    expect(timed.items.every((row) => row.minutes >= 0)).toBe(true);
    expect((await ask("متوسط وقت الرد لتيم Team Lead One الشهر ده")).cards[1].rows.map((r) => r.label)).not.toContain("Broker Three");
    expect(numbers(await ask("عندنا كام تيم؟"))).toEqual([[2]]);
    expect(numbers(await ask("كام بروكر عندنا؟"))[0][0]).toBeGreaterThanOrEqual(3);
    expect((await ask("قارن أداء خالد الشهر ده بالشهر اللي فات", broker))).toMatchObject({ intent: "clarify", notForRole: true });
    expect((await ask("قارن أداء اسم مش موجود الشهر ده بالشهر اللي فات")).cards).toEqual([]);
  } finally {
    await closeHarness(h);
  }
});

test("the same month last year clamps leap-day dates in Cairo", () => {
  const { windows } = Router.classifyAssistantQuery({
    text: "compare agency performance this month vs same month last year",
    now: new Date("2028-02-29T12:00:00Z")
  });
  expect(windows.map((window) => window.inclusiveEndCairoDate)).toEqual(["2027-02-28", "2028-02-29"]);
  expect(Router.classifyAssistantQuery({ text: "قارن أول وحدتين" }).route).toBe("compare");
});

test("owner priority queues show the oldest lead first and reflect assignment and nudge distinctly", async () => {
  const h = await createHarness();
  try {
    const dataset = await D.seed(h);
    const [owner] = await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.owner.id]);
    const token = (await createSession(h.pool, owner)).sid;
    const make = (path, body) => request(h.app.app).post(`/api/v1${path}`).set("Authorization", `Bearer ${token}`).send(body).expect(200);
    const [target] = dataset.leads.filter((l) => l.tag === "unas");
    await h.query("UPDATE leads SET created_at = now() - interval '3 hours' WHERE id = $1", [target.id]);
    const ask = async () => (await make("/assistant/query", { q: "What needs my attention right now?", lang: "en" })).body;
    const ref = `L-${target.ref}`;
    const queue = (body, key) => body.cards.find((c) => c.queue === key);
    const before = await ask();
    const unassigned = queue(before, "unassigned");
    expect(unassigned.total).toBe(3);
    expect(unassigned.items[0].ref).toBe(ref);
    expect(unassigned.items[0].attentionSince).toBeTruthy();
    const waitingBefore = queue(before, "waiting-over-1h").total;

    await make(`/leads/${ref}/assign`, { version: unassigned.items[0].version, brokerId: h.BROKERS.broker.id });
    const afterAssign = await ask();
    expect(queue(afterAssign, "unassigned").total).toBe(2);
    expect(queue(afterAssign, "unassigned").items.map((lead) => lead.ref)).not.toContain(ref);
    expect(queue(afterAssign, "waiting-over-1h").total).toBe(waitingBefore + 1);
    expect(queue(afterAssign, "waiting-over-1h").items.find((lead) => lead.ref === ref)?.assigneeId).toBe(h.BROKERS.broker.id);

    await make(`/leads/${ref}/nudge`, {});
    const afterNudge = await ask();
    expect(queue(afterNudge, "waiting-over-1h").total).toBe(waitingBefore + 1);
    expect(queue(afterNudge, "waiting-over-1h").items.map((lead) => lead.ref)).toContain(ref);
  } finally {
    await closeHarness(h);
  }
});
