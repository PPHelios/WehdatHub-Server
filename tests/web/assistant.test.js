// tests/web/assistant.test.js — Release B C10 + N1: the assistant answers only from the agency's data (the project's
// stored context, rebuilt when its prices change; the broker's own clients; follow-ups; units) with the data dates,
// says "not in our data" otherwise and logs the question for managers. It never searches the web.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness, textOf } = require("../harness/app");
const { signIn } = require("../harness/web");
const FakeAI = require("../harness/fake-ai");
const Catalogue = require("../../services/catalogue");
const Leads = require("../../services/leads");
const Assistant = require("../../services/assistant");
const ProjectContext = require("../../services/projectContext");
const A = require("../../domain/assistant");

jest.setTimeout(60000);

let h;
beforeEach(async () => {
  h = await createHarness();
  FakeAI.reset();
});
afterAll(closeHarness);

const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];

async function seed() {
  const admin = await row("admin");
  const project = (await Catalogue.saveProject(h.pool, admin, { name: "Badya", city: "6th of October", delivery_year: "2028" })).project;
  await h.query("UPDATE projects SET prices_updated_at = '2026-10-01T10:00:00Z' WHERE id = $1", [project.id]);
  await h.insertListing({ code: "BD-1", project_id: project.id, property_type: "apartment", price_value: 9000000, area_value: 160, bedrooms: 3 });
  await Leads.captureLead(h.pool, await row("broker"), { phones: ["01011112222"], name: "Mona Saeed" });
  await Leads.captureLead(h.pool, await row("colleague"), { phones: ["01033334444"], name: "Karim Adel" });
  return { admin, project };
}

// The model: answers from the DATA when the fact is there; otherwise "not found".
function fakeModel() {
  FakeAI.respond((call) => {
    if (call.operation === "assistant") {
      const prompt = String(call.contents);
      if (/QUESTION: .*(delivery|استلام)/i.test(prompt) && /Delivery: 2028/.test(prompt)) return { answer: "Badya delivery is 2028 (price sheet of 2026-10-01).", found: true };
      if (/QUESTION: .*clients/i.test(prompt)) return { answer: prompt.includes("Karim") ? "Mona and Karim" : "Mona", found: true };
      return { answer: "That's not in our data.", found: false };
    }
    throw new Error(`unexpected ${call.operation}`);
  });
}

test("rules: the ask command, project and client matching, answers that can't be read", () => {
  expect(A.matchAsk("اسأل امتى استلام بادية؟")).toBe("امتى استلام بادية؟");
  expect(A.matchAsk("ask: when is delivery?")).toBe("when is delivery?");
  expect(A.matchAsk("شقة في زايد")).toBeNull();
  expect(A.matchProjects("when is Badya delivery", [{ name: "Badya" }, { name: "Mivida" }]).map((p) => p.name)).toEqual(["Badya"]);
  expect(A.parseAnswer("not json", "en")).toEqual({ answer: A.NOT_FOUND.en, found: false });
});

test("stored context: built once, reused, rebuilt when prices change", async () => {
  const { admin, project } = await seed();
  const first = await ProjectContext.contextFor(h.pool, admin.agency_id, project.id);
  expect(first.fresh).toBe(true);
  expect(first.summary).toContain("Delivery: 2028");
  expect(first.summary).toContain("price sheet of 2026-10-01");
  expect(first.facts.prices.ranges[0]).toMatchObject({ type: "apartment", min: 9000000, units: 1 });
  expect((await ProjectContext.contextFor(h.pool, admin.agency_id, project.id)).fresh).toBe(false);
  await h.query("UPDATE listings SET price_value = 9500000, updated_at = now() + interval '1 second' WHERE code = 'BD-1'");
  const again = await ProjectContext.contextFor(h.pool, admin.agency_id, project.id);
  expect(again.fresh).toBe(true);
  expect(again.facts.prices.ranges[0].min).toBe(9500000);
  // Another agency never sees it.
  expect(await ProjectContext.contextFor(h.pool, h.BROKERS.rival.agency_id, project.id)).toBeNull();
});

test("grounded answers with dates; not in our data; never a web call", async () => {
  const { admin } = await seed();
  fakeModel();
  const broker = await row("broker");
  const found = await Assistant.ask(h.pool, broker, "When is Badya delivery?");
  expect(found).toMatchObject({ found: true, lang: "en" });
  expect(found.dates).toEqual([{ project: "Badya", prices: "2026-10-01", brochure: null, plans: null }]);
  expect(Assistant.datesLine(found.dates, "en")).toBe("📅 Data: Badya: prices 2026-10-01");

  // Not in our data: said plainly, and no web search is ever made.
  const missing = await Assistant.ask(h.pool, broker, "What is the club membership fee at Badya?");
  expect(missing).toMatchObject({ found: false });
  expect(FakeAI.calls.filter((c) => c.operation === "assistant_web")).toHaveLength(0);

  // Managers see the questions our data could not answer.
  const missed = await Assistant.unanswered(h.pool, admin);
  expect(missed.map((m) => m.question)).toContain("What is the club membership fee at Badya?");
  expect(await Assistant.unanswered(h.pool, broker)).toBeNull();
});

test("own data: a broker sees only their clients, a manager sees the agency's", async () => {
  await seed();
  fakeModel();
  expect((await Assistant.ask(h.pool, await row("broker"), "Which of my clients are new?")).answer).toBe("Mona");
  expect((await Assistant.ask(h.pool, await row("admin"), "Which clients are new?")).answer).toBe("Mona and Karim");
});

test("website: ask, Send on WhatsApp, unanswered list", async () => {
  const { admin } = await seed();
  fakeModel();
  process.env.OWNER_BROKER_IDS = h.BROKERS.admin.id;
  require("../../config").resetConfig();
  try {
    const { agent, csrf } = await signIn(h, "admin");
    const page = await agent.post("/app/ask").type("form").send({ _csrf: csrf, q: "When is Badya delivery?", mode: "primary" });
    expect(page.status).toBe(200);
    expect(page.text).toContain("data-send-whatsapp");
    expect(page.text).toContain('data-copy="self"');
    expect(page.text).toContain("prices 2026-10-01");
    // The Ask button shows a spinner while the answer is on its way, and Telegram's lower Main button is not used here.
    expect(page.text).toContain("data-search-form");
    expect(page.text).toContain('data-ai="ask" data-no-tg-main');
    expect(page.text).toContain('class="spin"');
    const miss = await agent.post("/app/ask").type("form").send({ _csrf: csrf, q: "Badya club fee?", mode: "primary" });
    expect(miss.text).not.toContain("data-send-whatsapp");
    expect(miss.text).toContain("data-unanswered");
    expect(miss.text).toContain("Badya club fee?");

  } finally {
    delete process.env.OWNER_BROKER_IDS;
    require("../../config").resetConfig();
  }
});

test("a manager adds the missing information to a project or unit; the assistant uses it and the question leaves the list", async () => {
  const { admin, project } = await seed();
  fakeModel();
  const broker = await row("broker");
  await Assistant.ask(h.pool, broker, "What is the club membership fee at Badya?");
  const [q] = await Assistant.unanswered(h.pool, admin);
  expect(q.question).toContain("club membership");
  expect(await Assistant.addInfo(h.pool, broker, { questionId: q.id, project: project.id, text: "Club fee 300,000" })).toEqual({ error: "forbidden" });
  expect(await Assistant.addInfo(h.pool, admin, { questionId: q.id, project: project.id, text: " " })).toEqual({ error: "empty" });
  expect(await Assistant.addInfo(h.pool, admin, { questionId: q.id, project: project.id, text: "Club fee 300,000 EGP" })).toMatchObject({ ok: true, target: { kind: "project", name: "Badya" } });
  expect(await Assistant.unanswered(h.pool, admin)).toEqual([]);
  const ctx = await ProjectContext.contextFor(h.pool, admin.agency_id, project.id);
  expect(ctx.summary).toContain("Agency notes: Club fee 300,000 EGP");
  expect(await Assistant.addInfo(h.pool, admin, { unit: "BD-1", text: "Parking included" })).toMatchObject({ ok: true, target: { kind: "unit", name: "BD-1" } });
  expect((await h.query("SELECT details FROM listings WHERE code = 'BD-1'"))[0].details.notes).toBe("Parking included");
  expect(await Assistant.addInfo(h.pool, admin, { unit: "NOPE-1", text: "x" })).toEqual({ error: "not_found" });
});

test("a named client's request is matched against the written offers in project notes", async () => {
  const { admin, project } = await seed();
  await h.query("UPDATE projects SET notes = $2, district = 'Obour' WHERE id = $1", [project.id, "يونت 110 م سعرها = 2,900,000 مقدم 10% = 290,000 تقسيط 8 سنين"]);
  const lead = (await h.query("SELECT id FROM leads WHERE name = 'Mona Saeed'"))[0];
  await h.query("INSERT INTO saved_searches (agency_id, broker_id, lead_id, name, filters, alerts_enabled, created_at, updated_at) VALUES ($1, $2, $3, 'req', $4::jsonb, true, now(), now())", [admin.agency_id, h.BROKERS.broker.id, lead.id, JSON.stringify({ area_min: 110, locations: ["obour"] })]);
  FakeAI.respond(() => ({ answer: "ok", found: true }));
  await Assistant.ask(h.pool, await row("broker"), "Which projects fit Mona clients?");
  const prompt = String(FakeAI.calls.find((c) => c.operation === "assistant").contents);
  expect(prompt).toContain("Written offers that fit Mona Saeed's request");
  expect(prompt).toContain("110 m² · 2,900,000 EGP");
});

test("the model says not found but the agency's own offers fit: the offers are the answer and the question is not listed as unanswered", async () => {
  const { admin, project } = await seed();
  await h.query("UPDATE projects SET notes = $2, district = 'Obour' WHERE id = $1", [project.id, "يونت 110 م الدور التاني بسعر 2,862,554 ومقدم 143,127"]);
  FakeAI.respond(() => ({ answer: "That's not in our data.", found: false }));
  const out = await Assistant.ask(h.pool, await row("broker"), "شقه في العبور مقدم اقل من ٣ مليون");
  expect(out).toMatchObject({ found: true });
  expect(out.answer).toContain("2,862,554");
  expect(out.answer).not.toMatch(/not in our data/);
  expect((await Assistant.unanswered(h.pool, admin)).map((m) => m.question)).not.toContain("شقه في العبور مقدم اقل من ٣ مليون");
});

test("a manager's answer that would pass the notes limit is refused, not cut", async () => {
  const { admin, project } = await seed();
  await h.query("UPDATE projects SET notes = $2 WHERE id = $1", [project.id, "س".repeat(3990)]);
  expect(await Assistant.addInfo(h.pool, admin, { project: project.id, text: "ص".repeat(50) })).toEqual({ error: "notes_full" });
  expect((await h.query("SELECT notes FROM projects WHERE id = $1", [project.id]))[0].notes).toBe("س".repeat(3990));
});

describe("answer formatting", () => {
  test("the prompt asks for a short chat layout and leaves the dates to the footer", () => {
    const p = A.prompt("امتى استلام بادية؟", [{ title: "Project Badya", as_of: "2026-10-27", text: "Badya by Palm Hills." }], { lang: "ar", today: "2026-10-31" });
    expect(p).toMatch(/plain text only/);
    expect(p).toMatch(/each on its own line starting with "• "/);
    expect(p).toMatch(/Do not write the data dates in the answer/);
    expect(p).not.toMatch(/mention the date of its data block/);
  });
});

test("website: grouped results by project with chips, sort and pages; 'more than 120' is a minimum", async () => {
  const { admin } = await seed();
  fakeModel();
  const notes = (a, p) => `شقة ${a} م² بسعر ${p} مقدم 10% قسط 8 سنين`;
  for (let i = 1; i <= 12; i++) {
    await Catalogue.saveProject(h.pool, admin, { name: `Obour P${i}`, city: "العبور", notes: i === 1 ? "شقة 110 م² بسعر 2,900,000 مقدم 10%" : notes(130 + i, 3000000 + i * 1000) });
  }
  const { agent, csrf } = await signIn(h, "admin");
  const q = "شقة في العبور مساحة أكتر من 120م";
  const page = await agent.post("/app/ask").type("form").send({ _csrf: csrf, q, mode: "primary" });
  expect(page.status).toBe(200);
  expect(page.text).toContain("data-ask-results");
  expect(page.text).toContain('data-chip="area"');
  expect(page.text).not.toContain("Obour P1<"); // 110 m² is under the asked minimum
  expect((page.text.match(/data-ask-project/g) || []).length).toBe(10);
  const p2 = await agent.get("/app/ask/results").query({ q, page: 2 });
  expect(p2.status).toBe(200);
  expect((p2.text.match(/data-ask-project/g) || []).length).toBe(1);
  // Removing the area chip brings the 110 m² offer back.
  const noArea = await agent.get("/app/ask/results").query({ q, drop: "area", sort: "cheap" });
  expect(noArea.text).not.toContain('data-chip="area"');
  expect(noArea.text).toContain("Obour P1");
});

test("GET /app/ask prefills the single unified form with mode=auto by default", async () => {
  const { agent } = await signIn(h, "admin");
  const res = await agent.get("/app/ask").query({ q: "calls today", mode: "auto" });
  expect(res.status).toBe(200);
  expect(res.text).toContain("calls today</textarea>");
  expect(res.text).toContain('<option value="auto" selected>');
  expect(res.text).not.toContain("assistant-mode-form");
});

test("website Reports uses the structured CRM assistant without calling AI", async () => {
  const { lead } = await Leads.captureLead(h.pool, await row("broker"), { phones: ["01088881111"], name: "Waiting fixture" });
  await h.query("UPDATE leads SET created_at = now() - interval '2 hours' WHERE id = $1", [lead.id]);
  const { agent, csrf } = await signIn(h, "admin");
  const page = await agent.post("/app/ask").type("form").send({ _csrf: csrf, q: "waiting over 1h", mode: "reports" });
  expect(page.status).toBe(200);
  expect(page.text).toContain("data-assistant-report");
  expect(page.text).toContain("Leads waiting &gt; 1h");
  expect(page.text).toContain(`href="/app/leads/L-${String(lead.ref).padStart(4, "0")}">Waiting fixture</a>`);
  expect(FakeAI.calls).toHaveLength(0);
});

test("website Reports carries a deals report into a follow-up", async () => {
  const { agent, csrf } = await signIn(h, "admin");
  const first = await agent.post("/app/ask").type("form").send({ _csrf: csrf, q: "resale deals this month", mode: "reports" });
  expect(first.status).toBe(200);
  const context = first.text.match(/name="context" value="([^"]+)"/)?.[1]?.replaceAll("&quot;", '"');
  expect(JSON.parse(context)).toMatchObject({ job: "deals_report", market: "resale" });
  expect(first.text).toContain('name="q" value="Last month"');
  const followUp = await agent.post("/app/ask").type("form").send({ _csrf: csrf, q: "Last month", mode: "reports", context });
  expect(followUp.status).toBe(200);
  const next = followUp.text.match(/name="context" value="([^"]+)"/)?.[1]?.replaceAll("&quot;", '"');
  expect(JSON.parse(next)).toMatchObject({ job: "deals_report", market: "resale", window: { key: "last_month" } });
});

test("website Auto routes a CRM question using the mobile assistant", async () => {
  const { agent, csrf } = await signIn(h, "admin");
  const page = await agent.post("/app/ask").type("form").send({ _csrf: csrf, q: "waiting over 1h", mode: "auto" });
  expect(page.status).toBe(200);
  expect(page.text).toContain("Leads waiting &gt; 1h");
  expect(FakeAI.calls).toHaveLength(0);
});

test("website Resale shows matching units and a link to all results", async () => {
  await h.insertListing({ code: "WEB-RESALE", compound: "Hyde Park", property_type: "apartment", market: "resale", price_value: 7000000 });
  await h.insertListing({ code: "WEB-PRIMARY", compound: "Hyde Park", property_type: "apartment", market: "primary", price_value: 7000000 });
  const { agent, csrf } = await signIn(h, "admin");
  const page = await agent.post("/app/ask").type("form").send({ _csrf: csrf, q: "apartment in Hyde Park", mode: "resale" });
  expect(page.status).toBe(200);
  expect(page.text).toContain('href="/app/units/WEB-RESALE"');
  expect(page.text).not.toContain('href="/app/units/WEB-PRIMARY"');
  expect(page.text).toContain('href="/app/search?f=');
});

test("website Primary shows the priced project and its catalogue link", async () => {
  const project = (await h.query("INSERT INTO projects (agency_id, name, name_en, district, city, status, notes) VALUES ($1, 'ميڤيدا', 'Mivida', 'New Cairo', 'Cairo', 'selling', 'شقة 175 م سعرها = 6,200,000 مقدم 10% = 620,000 تقسيط 8 سنين') RETURNING id", [h.AGENCY_A]))[0];
  await h.query("INSERT INTO project_offers (agency_id, project_id, area, bedrooms, price, down, years) VALUES ($1, $2, 175, 3, 6200000, 620000, 8)", [h.AGENCY_A, project.id]);
  const { agent, csrf } = await signIn(h, "admin");
  const page = await agent.post("/app/ask").type("form").send({ _csrf: csrf, q: "Mivida payment plan", mode: "primary" });
  expect(page.status).toBe(200);
  expect(page.text.match(/data-assistant-report[\s\S]*?<\/section>/)?.[0]).toContain("6,200,000");
  expect(page.text).toContain("data-ask-project");
  const detail = await agent.get(`/app/catalogue/projects/${project.id}`);
  expect(detail.status).toBe(200);
  expect(detail.text).toContain("project-overview");
});

test("web assistant can switch a CRM question from Primary to Reports", async () => {
  const { agent, csrf } = await signIn(h, "admin");
  const q = "waiting over 1h";
  const clarification = await agent.post("/app/ask").type("form").send({ _csrf: csrf, q, mode: "primary" });
  expect(clarification.status).toBe(200);
  expect(clarification.text).toContain('name="mode" value="reports">Switch to Reports');
  expect(clarification.text).toContain('name="q" value="waiting over 1h"');
  const report = await agent.post("/app/ask").type("form").send({ _csrf: csrf, q, mode: "reports" });
  expect(report.status).toBe(200);
  expect(report.text).toContain("Leads waiting &gt; 1h");
});

test("Ask offers quick questions by market and never runs a command", async () => {
  const { agent, csrf } = await signIn(h, "admin");
  const page = await agent.get("/app/ask");
  expect(page.text).toContain("data-quick-search");
  const res = await agent.post("/app/ask").type("form").send({ _csrf: csrf, q: "remind me to call Sara tomorrow at 4", mode: "auto" });
  expect(res.text).toContain('data-assistant-error="command"');
});
