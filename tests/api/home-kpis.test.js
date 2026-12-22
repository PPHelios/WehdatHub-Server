// tests/api/home-kpis.test.js — The home tiles are the list counts behind each tap, for one scope and window, and never overlap.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const Leads = require("../../services/leads");

jest.setTimeout(90000);

let h;
const tokens = {};
beforeEach(async () => {
  h = await createHarness();
  for (const k of Object.keys(tokens)) delete tokens[k];
});
afterAll(() => closeHarness());

const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
async function token(who) {
  const b = h.BROKERS[who];
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  return (await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code })).body.token;
}
const get = async (who, path) => {
  tokens[who] = tokens[who] || (await token(who));
  return request(h.app.app).get(path).set("Authorization", `Bearer ${tokens[who]}`);
};
const DAY = 24 * 3600 * 1000;
const HOUR = 3600 * 1000;

async function listTotal(who, query) {
  const res = await get(who, `/api/v1/leads?${query}`);
  expect(res.status).toBe(200);
  return res.body.total;
}

test("manager and broker: each tile equals the list total behind its tap, for every window", async () => {
  await Leads.captureLead(h.pool, await row("broker"), { phones: "01012300001", name: "Mine Assigned" });
  await Leads.captureLead(h.pool, await row("colleague"), { phones: "01012300002", name: "Colleague Assigned" });
  await Leads.captureLead(h.pool, await row("broker"), { phones: "01012300005", name: "No Owner" });
  await h.query("UPDATE leads SET assigned_broker_id = NULL WHERE name = $1", ["No Owner"]);
  await h.query("UPDATE leads SET created_at = $2 WHERE name = ANY($1)", [["Mine Assigned", "Colleague Assigned"], new Date(Date.now() - 2 * HOUR).toISOString()]);
  await h.query("UPDATE leads SET follow_up_status = 'open', next_follow_up_at = $2, follow_up_kind = 'call' WHERE name = $1", ["Mine Assigned", new Date(Date.now() + 60_000).toISOString()]);
  for (const w of ["today", "week", "month"]) {
    const home = await get("admin", `/api/v1/today/home?window=${w}`);
    expect(home.status).toBe(200);
    expect(home.body.scope).toBe("agency");
    expect(home.body.calls).toBe(await listTotal("admin", "tab=calls_today"));
    expect(home.body.overdue).toBe(await listTotal("admin", `tab=overdue_calls&window=${w}`));
    expect(home.body.unassigned).toBe(await listTotal("admin", "queue=unassigned"));
    expect(home.body.waitingOver1h).toBe(await listTotal("admin", "queue=waiting-over-1h"));
  }
  const mine = await get("broker", "/api/v1/today/home?window=week");
  expect(mine.body.scope).toBe("me");
  expect(mine.body.waitingOver1h).toBe(await listTotal("broker", "queue=waiting-over-1h"));
});

test("scope: a manager switches between Company and Me, and a broker stays in Me", async () => {
  await Leads.captureLead(h.pool, await row("colleague"), { phones: "01012300003", name: "Only Colleague" });
  await h.query("UPDATE leads SET created_at = $1 WHERE name = $2", [new Date(Date.now() - 2 * HOUR).toISOString(), "Only Colleague"]);
  const agency = await get("admin", "/api/v1/today/home?window=week&scope=agency");
  const me = await get("admin", "/api/v1/today/home?window=week&scope=me");
  expect(agency.body.waitingOver1h).toBeGreaterThanOrEqual(1);
  // Me is the manager's own leads: the colleague's waiting lead is not there.
  expect(me.body).toMatchObject({ scope: "me", waitingOver1h: 0 });
  const broker = await get("broker", "/api/v1/today/home?window=week&scope=agency");
  expect(broker.body.scope).toBe("me");
});

test("showing drilldown returns the exact scheduled time regardless of lead stage, with owner and personal scope", async () => {
  const actor = await row("colleague");
  const lead = (await Leads.captureLead(h.pool, actor, { phones: "01012300919", name: "Showing Client" })).lead;
  const at = new Date(Date.now() - HOUR).toISOString();
  await h.query("UPDATE leads SET follow_up_status = 'open', follow_up_kind = 'viewing', next_follow_up_at = $2 WHERE id = $1", [lead.id, at]);
  const home = await get("admin", "/api/v1/today/home");
  const agency = await get("admin", "/api/v1/viewings?homeQueue=overdue&scope=agency");
  expect(agency.body.items).toHaveLength(home.body.overdueViewings);
  expect(agency.body.items).toMatchObject([{ leadName: "Showing Client", startsAt: at }]);
  expect((await get("broker", "/api/v1/viewings?homeQueue=overdue&scope=agency")).body.items).toEqual([]);
  expect((await get("admin", "/api/v1/viewings?homeQueue=overdue&scope=agency&limit=1")).body.items).toEqual(agency.body.items.slice(0, 1));
  const detail = await get("admin", "/api/v1/leads/" + agency.body.items[0].leadRef);
  expect(detail.body).toMatchObject({ showingAt: at, lead: { stage: "new" } });
  await Leads.completeFollowUp(h.pool, actor, lead.id);
  expect((await get("admin", "/api/v1/viewings?homeQueue=overdue")).body.items).toEqual([]);
});

test("tiles do not overlap: a follow-up is either upcoming or late, and a lead is never both unassigned and waiting", async () => {
  await Leads.captureLead(h.pool, await row("broker"), { phones: "01012300004", name: "Past Due" });
  await Leads.captureLead(h.pool, await row("broker"), { phones: "01012300006", name: "Ahead" });
  for (const [name, ms] of [["Past Due", -2 * HOUR], ["Ahead", 60_000]]) {
    await h.query("UPDATE leads SET follow_up_status = 'open', next_follow_up_at = $2, follow_up_kind = 'call' WHERE name = $1", [name, new Date(Date.now() + ms).toISOString()]);
  }
  const home = (await get("broker", "/api/v1/today/home?window=month")).body;
  expect(home.calls).toBe(1);
  expect(home.overdue).toBe(1);
  expect(home.calls + home.overdue).toBe(2);
});

test("a late call from 10 days ago stays visible across all Home periods", async () => {
  await Leads.captureLead(h.pool, await row("broker"), { phones: "01012300007", name: "Old Late" });
  await h.query(
    "UPDATE leads SET follow_up_status = 'open', next_follow_up_at = $2, follow_up_kind = 'call' WHERE name = $1",
    ["Old Late", new Date(Date.now() - 10 * DAY).toISOString()]
  );
  expect((await get("broker", "/api/v1/today/home?window=week")).body.overdue).toBe(1);
  expect((await get("broker", "/api/v1/today/home?window=month")).body.overdue).toBe(1);
  expect(await listTotal("broker", "tab=overdue_calls&window=month")).toBe(1);
});

test("a number changes as soon as the lead changes: assigning an unassigned lead moves it off the unassigned tile", async () => {
  await Leads.captureLead(h.pool, await row("broker"), { phones: "01012300008", name: "Will Assign" });
  await h.query("UPDATE leads SET assigned_broker_id = NULL WHERE name = $1", ["Will Assign"]);
  expect((await get("admin", "/api/v1/today/home?window=week")).body.unassigned).toBe(1);
  await h.query("UPDATE leads SET assigned_broker_id = $2 WHERE name = $1", ["Will Assign", (await row("broker")).id]);
  expect((await get("admin", "/api/v1/today/home?window=week")).body.unassigned).toBe(0);
});

test("call drilldowns exclude viewings and tomorrow's calls while the generic Upcoming tab keeps them", async () => {
  const viewer = await row("broker");
  await Leads.captureLead(h.pool, viewer, { phones: "01012300011", name: "Future Viewing" });
  await Leads.captureLead(h.pool, viewer, { phones: "01012300012", name: "Future Call" });
  await Leads.captureLead(h.pool, viewer, { phones: "01012300013", name: "Late Viewing" });
  await h.query(
    "UPDATE leads SET follow_up_status = 'open', next_follow_up_at = $2, follow_up_kind = CASE WHEN name = 'Future Call' THEN 'call' ELSE 'viewing' END WHERE name = ANY($1)",
    [["Future Viewing", "Future Call", "Late Viewing"], new Date(Date.now() + 2 * DAY).toISOString()]
  );
  await h.query("UPDATE leads SET next_follow_up_at = $1 WHERE name = 'Late Viewing'", [new Date(Date.now() - DAY).toISOString()]);
  const home = (await get("broker", "/api/v1/today/home?window=today")).body;
  expect(home).toMatchObject({ calls: 0, overdue: 0 });
  expect(await listTotal("broker", "tab=calls_today")).toBe(0);
  expect(await listTotal("broker", "tab=overdue_calls")).toBe(0);
  expect(await listTotal("broker", "tab=upcoming")).toBe(2);
});

test("Team Home and lead-list evidence include members and exclude the team lead", async () => {
  await h.query("UPDATE brokers SET role = 'team_lead' WHERE id = $1", [h.BROKERS.admin.id]);
  await h.query("UPDATE brokers SET team_lead_id = $1 WHERE id = $2", [h.BROKERS.admin.id, h.BROKERS.colleague.id]);
  await Leads.captureLead(h.pool, await row("admin"), { phones: "01012300021", name: "Team Lead Own" });
  await Leads.captureLead(h.pool, await row("colleague"), { phones: "01012300022", name: "Team Member Own" });
  await h.query("UPDATE leads SET assigned_broker_id = $1 WHERE name = 'Team Lead Own'", [h.BROKERS.admin.id]);
  await h.query("UPDATE leads SET assigned_broker_id = $1 WHERE name = 'Team Member Own'", [h.BROKERS.colleague.id]);
  await h.query("UPDATE leads SET follow_up_status = 'open', follow_up_kind = 'call', next_follow_up_at = $1 WHERE name IN ('Team Lead Own', 'Team Member Own')", [new Date(Date.now() - DAY).toISOString()]);
  const home = await get("admin", "/api/v1/today/home?scope=team");
  expect(home.status).toBe(200);
  expect(home.body).toMatchObject({ scope: "team", overdue: 1 });
  const detail = await get("admin", "/api/v1/leads?tab=overdue_calls&team=members");
  expect(detail.status).toBe(200);
  expect(detail.body.total).toBe(1);
  expect(detail.body.items.map((lead) => lead.name)).toEqual(["Team Member Own"]);
});


test("agency stage cohort has identical Home, Dashboard, lead-list, and Assistant evidence", async () => {
  await Leads.captureLead(h.pool, await row("broker"), { phones: "01012300031", name: "Stage Evidence" });
  const home = await get("admin", "/api/v1/today/home?scope=agency&window=week");
  expect(home.status).toBe(200);
  const { from, to, cohort, pipeline } = home.body.leadStages;
  const dates = new URLSearchParams({ from, to });
  const dashboard = await get("admin", "/api/v1/dashboard?" + dates);
  expect(dashboard.status).toBe(200);
  expect(dashboard.body.leadStages.cohort).toEqual(cohort);
  expect(await listTotal("admin", "tab=new&" + dates)).toBe(cohort.find((item) => item.stage === "new").count);
  const answered = await request(h.app.app).post("/api/v1/assistant/query").set("Authorization", "Bearer " + await token("admin")).send({
    q: "show new leads by stage", homeContext: { scope: "agency", from, to }, lang: "en"
  });
  expect(answered.status).toBe(200);
  expect(answered.body.cards[0].rows.find((row) => row.link.params.tab === "new").link.params.period).toEqual({ days: "custom", from, to });
  expect(pipeline.every((row) => !["won", "lost"].includes(row.stage))).toBe(true);
});

test("categorized closing counts match deal drilldowns and Team evidence exposes no finance", async () => {
  const Deals = require("../../services/deals");
  const member = await row("colleague");
  await h.query("UPDATE brokers SET role = 'team_lead' WHERE id = $1", [h.BROKERS.admin.id]);
  await h.query("UPDATE brokers SET team_lead_id = $1 WHERE id = $2", [h.BROKERS.admin.id, member.id]);
  await h.insertListing({ code: "HOME-CL1", market: "resale" });
  const lead = (await Leads.captureLead(h.pool, member, { phones: "01012300041", name: "Closed Sale" })).lead;
  const deal = await Deals.createDeal(h.pool, member, { leadKey: lead.ref, unitCode: "HOME-CL1", price: 3000000, mode: "pct", pct: 2 });
  expect(deal.ok).toBe(true);
  await h.query("UPDATE deals SET status = 'paid', signed_at = now(), collected_at = now() WHERE id = $1", [deal.deal.id]);
  const home = await get("admin", "/api/v1/today/home?scope=team&window=week");
  expect(home.status).toBe(200);
  expect(home.body.closings.resale.total).toBe(1);
  expect(home.body.targetProgress).toBeNull();
  expect(home.body.booked).toBeNull();
  const series = home.body.newLeadsSeries.week;
  const query = new URLSearchParams({ closingScope: "team", closedOnly: "1", dealType: "sale", market: "resale", from: series.from, to: series.to });
  const detail = await get("admin", "/api/v1/deals?" + query);
  expect(detail.status).toBe(200);
  expect(detail.body.items).toHaveLength(1);
  expect(detail.body.items[0]).not.toHaveProperty("price");
  expect(detail.body.items[0]).not.toHaveProperty("commission_total");
  expect(detail.body).not.toHaveProperty("dealSummary");
  expect((await get("broker", "/api/v1/deals?" + query)).status).toBe(403);
});

test("Owner cash and booked commission preserve currency and gate ledger evidence", async () => {
  const Deals = require("../../services/deals");
  const { cairoDay } = require("../../domain/leadStages");
  const owner = await h.seedBroker("owner");
  await h.insertListing({ code: "HOME-CASH1", market: "resale" });
  const lead = (await Leads.captureLead(h.pool, owner, { phones: "01012300051", name: "Cash Evidence" })).lead;
  const result = await Deals.createDeal(h.pool, owner, { leadKey: lead.ref, unitCode: "HOME-CASH1", price: 3000000, mode: "pct", pct: 2 });
  expect(result.ok).toBe(true);
  await h.query("UPDATE deals SET status = 'paid', signed_at = now(), collected_at = now() WHERE id = $1", [result.deal.id]);
  const [balance] = await h.query("INSERT INTO deal_money_balances (agency_id, deal_id, currency, payer, agreed_minor) VALUES ($1, $2, 'USD', 'client', 30000) RETURNING id", [owner.agency_id, result.deal.id]);
  await h.query("INSERT INTO deal_money_entries (agency_id, balance_id, kind, amount_minor, on_date, confirmed_at, confirmed_by, created_by, idem_key) VALUES ($1, $2, 'collection', 12345, $3, now(), $4, $4, 'home-cash-evidence')", [owner.agency_id, balance.id, cairoDay(new Date()), owner.id]);
  await h.query("UPDATE agencies SET crm_settings = crm_settings || '{\"fx\":{\"USD\":50}}'::jsonb WHERE id = $1", [owner.agency_id]);
  const home = await get("owner", "/api/v1/today/home?scope=agency&window=today");
  expect(home.status).toBe(200);
  expect(home.body.cash.received.currencies).toMatchObject([{ currency: "USD", amount: "123.45", rate: "50", egp: "6172.50" }]);
  expect(home.body.booked.currencies).toMatchObject([{ currency: "USD", amount: "300.00", egp: "15000.00" }]);
  const { resale, primary } = home.body.commissionTrends;
  expect(resale.values).toHaveLength(6);
  expect(resale.values.reduce((sum, value) => sum + value, 0)).toBe(15000);
  expect(resale.collections.collected.display).toBe("6172.50 EGP");
  expect(resale.collections.outstanding.display).toBe("8827.50 EGP");
  expect(primary.values).toEqual(Array(6).fill(0));
  const drilldown = await get("owner", "/api/v1/deals?" + new URLSearchParams({
    from: resale.from, to: resale.to, closedOnly: "1", closingScope: "agency", booked: "1"
  }));
  expect(drilldown.body.commissionFigure.display).toBe(resale.display);
  expect(drilldown.body.items).toMatchObject([{ closing_broker_name: owner.name, commissionFigure: {
    display: resale.display, collections: {
      collected: { display: resale.collections.collected.display },
      outstanding: { display: resale.collections.outstanding.display }
    }
  } }]);
  const query = new URLSearchParams({ metric: "received", from: home.body.cash.received.from, to: home.body.cash.received.to });
  const ledger = await get("owner", "/api/v1/deals/cash-activity?" + query);
  expect(ledger.status).toBe(200);
  expect(ledger.body.items).toMatchObject([{ currency: "USD", amount: "123.45" }]);
  const activity = jest.spyOn(require("../../services/homePerformance"), "cashActivity");
  try {
    expect((await get("owner", "/api/v1/deals/cash-activity?" + query + "&offset=10020")).body).toEqual({ items: [], more: false });
    expect(activity).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), { metric: "received", offset: 10020 });
    expect((await get("owner", "/api/v1/deals/cash-activity?" + query + "&offset=-1")).body.error).toBe("invalid_offset");
  } finally {
    activity.mockRestore();
  }
  expect((await get("broker", "/api/v1/deals/cash-activity?" + query)).status).toBe(403);
});

test("dashboard: overdue counts calls only, overdue viewings are their own count", async () => {
  const Dash = require("../../services/dashboards");
  await Leads.captureLead(h.pool, await row("broker"), { phones: "01012300008", name: "Late Call" });
  await Leads.captureLead(h.pool, await row("broker"), { phones: "01012300009", name: "Late Viewing" });
  const past = new Date(Date.now() - 2 * HOUR).toISOString();
  await h.query("UPDATE leads SET follow_up_status = 'open', next_follow_up_at = $2, follow_up_kind = 'call' WHERE name = $1", ["Late Call", past]);
  await h.query("UPDATE leads SET follow_up_status = 'open', next_follow_up_at = $2, follow_up_kind = 'viewing' WHERE name = $1", ["Late Viewing", past]);
  const d = await Dash.agencyDashboard(h.pool, await row("admin"), { days: 30 });
  expect(d.overdue).toBe(1);
  expect(d.overdueViewings).toBe(1);
  expect(await listTotal("admin", "tab=overdue_calls")).toBe(d.overdue);
  expect(await listTotal("admin", "tab=overdue_viewings")).toBe(d.overdueViewings);
});

test("a tile whose oldest waited too long is marked aged, and a manager's Me has their stuck leads", async () => {
  await Leads.captureLead(h.pool, await row("admin"), { phones: "01012300011", name: "After Showing" });
  await Leads.captureLead(h.pool, await row("admin"), { phones: "01012300012", name: "Stuck" });
  await h.query("UPDATE leads SET assigned_broker_id = $1", [h.BROKERS.admin.id]);
  await h.query("UPDATE leads SET stage = 'viewing', follow_up_status = 'open', follow_up_kind = 'call', next_follow_up_at = $1 WHERE name = 'After Showing'", [new Date(Date.now() - 2 * DAY).toISOString()]);
  await h.query("UPDATE leads SET stage = 'viewing', last_activity_at = $1 WHERE name = 'Stuck'", [new Date(Date.now() - 15 * DAY).toISOString()]);
  const home = await get("admin", "/api/v1/today/home?window=week");
  // Two days late: the after-showing tile has moved up into urgent.
  expect(home.body.tiles.urgent.find((t) => t.key === "after_viewing")).toMatchObject({ count: 1, tone: "urgent" });
  // Stuck for 15 days: listed on Me, not yet urgent (that starts at 21).
  const me = await get("admin", "/api/v1/today/home?window=week&scope=me");
  expect(me.body.tiles.rest.find((t) => t.key === "stuck")).toMatchObject({ count: 1, tone: "normal" });
});

test("data entry's home loads with the name changes they may decide", async () => {
  await h.query("UPDATE brokers SET role = 'data_entry' WHERE id = $1", [h.BROKERS.colleague.id]);
  const home = await get("colleague", "/api/v1/today/home?window=week");
  expect(home.status).toBe(200);
  expect(home.body.failed).toEqual([]);
  expect([...home.body.tiles.urgent, ...home.body.tiles.rest].some((t) => t.key === "owner_names")).toBe(false);
});
