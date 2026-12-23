// tests/api/campaigns.test.js — Campaigns: CRUD, linking leads (picked and automatic), the analytics report, permissions
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const Leads = require("../../services/leads");
const Campaigns = require("../../services/campaigns");
const Deals = require("../../services/deals");
const Stages = require("../../domain/leadStages");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
  await h.seedBroker("manager");
});
afterAll(() => closeHarness());

const api = () => request(h.app.app);
async function as(who) {
  const b = h.BROKERS[who];
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  return { Authorization: `Bearer ${(await api().post("/api/v1/auth/code/verify").send({ phone: b.phone, code })).body.token}` };
}
const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
const today = () => Stages.cairoDay(new Date());
const daysAgo = (n) => Stages.cairoDay(new Date(Date.now() - n * 86400000)); // Cairo days, like today(): a UTC date is a day behind after 22:00 UTC
const body = (o = {}) => ({ name: "Zayed launch", platform: "Facebook", startDate: daysAgo(10), endDate: daysAgo(-30), cost: "10,000", ...o });

test("managers add, list, change and delete campaigns; brokers get 403; bad input gets 422", async () => {
  const mg = await as("manager");
  const made = await api().post("/api/v1/campaigns").set(mg).send(body());
  expect(made.status).toBe(201);
  expect(made.body.campaign).toMatchObject({ name: "Zayed launch", platform: "Facebook", cost_egp: 10000, end_date: daysAgo(-30) });
  const id = made.body.campaign.id;
  expect((await api().get("/api/v1/campaigns").set(mg)).body.items).toHaveLength(1);
  const upd = await api().post(`/api/v1/campaigns/${id}`).set(mg).send(body({ name: "Zayed v2", cost: "٢٠٠٠٠", endDate: today() }));
  expect(upd.body.campaign).toMatchObject({ name: "Zayed v2", cost_egp: 20000, end_date: today() });
  for (const bad of [{ name: "" }, { platform: "Myspace" }, { startDate: "2026-02-30" }, { endDate: "2000-01-01" }, { endDate: "" },  { cost: "12abc" }]) {
    expect((await api().post("/api/v1/campaigns").set(mg).send(body(bad))).status).toBe(422);
  }
  const br = await as("broker");
  expect((await api().get("/api/v1/campaigns").set(br)).status).toBe(403);
  expect((await api().post("/api/v1/campaigns").set(br).send(body())).status).toBe(403);
  expect((await api().get("/api/v1/campaigns/report").set(br)).status).toBe(403);
  expect((await api().delete(`/api/v1/campaigns/${id}`).set(mg)).status).toBe(200);
  expect((await api().delete(`/api/v1/campaigns/${id}`).set(mg)).status).toBe(404);
});

test("another agency's campaign is invisible and cannot be linked", async () => {
  const rival = await row("rival");
  const theirs = (await Campaigns.create(h.pool, { ...rival, role: "admin" }, body())).campaign;
  const mg = await as("manager");
  expect((await api().get(`/api/v1/campaigns/${theirs.id}`).set(mg)).status).toBe(404);
  expect((await api().delete(`/api/v1/campaigns/${theirs.id}`).set(mg)).status).toBe(404);
  const broker = await row("broker");
  const r = await Leads.captureLead(h.pool, broker, { phones: "01012345678", source: "Facebook", campaignId: theirs.id }, { quiet: true });
  expect(r).toMatchObject({ outcome: "invalid", error: "campaign" });
});

test("a lead links to the campaign running on its platform; a picked campaign wins; no match leaves it empty", async () => {
  const admin = { ...(await row("admin")) };
  const broker = await row("broker");
  const old = (await Campaigns.create(h.pool, admin, body({ name: "Old", startDate: daysAgo(30), endDate: daysAgo(20) }))).campaign;
  const fb1 = (await Campaigns.create(h.pool, admin, body({ name: "FB 1", startDate: daysAgo(10) }))).campaign;
  const fb2 = (await Campaigns.create(h.pool, admin, body({ name: "FB 2", startDate: daysAgo(2) }))).campaign;
  const google = (await Campaigns.create(h.pool, admin, body({ name: "G", platform: "Google" }))).campaign;
  const cid = async (phone, input) => {
    const r = await Leads.captureLead(h.pool, broker, { phones: phone, ...input }, { quiet: true });
    return (await h.query("SELECT campaign_id FROM leads WHERE id = $1", [r.lead.id]))[0].campaign_id;
  };
  expect(await cid("01011111111", { source: "Facebook" })).toBe(fb2.id); // latest start wins
  expect(await cid("01011111112", { source: "Facebook", campaignId: fb1.id })).toBe(fb1.id); // picked
  expect(await cid("01011111113", { source: "Google" })).toBe(google.id);
  // a picked campaign names the real source when the form only filled "App"
  expect(await cid("01011111117", { source: "App", campaignId: google.id })).toBe(google.id);
  expect((await h.query("SELECT source FROM leads WHERE phone_e164 LIKE '%1011111117'"))[0].source).toBe("Google");
  expect(await cid("01011111114", { source: "Referral" })).toBeNull();
  expect(await cid("01011111115", {})).toBeNull();
  // a campaign of another platform than the chosen source is refused
  const clash = await Leads.captureLead(h.pool, broker, { phones: "01011111118", source: "Google", campaignId: fb1.id }, { quiet: true });
  expect(clash).toMatchObject({ outcome: "invalid", error: "campaign" });
  expect(old.id).toBeDefined();
  // a lead arriving after the campaign ended is not linked
  await h.query("UPDATE campaigns SET end_date = $1 WHERE id = $2", [daysAgo(1), fb2.id]);
  await h.query("UPDATE campaigns SET end_date = $1 WHERE id = $2", [daysAgo(1), fb1.id]);
  expect(await cid("01011111116", { source: "Facebook" })).toBeNull();
});

test("deleting a campaign keeps its leads, which then have no campaign", async () => {
  const admin = await row("admin");
  const broker = await row("broker");
  const c = (await Campaigns.create(h.pool, admin, body())).campaign;
  await Leads.captureLead(h.pool, broker, { phones: "01011111111", source: "Facebook" }, { quiet: true });
  await Campaigns.remove(h.pool, admin, c.id);
  const left = await h.query("SELECT campaign_id FROM leads");
  expect(left).toEqual([{ campaign_id: null }]);
});

test("report: spend, leads, deals, cost per lead/deal, platforms, no-campaign share, filters, previous period", async () => {
  const admin = await row("admin");
  const broker = await row("broker");
  const fb = (await Campaigns.create(h.pool, admin, body({ name: "FB", startDate: daysAgo(9), endDate: today(), cost: "10000" }))).campaign;
  const g = (await Campaigns.create(h.pool, admin, body({ name: "G", platform: "Google", startDate: daysAgo(9), endDate: today(), cost: "5000" }))).campaign;
  await h.insertListing({ code: "VIL-08", property_type: "villa" });
  const mk = async (phone, source) => (await Leads.captureLead(h.pool, broker, { phones: phone, source }, { quiet: true })).lead;
  const a = await mk("01011111111", "Facebook");
  await mk("01011111112", "Facebook");
  await mk("01011111113", "Google");
  await mk("01011111114", "Referral"); // no campaign
  expect((await Deals.createDeal(h.pool, admin, { leadKey: a.ref, unitCode: "VIL-08", price: 8500000, mode: "pct", pct: 2 })).ok).toBe(true);
  await h.query("UPDATE deals SET status = 'paid', signed_at = now(), collected_at = now()");

  // Two showings on the campaign, one with no campaign; a no-show and an undone one do not count.
  const ref = await mk("01011111115", "Referral");
  const shown = (lead, extra = {}, undone = null) => h.query("INSERT INTO lead_events (agency_id, lead_id, kind, data, undone_at) VALUES ($1, $2, 'follow_up_done', $3, $4)", [admin.agency_id, lead.id, JSON.stringify({ kind: "viewing", ...extra }), undone]);
  await shown(a); await shown(a); await shown(ref); await shown(a, { came: false }); await shown(a, {}, new Date()); await shown(a, { kind: "call" });
  await h.query("UPDATE leads SET created_at = now() - interval '400 days' WHERE id = $1", [ref.id]);

  const r = await Campaigns.report(h.pool, admin, { from: daysAgo(9), to: today() });
  const rowOf = (name) => r.campaigns.find((c) => c.name === name);
  expect(rowOf("FB")).toMatchObject({ spend: 10000, leads: 2, deals: 1, commission: 170000, perLead: 5000, perDeal: 10000 });
  expect(rowOf("G")).toMatchObject({ spend: 5000, leads: 1, deals: 0, perLead: 5000, perDeal: null });
  expect(r.totals).toMatchObject({ spend: 15000, leads: 4, deals: 1 });
  expect(rowOf("FB")).toMatchObject({ showings: 2, perShowing: 5000 });
  expect(rowOf("G")).toMatchObject({ showings: 0, perShowing: null });
  expect(r.totals).toMatchObject({ showings: 3, perShowing: 5000 });
  expect(r.byPlatform[0]).toMatchObject({ showings: 2, perShowing: 5000 });
  expect(r.noCampaign.showings).toBe(1);
  expect(r.noCampaign.leads).toBe(1);
  expect(r.noCampaignShare).toBe(25);
  expect(r.byPlatform.map((p) => p.platform)).toEqual(["Facebook", "Google"]);
  expect(r.byPlatform[0]).toMatchObject({ spendShare: 67, leadShare: 67 });
  expect(r.series.reduce((t, b) => t + b.leads, 0)).toBe(4);
  expect(r.series.reduce((t, b) => t + b.spend, 0)).toBe(r.totals.spend);
  expect(r.previous.totals).toMatchObject({ spend: 0, leads: 0 });

  const onlyG = await Campaigns.report(h.pool, admin, { from: daysAgo(9), to: today(), platforms: ["Google"] });
  expect(onlyG.campaigns.map((c) => c.name)).toEqual(["G"]);
  expect(onlyG.totals).toMatchObject({ spend: 5000, leads: 1 });
  const byCampaign = await Campaigns.report(h.pool, admin, { from: daysAgo(9), to: today(), campaignIds: [fb.id] });
  expect(byCampaign.totals).toMatchObject({ spend: 10000, leads: 2, deals: 1 });
  expect(byCampaign.noCampaign.leads).toBe(0);
  // half the days: only that part of the cost counts
  const half = await Campaigns.report(h.pool, admin, { from: daysAgo(4), to: today(), campaignIds: [g.id] });
  expect(half.totals.spend).toBe(2500);
  // a number and no names: the report never carries a phone or a name
  expect(JSON.stringify(r)).not.toMatch(/0101111|Sara/);

  const det = await api().get(`/api/v1/campaigns/${fb.id}`).set(await as("manager"));
  expect(det.status).toBe(200);
  expect(det.body.leads).toHaveLength(2);
  expect(det.body.campaign).toMatchObject({ leads: 2, deals: 1 });
});

test("report API: filters come from the query; a bad range is clamped; the other agency's numbers never appear", async () => {
  const mg = await as("manager");
  const rival = { ...(await row("rival")), role: "admin" };
  await Campaigns.create(h.pool, rival, body({ name: "Rival", cost: "99999" }));
  const r = await api().get("/api/v1/campaigns/report").query({ from: "nonsense", to: "2999-01-01", platform: "Facebook,Nope" }).set(mg);
  expect(r.status).toBe(200);
  expect(r.body.filters.platforms).toEqual(["Facebook"]);
  expect(r.body.campaigns).toEqual([]);
  expect(r.body.totals.spend).toBe(0);
  expect(r.body.range.to >= r.body.range.from).toBe(true);
});

test("the 300-campaign cap holds when requests arrive together; a campaign over 2 years keeps its whole spend", async () => {
  const actor = await row("admin");
  await h.pool.query("INSERT INTO campaigns (agency_id, name, platform, start_date, end_date, cost_egp) SELECT $1, 'x' || g, 'Other', '2020-01-01', '2020-01-02', 1 FROM generate_series(1, 299) g", [actor.agency_id]);
  const results = await Promise.all([1, 2, 3].map(() => Campaigns.create(h.pool, actor, body())));
  expect(results.filter((r) => r.ok)).toHaveLength(1);
  expect(results.filter((r) => r.error === "too_many")).toHaveLength(2);
  const long = (await h.pool.query("INSERT INTO campaigns (agency_id, name, platform, start_date, end_date, cost_egp) VALUES ($1, 'long', 'Other', $2, $3, 8000) RETURNING id", [actor.agency_id, daysAgo(900), daysAgo(0)])).rows[0];
  const d = await Campaigns.detail(h.pool, actor, long.id);
  expect(d.campaign.spend).toBe(8000);
});
