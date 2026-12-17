// tests/web/lead-sources.test.js — Lead sources per month: leads, deals and commission per source (spend lives in campaigns)
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const Leads = require("../../services/leads");
const Deals = require("../../services/deals");
const Sources = require("../../services/leadSources");
const Stages = require("../../domain/leadStages");

jest.setTimeout(60000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
const thisMonth = () => Stages.toCairoLocal(new Date()).slice(0, 7);

async function seed({ counted = true } = {}) {
  const admin = await row("admin");
  const broker = await row("broker");
  await h.insertListing({ code: "VIL-08", property_type: "villa" });
  const a = (await Leads.captureLead(h.pool, broker, { phones: "01012345678", name: "Sara Secret", source: "Facebook" }, { quiet: true })).lead;
  await Leads.captureLead(h.pool, broker, { phones: "01012345679", source: "Facebook" }, { quiet: true });
  await Leads.captureLead(h.pool, broker, { phones: "01012345670", source: "Sheikh Zayed Oct campaign" }, { quiet: true });
  await Leads.captureLead(h.pool, broker, { phones: "01012345671" }, { quiet: true });
  // 2% of 8.5M = 170,000 commission.
  expect((await Deals.createDeal(h.pool, admin, { leadKey: a.ref, unitCode: "VIL-08", price: 8500000, mode: "pct", pct: 2 })).ok).toBe(true);
  // Only a counted deal shows: resale is counted once fully collected (paid + collected_at).
  if (counted) await h.query("UPDATE deals SET status = 'paid', signed_at = now(), collected_at = now()");
  // Another agency's leads never count.
  await Leads.captureLead(h.pool, await row("rival"), { phones: "01212345678", source: "Facebook" }, { quiet: true });
  return { admin, broker };
}

test("per source: leads, deals and commission; free-text sources and no source listed", async () => {
  const { admin } = await seed();
  const r = await Sources.report(h.pool, admin, { month: thisMonth() });
  expect(r.rows.find((x) => x.source === "Facebook")).toMatchObject({ leads: 2, deals: 1, commission: 170000 });
  expect(r.rows.find((x) => x.source === "Sheikh Zayed Oct campaign")).toMatchObject({ leads: 1, deals: 0 });
  expect(r.rows.find((x) => x.source === Sources.NONE)).toMatchObject({ leads: 1 });
  expect(r.rows.find((x) => x.source === "Property Finder")).toMatchObject({ leads: 0 });
  expect(r.totals).toEqual({ leads: 4, deals: 1, commission: 170000 });
  expect((await Sources.report(h.pool, admin, { month: "2020-01" })).totals.leads).toBe(0);
});

test("the page: managers see the counts and no spend inputs; brokers 403; another agency never counts", async () => {
  await seed();
  const { agent } = await signIn(h, "admin");
  const page = await agent.get("/app/sources");
  expect(page.status).toBe(200);
  expect(page.text).toContain('class="report-workspace"');
  expect(page.text).toContain('data-kpis');
  expect(page.text).toContain('data-chart="source-leads"');
  expect(page.text).toContain('ui-table');
  expect(page.text).toMatch(/data-source="Facebook"/);
  expect(page.text).not.toMatch(/Sara Secret|01012345678|name="amount"/);
  const b = await signIn(h, "broker");
  expect((await b.agent.get("/app/sources")).status).toBe(403);
  expect((await agent.get("/app/dashboard")).text).toMatch(/href="\/app\/sources"/);
  const rivalAdmin = { ...(await row("rival")), role: "admin" };
  expect((await Sources.report(h.pool, rivalAdmin, { month: thisMonth() })).rows.find((x) => x.source === "Facebook")).toMatchObject({ leads: 1 });
});

test("the source report keeps its bilingual workspace and useful empty guidance", async () => {
  await h.query("UPDATE brokers SET preferred_lang = 'ar' WHERE id = $1", [h.BROKERS.admin.id]);
  const { agent } = await signIn(h, "admin");
  const ar = await agent.get("/app/sources?from=2020-01-01&to=2020-01-31");
  expect(ar.text).toContain("ضيف أول ليد");
  expect(ar.text).toContain('data-source-filter');
  await h.query("UPDATE brokers SET preferred_lang = 'en' WHERE id = $1", [h.BROKERS.admin.id]);
  const english = await signIn(h, "admin");
  const en = await english.agent.get("/app/sources?from=2020-01-01&to=2020-01-31");
  expect(en.text).toContain("Add your first lead");
  expect(en.text).toContain("Performance by source");
});

test("Sources counts only signed/collected deals", async () => {
  await seed({ counted: false });
  const { agent } = await signIn(h, "admin");
  const all = await agent.get("/app/sources").query({ month: thisMonth() });
  expect(all.text).toMatch(/data-total><th>[^<]+<\/th><th>4<\/th><th>0<\/th>/); // a pending deal counts nowhere
});

test("a tapped number opens the same rows: leads and deals of that source and period, on the app and the website", async () => {
  await seed();
  const api = require("supertest")(h.app.app);
  const { agent } = await signIn(h, "admin");
  const b = h.BROKERS.admin;
  const code = await require("../../lib/webAuth").issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  const auth = (await api.post("/api/v1/auth/code/verify").send({ phone: b.phone, code })).body.token;
  const get = (path, query) => api.get("/api/v1" + path).query(query).set("Authorization", "Bearer " + auth);
  const today = Stages.cairoDay(new Date());
  const report = (await get("/sources", { from: today.slice(0, 8) + "01", to: today })).body;
  const range = { from: report.since, to: report.until };
  for (const r of report.rows) {
    const leads = (await get("/leads", { ...range, source: r.source, tab: "all" })).body;
    expect([r.source, leads.items.length]).toEqual([r.source, r.leads]);
    const deals = (await get("/deals", { ...range, source: r.source, closedOnly: "1" })).body;
    expect([r.source, deals.items.length]).toEqual([r.source, r.deals]);
  }
  const page = (await agent.get("/app/sources")).text;
  const hrefs = [...page.matchAll(/href="([^"]+)" data-drill="(leads|deals)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));
  expect(hrefs.length).toBeGreaterThan(2);
  for (const href of hrefs) expect((await agent.get(href)).status).toBe(200);
  expect((await agent.get("/app/sources?from=2026-05-02&to=2026-05-01")).status).toBe(422);
  expect((await get("/sources", { from: "2026-05-02", to: "2026-05-01" })).status).toBe(422);
});
