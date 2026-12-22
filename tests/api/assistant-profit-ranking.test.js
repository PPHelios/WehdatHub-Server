// tests/api/assistant-profit-ranking.test.js — "profit" = developer commissions (collected + still due) plus resale sale and
// rent commissions for the window asked; "who closed the most deals" = a broker ranking by closed deals, top first.
// Each question is run in English and Egyptian Arabic through the router and through the answer service.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const Router = require("../../domain/assistantRouter");
const AI = require("../../lib/ai");
const AssistantQuery = require("../../services/assistantQuery");
const Catalogue = require("../../services/catalogue");
const Commissions = require("../../services/commissions");
const Deals = require("../../services/deals");
const Leads = require("../../services/leads");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
  AI.reset();
});
afterAll(() => closeHarness());

const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];

describe("router: profit and ranking questions, EN and AR", () => {
  test.each([
    ["how much profit this month?", { route: "crm_commissions", job: "profit" }],
    ["كسبنا كام الشهر ده؟", { route: "crm_commissions", job: "profit" }],
    ["how much did we make this month?", { route: "crm_commissions", job: "profit" }],
    ["ربحنا كام الشهر اللي فات؟", { route: "crm_commissions", job: "profit" }],
    ["عملنا كام الشهر ده؟", { route: "crm_commissions", job: "profit" }],
    ["how much commission this month?", { route: "crm_commissions" }],
    ["how many closed deals?", { route: "crm_deals", job: "deals_report" }],
    ["قفلنا كام صفقة؟", { route: "crm_deals", job: "deals_report" }],
    ["who closed the most deals?", { route: "crm_team" }],
    ["مين قفل أكتر صفقات؟", { route: "crm_team" }],
    ["top broker by deals", { route: "crm_team" }],
    ["who has viewing today?", { route: "crm_viewings" }],
    ["مين عنده معاينة النهارده؟", { route: "crm_viewings" }],
    ["شقة بكام في التجمع", { route: "unit_search" }]
  ])("%s", (text, expected) => {
    const r = Router.classifyAssistantQuery({ text, mode: "auto" });
    expect(r).toMatchObject(expected);
    expect(r.job === "profit").toBe(expected.job === "profit");
  });

  test("profit questions carry the window asked (this month / last month)", () => {
    expect(Router.classifyAssistantQuery({ text: "how much profit this month?", mode: "auto" }).windowInfo?.key).toBe("this_month");
    expect(Router.classifyAssistantQuery({ text: "our revenue last month", mode: "auto" }).windowInfo?.key).toBe("last_month");
  });
});

// Seeds: one developer commission (primary unit with terms), one resale sale, one rent deal, and three resale closes
// (colleague 2, broker 1) for the ranking.
async function seed() {
  const admin = await row("admin");
  const broker = await row("broker");
  const colleague = await row("colleague");
  const dev = (await Catalogue.saveDeveloper(h.pool, admin, { name: "Palm Hills" })).developer;
  const project = (await Catalogue.saveProject(h.pool, admin, { name: "Badya", developer_id: dev.id })).project;
  const terms = await Commissions.saveTerms(h.pool, admin, project.id, { mode: "pct", pct: "3", tier_min: ["2", ""], tier_pct: ["4", ""], claim_trigger: "contract", payment_days: "30", registration_days: "60" });
  expect(terms.ok).toBe(true);
  await h.insertListing({ code: "BD-1", market: "primary", broker_id: null, details: { catalogue: true }, project_id: project.id, price_value: 10000000 });
  await h.insertListing({ code: "RS-1", market: "resale", listing_type: "sale", price_value: 5000000 });
  await h.insertListing({ code: "RS-2", market: "resale", listing_type: "sale", price_value: 6000000 });
  await h.insertListing({ code: "RS-3", market: "resale", listing_type: "sale", price_value: 7000000 });
  await h.insertListing({ code: "RT-1", market: "resale", listing_type: "rent", price_value: 40000 });

  let n = 0;
  const deal = async (code, closer, extra = {}) => {
    n += 1;
    const lead = (await Leads.captureLead(h.pool, broker, { phones: `0109999${String(1000 + n)}`, name: `Client ${n}` })).lead;
    const r = await Deals.createDeal(h.pool, admin, { leadKey: lead.ref, unitCode: code, mode: "pct", pct: 2, closingBrokerId: closer.id, status: "paid", ...extra });
    expect(r.ok).toBe(true);
    return r.deal;
  };
  await deal("BD-1", broker); // primary: counted through the developer tracker only
  await deal("RS-1", colleague);
  await deal("RS-2", colleague);
  await deal("RS-3", broker);
  await deal("RT-1", broker, { dealType: "rent" });
  return { admin, broker };
}

// Oracle straight from the tables (cancelled left out), so the answer is checked against the data, not the service.
async function oracle() {
  const [{ primary }] = await h.query("SELECT COALESCE(SUM(c.paid_amount + GREATEST(c.expected_amount - c.paid_amount, 0)), 0)::bigint AS primary FROM commissions c WHERE c.status <> 'cancelled'");
  const sum = async (type) => Number((await h.query("SELECT COALESCE(SUM(commission_total), 0)::bigint AS v FROM deals WHERE deal_type = $1 AND market IS DISTINCT FROM 'primary' AND status <> 'cancelled'", [type]))[0].v);
  const sales = await sum("sale");
  const rentals = await sum("rent");
  return { primary: Number(primary), sales, rentals, total: Number(primary) + sales + rentals };
}

const itemsOf = (r) => Object.fromEntries(r.cards[0].items.map((i) => [i.label, i.value]));

describe("profit answer (service): Primary, Resale sales, Rentals, Total", () => {
  test.each([
    ["how much profit this month?", "en", ["Primary", "Resale sales", "Rentals", "Total"]],
    ["كسبنا كام الشهر ده؟", "ar", ["برايمري", "ريسيل بيع", "إيجار", "الإجمالي"]]
  ])("%s", async (text, lang, [pri, sale, rent, total]) => {
    const { admin } = await seed();
    const exp = await oracle();
    expect(exp.primary).toBeGreaterThan(0);
    expect(exp.sales).toBeGreaterThan(0);
    expect(exp.rentals).toBeGreaterThan(0);
    const r = await AssistantQuery.query(h.pool, { AI, actor: admin, text, mode: "auto", lang });
    expect(r.intent).toBe("crm_commissions");
    expect(r.cards[0].items.map((i) => i.label)).toEqual([pri, sale, rent, total]);
    expect(itemsOf(r)).toEqual({ [pri]: exp.primary, [sale]: exp.sales, [rent]: exp.rentals, [total]: exp.total });
  });

  test("a line with no data is hidden: no rent deal, no rent line", async () => {
    const { admin } = await seed();
    // Money history cannot be deleted, so the rent deal is taken out by cancelling it.
    await h.query("UPDATE deals SET status = 'cancelled', collected_at = NULL WHERE deal_type = 'rent'");
    const r = await AssistantQuery.query(h.pool, { AI, actor: admin, text: "how much profit this month?", mode: "auto", lang: "en" });
    expect(r.cards[0].items.map((i) => i.label)).toEqual(["Primary", "Resale sales", "Total"]);
  });
});

describe("who closed the most deals (service): broker ranking, top first", () => {
  test.each([
    ["who closed the most deals?", "en"],
    ["مين قفل أكتر صفقات؟", "ar"]
  ])("%s", async (text, lang) => {
    const { admin } = await seed();
    const r = await AssistantQuery.query(h.pool, { AI, actor: admin, text, mode: "auto", lang });
    expect(r.intent).toBe("crm_team");
    const board = r.cards.find((c) => c.kind === "bar_breakdown");
    // Broker One closed 3 (the primary unit, a resale sale, a rent); Broker Two 2; zero-deal rows follow.
    expect(board.rows.filter((x) => x.count > 0).map((x) => [x.label, x.count])).toEqual([["Broker One", 3], ["Broker Two", 2]]);
    expect(board.rows[0].label).toBe("Broker One");
  });

  test("a broker asking the same question gets no ranking of other brokers", async () => {
    await seed();
    const broker = await row("broker");
    const r = await AssistantQuery.query(h.pool, { AI, actor: broker, text: "who closed the most deals?", mode: "auto", lang: "en" });
    expect(JSON.stringify(r)).not.toContain("Broker Two");
    expect(r.cards.find((c) => c.kind === "bar_breakdown")).toBeUndefined();
  });
});

// Oracle for one broker's own share: the splits on their deals (cancelled left out), per line.
async function brokerOracle(brokerId) {
  const rows = await h.query(
    `SELECT CASE WHEN d.market = 'primary' THEN 'primary' WHEN d.deal_type = 'rent' THEN 'rent' ELSE 'sale' END AS k,
            COALESCE(SUM(s.amount), 0)::bigint AS v
       FROM deal_splits s JOIN deals d ON d.id = s.deal_id
      WHERE s.broker_id = $1 AND d.status <> 'cancelled' GROUP BY 1`,
    [brokerId]
  );
  const by = Object.fromEntries(rows.map((r) => [r.k, Number(r.v)]));
  return { primary: by.primary || 0, sales: by.sale || 0, rentals: by.rent || 0, total: (by.primary || 0) + (by.sale || 0) + (by.rent || 0) };
}

describe("profit answer for a broker: only their own share", () => {
  test.each([
    ["how much profit this month?", "en", ["Primary", "Resale sales", "Rentals", "Total"]],
    ["كسبنا كام الشهر ده؟", "ar", ["برايمري", "ريسيل بيع", "إيجار", "الإجمالي"]]
  ])("%s", async (text, lang, [pri, sale, rent, total]) => {
    const { admin } = await seed();
    const broker = await row("broker");
    const colleague = await row("colleague");
    const mine = await brokerOracle(broker.id);
    const agency = await oracle();
    expect(mine.primary).toBeGreaterThan(0);
    expect(mine.sales).toBeGreaterThan(0);
    expect(mine.rentals).toBeGreaterThan(0);
    // The colleague's resale closes are not in this broker's numbers.
    expect(mine.sales).toBeLessThan(agency.sales);
    expect(mine.total).toBeLessThan(agency.total);

    const r = await AssistantQuery.query(h.pool, { AI, actor: broker, text, mode: "auto", lang });
    expect(r.notForRole).toBeUndefined();
    expect(r.intent).toBe("crm_commissions");
    expect(r.cards[0].items.map((i) => i.label)).toEqual([pri, sale, rent, total]);
    expect(itemsOf(r)).toEqual({ [pri]: mine.primary, [sale]: mine.sales, [rent]: mine.rentals, [total]: mine.total });
    // Nothing of the agency's or the colleague's numbers leaks into the answer.
    const body = JSON.stringify(r);
    expect(body).not.toContain(String(agency.total));
    expect(body).not.toContain(String(agency.primary));
    const colleagueSplits = await h.query("SELECT COALESCE(SUM(amount),0)::bigint AS v FROM deal_splits WHERE broker_id = $1", [colleague.id]);
    expect(body).not.toContain(String(Number(colleagueSplits[0].v)));
    expect(body).not.toContain("Broker Two");
    // Admin still gets the agency totals.
    const a = await AssistantQuery.query(h.pool, { AI, actor: admin, text, mode: "auto", lang });
    expect(itemsOf(a)[total]).toBe(agency.total);
  });
});

describe("ranking board: deal count and EGP value per broker", () => {
  test("the assistant bar shows count and value, sorted by deals then value", async () => {
    const { admin } = await seed();
    const r = await AssistantQuery.query(h.pool, { AI, actor: admin, text: "who closed the most deals?", mode: "auto", lang: "en" });
    const board = r.cards.find((c) => c.kind === "bar_breakdown");
    const valueOf = async (name) => Number((await h.query(
      `SELECT COALESCE(SUM(price), 0)::bigint AS v FROM (SELECT DISTINCT s.broker_id, d.id, d.price FROM deal_splits s JOIN deals d ON d.id = s.deal_id WHERE d.status <> 'cancelled') x
         JOIN brokers b ON b.id = x.broker_id WHERE b.name = $1`, [name]))[0].v);
    const one = board.rows[0];
    expect(one.label).toBe("Broker One");
    expect(one.count).toBe(3);
    expect(one.value).toBe(await valueOf("Broker One"));
    expect(one.value).toBeGreaterThanOrEqual(17000000); // BD-1 (10M) + RS-3 (7M) at least
    expect(one.valueLabel).toBe(`3 · ${one.value.toLocaleString("en-US")} EGP`);
    expect(board.rows[1].label).toBe("Broker Two");
    expect(board.rows[1].value).toBe(await valueOf("Broker Two"));
  });

  test("Arabic labels show the value in ج.م", async () => {
    const { admin } = await seed();
    const r = await AssistantQuery.query(h.pool, { AI, actor: admin, text: "مين قفل أكتر صفقات؟", mode: "auto", lang: "ar" });
    const board = r.cards.find((c) => c.kind === "bar_breakdown");
    expect(board.title).toBe("الصفقات لكل بروكر");
    expect(board.rows[0].valueLabel).toMatch(/^3 · [\d,]+ ج\.م$/);
  });
});

test("collected on a developer-commission unit saves as Signed; a second live deal on a unit asks, then saves when confirmed", async () => {
  const { admin, broker } = await seed();
  const [bd] = await h.query("SELECT d.status FROM deals d WHERE d.agency_id = $1 AND d.unit_code = 'BD-1'", [admin.agency_id]);
  expect(bd.status).toBe("signed");
  const lead = (await Leads.captureLead(h.pool, broker, { phones: "01099990099", name: "Again" })).lead;
  const input = { leadKey: lead.ref, unitCode: "RS-1", mode: "pct", pct: 2, closingBrokerId: broker.id, status: "signed" };
  expect(await Deals.createDeal(h.pool, admin, input)).toMatchObject({ warning: "duplicate_live_unit" });
  const web = await require("../harness/web").signIn(h, "admin");
  const body = { _csrf: web.csrf, lead: `L-${String(lead.ref).padStart(4, "0")}`, unit: "RS-1", commission: "2%", status: "signed" };
  const asked = await web.agent.post("/app/deals/new").type("form").send(body);
  expect(asked.status).toBe(409);
  expect(asked.text).toContain('name="confirm_duplicate"');
  expect((await web.agent.post("/app/deals/new").type("form").send({ ...body, confirm_duplicate: "1" })).status).toBe(303);
});
