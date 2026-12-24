// tests/web/dashboard.test.js — 7.2 agency dashboard + leaderboard (managers only, own agency only, no client names or
// phones, ranked by deals then commission) and 5.4 owner dashboard (OWNER_BROKER_IDS only; 404 for everyone else,
// managers included; weekly activity, AI cost per agency, open errors).
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const { resetConfig } = require("../../config");
const Leads = require("../../services/leads");
const Deals = require("../../services/deals");
const Dash = require("../../services/dashboards");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(async () => {
  delete process.env.OWNER_BROKER_IDS;
  resetConfig();
  await closeHarness();
});

const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];

async function seedActivity() {
  const admin = await row("admin");
  const broker = await row("broker");
  await h.insertListing({ code: "VIL-08", property_type: "villa", broker_id: h.BROKERS.colleague.id });
  const a = (await Leads.captureLead(h.pool, broker, { phones: "01012345678", name: "Sara Secret" })).lead;
  await Leads.captureLead(h.pool, await row("colleague"), { phones: "01112345678", name: "Omar Secret" });
  await Leads.markContacted(h.pool, broker, a.id);
  const r = await Deals.createDeal(h.pool, admin, { leadKey: a.ref, unitCode: "VIL-08", price: 8500000, mode: "pct", pct: 2, closingBrokerId: h.BROKERS.broker.id });
  await h.query("UPDATE deals SET status = 'paid', signed_at = now(), collected_at = now()"); // counted: fully collected (resale)
  expect(r.ok).toBe(true);
  // Another agency's numbers never show.
  await h.insertListing({ code: "B-1", agency_id: h.AGENCY_B, broker_id: h.BROKERS.rival.id });
  await Leads.captureLead(h.pool, await row("rival"), { phones: "01212345678", name: "Rival Client" });
}

describe("agency dashboard (7.2)", () => {
  test("dashboard links keep the exact lead window and separate late calls, showings and first contact", async () => {
    const b = await row("broker");
    for (const [name, phones] of [["Late call", "01034121001"], ["Late showing", "01034121002"], ["Recent", "01034121003"]]) {
      await Leads.captureLead(h.pool, b, { name, phones });
    }
    await Leads.captureLead(h.pool, await row("colleague"), { name: "Other agent", phones: "01034121004" });
    await h.query("UPDATE leads SET created_at = now() - interval '2 hours', follow_up_kind = CASE WHEN name = 'Late call' THEN 'call' ELSE 'viewing' END, follow_up_status = 'open', next_follow_up_at = now() - interval '1 hour' WHERE name <> 'Recent'");
    await h.query("UPDATE leads SET created_at = now() - interval '10 days' WHERE name = 'Late call'");
    const { agent } = await signIn(h, "admin");
    const dash = await agent.get("/app/dashboard?lang=en&days=7&broker=" + b.id).expect(200);
    for (const [key, names] of [["leads", ["Recent", "Late showing"]], ["waiting", ["Late call", "Late showing"]], ["overdue", ["Late call"]], ["overdue-viewings", ["Late showing"]]]) {
      const link = key === "leads" ? dash.text.match(/class="ui-metric-link" href="([^"]+)"/) : dash.text.match(new RegExp(`data-smart-insight="${{ waiting: "waiting_over_1h", overdue: "overdue_calls", "overdue-viewings": "overdue_viewings" }[key]}"[\\s\\S]*?href="([^"]+)"`));
      expect(link).toBeTruthy();
      const path = link[1].replaceAll("&amp;", "&");
      expect(path).toContain("broker=" + b.id);
      const page = await agent.get(path).expect(200);
      expect(page.text.match(/data-lead="/g)).toHaveLength(names.length);
      for (const name of names) expect(page.text).toContain(name);
      if (key === "leads") expect(page.text).toContain("data-created-range");
    }
    // An alert shown under "Needs your attention" is not repeated in the workload list.
    for (const key of ["waiting", "overdue", "overdue-viewings"]) expect(dash.text).not.toContain(`<li data-kpi="${key}">`);
    await agent.get("/app/leads?from=2026-12-10&to=2026-12-01").expect(422);
  });
  test("pipeline guides first use and distinguishes an empty broker filter", async () => {
    const { agent } = await signIn(h, "admin");
    const empty = await agent.get("/app/dashboard?lang=en").expect(200);
    expect(empty.text).toMatch(/data-empty[\s\S]*?href="\/app\/leads\/new">Add a lead/);
    const scoped = await agent.get("/app/dashboard?days=7&lang=en&broker=" + h.BROKERS.broker.id).expect(200);
    expect(scoped.text).toContain('href="/app/dashboard?days=7">Show all');
  });

  test("first-contact queue excludes new, already contacted and unrelated leads", async () => {
    await seedActivity();
    const { agent } = await signIn(h, "admin");
    const path = "/app/leads?queue=delayed-first-contact&lang=en";
    const initial = await agent.get(path).expect(200);
    expect(initial.text).not.toContain("data-lead=");
    expect(initial.text).toContain("Clear filters");
    expect((await agent.get(path + "&page=1").expect(200)).text).toContain("First page");
    await h.query("UPDATE leads SET created_at = now() - interval '25 hours'");
    const page = await agent.get(path).expect(200);
    expect(page.text.match(/data-lead="/g)).toHaveLength(1);
    expect(page.text).toContain("Omar Secret");
    expect(page.text).toContain('name="queue" value="delayed-first-contact"');
  });

  test("managers see the pipeline, totals and leaderboard of their own agency, without client names or phones", async () => {
    await seedActivity();
    const d = await Dash.agencyDashboard(h.pool, await row("admin"), { days: 30 });
    expect(d.leads).toBe(2);
    expect(d.deals.n).toBe(1);
    expect(d.board[0].name).toBe("Broker One"); // the deal ranks first
    expect(d.board[0]).toMatchObject({ deals: 1, leads: 1, contacted: 1 });
    expect(d.board[0].responseMin).not.toBeNull();
    expect(d.board.map((b) => b.name)).not.toContain("Rival Broker");

    const a = await signIn(h, "admin");
    const page = await a.agent.get("/app/dashboard?days=7&lang=en");
    expect(page.status).toBe(200);
    expect(page.text).toContain("Leaderboard (last 7 days)");
    expect(page.text).toMatch(/data-kpi="deals"[\s\S]*?<strong>1<\/strong>/);
    expect(page.text).not.toMatch(/Secret|01012345678|\+2010/);
    expect(page.text).not.toContain("Rival");
  });

  test("top cards compare with the period just before: previous counts and the change on the card", async () => {
    await seedActivity();
    const admin = await row("admin");
    await h.pool.query("UPDATE leads SET created_at = now() - interval '40 days' WHERE id = (SELECT id FROM leads WHERE agency_id = $1 ORDER BY created_at LIMIT 1)", [admin.agency_id]);
    const d = await Dash.agencyDashboard(h.pool, admin, { days: 30 });
    expect(d.previous).toMatchObject({ leads: 1, deals: 0, commission: 0 });
    const a = await signIn(h, "admin");
    const page = await a.agent.get("/app/dashboard?days=30&lang=en");
    expect(page.text).toMatch(/data-kpi="leads"[\s\S]*?class="ui-delta[^"]*"[^>]*>[^<]*%<\/span>[\s\S]*?vs the previous 30 days/);
    expect(page.text).toMatch(/data-kpi="deals"[\s\S]*?data-delta-new>New activity<\/span>/);
  });

  test("yesterday comparison matches equivalent elapsed Cairo hours, weekly ranges follow Sat-Fri weeks, and solo counts no-next-step leads", async () => {
    // Tuesday 2026-12-22 10:00 Cairo (UTC+2 -> 08:00Z)
    const now = new Date("2026-12-22T08:00:00Z");
    const today = Dash.periodInterval({ days: 1, now });
    const prev = Dash.previousInterval({ days: 1, since: today.since, until: today.until, now });
    expect(today.since.toISOString()).toBe("2026-12-21T22:00:00.000Z"); // 2026-12-22 00:00 Cairo
    expect(prev.prevSince.toISOString()).toBe("2026-12-20T22:00:00.000Z"); // 2026-12-21 00:00 Cairo
    expect(prev.prevUntil.toISOString()).toBe("2026-12-21T08:00:00.000Z"); // 2026-12-21 10:00 Cairo

    const admin = await row("admin");
    const d = await Dash.agencyDashboard(h.pool, admin, { days: 1, now, webTrends: true });
    expect(d.weeklyRanges).toHaveLength(8);
    expect(d.weeklyRanges[7]).toMatchObject({ from: "2026-12-19", to: "2026-12-22", partial: true }); // Saturday -> Tuesday
    expect(d.weeklyRanges[6]).toMatchObject({ from: "2026-12-12", to: "2026-12-18" }); // Saturday -> Friday
    expect(d.weeklyRanges[6].partial).toBeUndefined();

    // Solo mode still counts leads without a next step.
    const soloLead = (await Leads.captureLead(h.pool, admin, { phones: "01055550001", name: "Solo No Step" })).lead;
    await h.query("UPDATE leads SET follow_up_status = NULL WHERE id = $1", [soloLead.id]);
    const solo = await Dash.agencyDashboard(h.pool, { ...admin, workspace: { mode: "solo", tier: "solo", members: 1 } }, { days: 30, now });
    expect(solo.disciplineSummary.totalNoNextStep).toBe(1);

    // Web keeps zero-value KPIs visible and uses custom date range in the leaderboard title.
    const { agent } = await signIn(h, "admin");
    const zeroPage = await agent.get("/app/dashboard?lang=en&from=2026-12-01&to=2026-12-10").expect(200);
    expect(zeroPage.text).toContain('data-kpi="leads"');
    expect(zeroPage.text).toContain('data-kpi="deals"');
    expect(zeroPage.text).toContain('data-kpi="commission"');
    expect(zeroPage.text).toContain('data-kpi="units"');
    expect(zeroPage.text).toContain("Leaderboard (2026-12-01 – 2026-12-10)");
  });

  test("the team filter narrows every number to one broker and ignores a broker of another agency", async () => {
    await seedActivity();
    const admin = await row("admin");
    const all = await Dash.agencyDashboard(h.pool, admin, { days: 30 });
    const one = await Dash.agencyDashboard(h.pool, admin, { days: 30, brokerId: h.BROKERS.broker.id });
    expect(one.brokerId).toBe(h.BROKERS.broker.id);
    expect(one.board.every((b) => b.id === h.BROKERS.broker.id)).toBe(true);
    expect(one.leads).toBeLessThanOrEqual(all.leads);
    expect((await Dash.agencyDashboard(h.pool, admin, { days: 30, brokerId: h.BROKERS.rival.id })).brokerId).toBeNull();
    const page = await (await signIn(h, "admin")).agent.get(`/app/dashboard?lang=en&broker=${h.BROKERS.broker.id}`);
    expect(page.text).toContain("data-dash-filters");
    expect(page.text).toMatch(/<progress[^>]*data-?|<progress/);
  });

  test("a broker can't open it; an unknown period falls back to 30 days", async () => {
    const b = await signIn(h, "broker");
    expect((await b.agent.get("/app/dashboard")).status).toBe(403);
    expect((await Dash.agencyDashboard(h.pool, await row("admin"), { days: "999" })).days).toBe(30);
  });

  test("headline new leads includes unassigned leads in the agency view, and stale units matches Today's queue", async () => {
    await seedActivity();
    const admin = await row("admin");
    // Unassigned lead in this period: counted in agency headline & unassigned count, excluded when scoped to a broker.
    await Leads.captureLead(h.pool, admin, { phones: "01512345678", name: "Unassigned Secret", assignTo: null });
    const oldAt = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();
    await h.insertListing({ code: "OLD-1", broker_id: h.BROKERS.broker.id });
    await h.insertListing({ code: "DEV-OLD", broker_id: h.BROKERS.broker.id, inventory_type: "developer_model" });
    await h.insertListing({ code: "HID-1", broker_id: h.BROKERS.broker.id, status: "archived" });
    const nowIso = new Date().toISOString();
    await h.query(
      `UPDATE listings
          SET created_at = $1,
              updated_at = $1,
              confirmed_at = NULL,
              stale_hidden_at = CASE WHEN code = 'HID-1' THEN $2::timestamptz ELSE NULL END,
              stale_asked_at = CASE WHEN code = 'HID-1' THEN $2::timestamptz ELSE NULL END
        WHERE agency_id = $3 AND code IN ('OLD-1', 'DEV-OLD', 'HID-1')`,
      [oldAt, nowIso, h.AGENCY_A]
    );

    const all = await Dash.agencyDashboard(h.pool, admin, { days: 30 });
    expect(all.leads).toBe(3); // 2 assigned + 1 unassigned
    expect(all.unassigned).toBe(1);
    expect(all.board.reduce((s, b) => s + b.leads, 0)).toBe(2);
    const { agent } = await signIn(h, "admin");
    const dashboard = await agent.get("/app/dashboard?lang=en&broker=" + h.BROKERS.broker.id).expect(200);
    const open = async prefix => {
      const href = dashboard.text.match(new RegExp('href="(/app/' + prefix + '[^"]+)"'))[1].replaceAll("&amp;", "&");
      expect(href).toContain("broker=" + h.BROKERS.broker.id);
      return (await agent.get(href).expect(200)).text;
    };
    const review = await open("units[?]dashboard=review");
    expect(review).toContain('data-total="2"');
    expect(review).toContain("OLD-1");
    expect(review).toContain("HID-1");
    expect(review).not.toContain("DEV-OLD");
    const active = await open("units[?]dashboard=active");
    expect(active).toContain("DEV-OLD");
    expect(active).not.toMatch(/HID-1|VIL-08/);
    const deals = await open("deals[?]counted=1");
    expect(deals).toContain("VIL-08");
    expect(deals).toContain("data-counted-deals");
    await agent.get("/app/units?dashboard=active&broker=" + h.BROKERS.rival.id).expect(403);
    await agent.get("/app/deals?counted=1&team=" + h.BROKERS.rival.id).expect(403);
    expect(all.units.stale).toBe(2); // OLD-1 + HID-1; DEV-OLD excluded

    const one = await Dash.agencyDashboard(h.pool, admin, { days: 30, brokerId: h.BROKERS.broker.id });
    expect(one.leads).toBe(1);
  });

  test("board includes app update discipline, updates48h accuracy on long ranges, and missed jumps", async () => {
    const bRow = await row("broker");
    const cRow = await row("colleague");
    const fourDaysAgo = new Date(Date.now() - 96 * 3600 * 1000).toISOString();
    for (let i = 1; i <= 3; i++) {
      const cap = await Leads.captureLead(h.pool, bRow, { phones: `0103333000${i}`, name: `Silent ${i}` });
      await h.query("UPDATE leads SET stage = 'contacted', last_activity_at = $2, follow_up_status = NULL WHERE id = $1", [cap.lead.id, fourDaysAgo]);
    }
    const oldEventLead = (await h.query("SELECT id FROM leads WHERE agency_id = $1 AND assigned_broker_id = $2 LIMIT 1", [h.AGENCY_A, bRow.id]))[0];
    await h.query(
      "INSERT INTO lead_events (agency_id, lead_id, broker_id, kind, data, created_at) VALUES ($1, $2, $3, 'note', '{}', $4)",
      [h.AGENCY_A, oldEventLead.id, bRow.id, fourDaysAgo]
    );
    await h.query(
      "INSERT INTO lead_events (agency_id, lead_id, broker_id, kind, data, created_at) VALUES ($1, $2, NULL, 'assigned', $3, NOW())",
      [h.AGENCY_A, oldEventLead.id, JSON.stringify({ from: cRow.id, to: bRow.id, reason: "no_response" })]
    );
    const activeLead = await Leads.captureLead(h.pool, cRow, { phones: "01044440001", name: "Active One" });
    await Leads.markContacted(h.pool, cRow, activeLead.lead.id, { version: activeLead.lead.version });

    const dash = await Dash.agencyDashboard(h.pool, await row("admin"), { days: 365 });
    const silentBroker = dash.board.find((x) => x.id === bRow.id);
    expect(silentBroker).toMatchObject({ updates: 1, updates48h: 0, noNextStep: 3, staleOpen: 3, discipline: "silent" });
    const colleagueBoard = dash.board.find((x) => x.id === cRow.id);
    expect(colleagueBoard).toMatchObject({ missed: 1 });
    expect(colleagueBoard.updates48h).toBeGreaterThanOrEqual(1);
    expect(dash.disciplineSummary.silent).toBeGreaterThanOrEqual(1);
    expect(dash.disciplineSummary.totalMissed).toBeGreaterThanOrEqual(1);
  });
});

describe("owner dashboard (5.4)", () => {
  afterEach(() => {
    delete process.env.OWNER_BROKER_IDS;
    resetConfig();
  });

  test("404 for everyone (managers too) until OWNER_BROKER_IDS names the broker", async () => {
    const a = await signIn(h, "admin");
    expect((await a.agent.get("/app/owner")).status).toBe(404);
    expect((await a.agent.get("/app/")).text).not.toMatch(/\/app\/owner(["\/#?])/);
  });

  test("the owner sees weekly activity, AI cost per agency, open errors and jobs", async () => {
    process.env.OWNER_BROKER_IDS = `${h.BROKERS.admin.id}, not-a-uuid`;
    resetConfig();
    await seedActivity();
    await h.query(
      `INSERT INTO operation_logs (agency_id, broker_id, operation_type, status, model_used, estimated_cost_usd, created_at)
       VALUES ($1, $2, 'listing_extraction', 'success', 'gemini-3.5-flash-lite', 0.0022, NOW()), ($1, $2, 'search_parse', 'failed', 'gemini-3.5-flash-lite', 0, NOW()),
              ($3, $4, 'audio_transcription', 'success', 'gemini-3.6-flash', 0.004, NOW())`,
      [h.AGENCY_A, h.BROKERS.broker.id, h.AGENCY_B, h.BROKERS.rival.id]
    );
    await h.query("INSERT INTO error_events (kind, source, fingerprint, message) VALUES ('error', 'turn', 'fp1', 'boom'), ('report', 'telegram', 'fp2', 'button does nothing')");

    const d = await Dash.ownerDashboard(h.pool, await row("admin"), { weeks: 4 });
    expect(d.weeks).toHaveLength(4);
    const thisWeek = d.weeks[3];
    expect(thisWeek).toMatchObject({ agencies: 2, leads: 3, deals: 1, errors: 1, reports: 1 });
    expect(thisWeek.brokers).toBeGreaterThanOrEqual(2);
    const alpha = d.agencies.find((x) => x.name === "Agency Alpha");
    expect(alpha).toMatchObject({ calls: 2, failed: 1 });
    expect(alpha.usd).toBeCloseTo(0.0022, 6);
    expect(d.totalUsd).toBeCloseTo(0.0062, 6);
    expect(d.topErrors.map((e) => e.fingerprint).sort()).toEqual(["fp1", "fp2"]);
    // The error log: every recent error with its message and stack, newest first.
    await h.query(
      "UPDATE error_events SET stack = 'Error: boom\\n    at lib/search.js:12', path = 'POST /app/units/import' WHERE fingerprint = 'fp1'"
    );
    const log = (await Dash.ownerDashboard(h.pool, await row("admin"), { weeks: 4 })).recentErrors;
    expect(log.map((e) => e.message).sort()).toEqual(["boom", "button does nothing"]);
    expect(log.find((e) => e.message === "boom")).toMatchObject({ stack: expect.stringContaining("lib/search.js:12"), path: "POST /app/units/import" });

    const a = await signIn(h, "admin");
    // Errors with their message, stack and address are on Problems; AI cost per agency is on Money; late jobs and delivery on Quality.
    const problems = await a.agent.get("/app/owner?tab=problems&lang=en");
    expect(problems.status).toBe(200);
    for (const text of ["boom", "button does nothing", "lib/search.js:12", "POST /app/units/import"]) expect(problems.text).toContain(text);
    const money = await a.agent.get("/app/owner?tab=money&lang=en");
    expect(money.text).toMatch(/data-cost="[\s\S]*Agency Beta/);
    const quality = await a.agent.get("/app/owner?tab=quality&lang=en");
    expect(quality.text).toContain('id="delivery"');
    for (const page of [problems, money, quality]) expect(page.text).not.toMatch(/Secret|Rival Client/);
    expect((await a.agent.get("/app/")).text).toContain("/app/owner");
    // Not the owner: still a 404.
    const b = await signIn(h, "broker");
    expect((await b.agent.get("/app/owner")).status).toBe(404);
  });
  test("active = a broker's successful use: owner's own actions and failed calls do not count; no-agency AI is in the total", async () => {
    process.env.OWNER_BROKER_IDS = h.BROKERS.admin.id;
    resetConfig();
    await h.query(
      `INSERT INTO operation_logs (agency_id, broker_id, operation_type, status, created_at) VALUES
        ($1, $2, 'app_unit_create', 'success', NOW()),
        ($3, $4, 'owner_plan', 'success', NOW()),
        ($3, $5, 'owner_analytics', 'success', NOW()),
        ($3, $6, 'search_parse', 'failed', NOW()),
        ($1, $5, 'listing_extraction', 'success', NOW())`,
      [h.AGENCY_A, h.BROKERS.broker.id, h.AGENCY_B, h.BROKERS.rival.id, h.BROKERS.admin.id, h.BROKERS.rival.id]
    );
    await h.query("INSERT INTO operation_logs (operation_type, status, model_used, estimated_cost_usd, created_at) VALUES ('owner_test', 'success', 'gemini-3.5-flash-lite', 0.01, NOW())");
    const owner = await row("admin");
    const day = 86400000;
    const p = { from: new Date(Date.now() - day).toISOString(), to: new Date(Date.now() + day).toISOString(), prevFrom: new Date(Date.now() - 3 * day).toISOString(), prevTo: new Date(Date.now() - day).toISOString() };
    expect((await Dash.ownerPeriod(h.pool, owner, p)).now).toMatchObject({ agencies: 1, brokers: 1 });
    const d = await Dash.ownerDashboard(h.pool, owner, { weeks: 2 });
    expect(d.weeks[1]).toMatchObject({ agencies: 1, brokers: 1 });
    expect(d.agencies.find((x) => x.system)).toMatchObject({ id: null, calls: 1 });
    expect(d.totalUsd).toBeCloseTo(0.01, 6);
    // The month's AI cost on Money includes the cost that belongs to no agency (0.01 USD, shown in EGP).
    const money = await (await signIn(h, "admin")).agent.get("/app/owner?tab=money&lang=en");
    expect((await require("../../services/ownerMoney").load(h.pool)).aiEgp).toBeGreaterThan(0);
    expect(money.text).toContain("AI cost");
  });
});

test("the agency dashboard links to Settings and AI usage instead of occupying primary tabs", async () => {
  const mgr = await signIn(h, "admin");
  const r = await mgr.agent.get("/app/dashboard");
  expect(r.status).toBe(200);
  expect(r.text).toContain('href="/app/settings"');
  expect(r.text).toContain('href="/app/usage"');
  expect(r.text).not.toContain('data-ai-people');
  expect(r.text).not.toMatch(/\b01\d{9}\b/);
});
