// Regression: GET /app/ crashed with "req is not defined" (todayPage used req outside the handler).
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");

jest.setTimeout(60000);

let h;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

test("signed-in /app/ renders the home page (200)", async () => {
  const { agent } = await signIn(h, "broker");
  const r = await agent.get("/app/");
  expect(r.status).toBe(200);
  expect(r.text).toContain("data-today");
  // Fixed order: scope switch, then the agenda, then performance last; the old "My work" tiles are part of What needs attention now.
  const at = (marker) => r.text.indexOf(marker);
  expect(at("data-home-scope")).toBeGreaterThan(-1);
  expect(at("data-home-scope")).toBeLessThan(at('id="my-tasks"'));
  expect(at('id="my-tasks"')).toBeLessThan(at("data-home-performance"));
  expect(r.text).not.toContain("home-summary");
});

test("the owner on the agency view sees the team's numbers first and no agenda; on Me the agenda comes back", async () => {
  await h.seedBroker("owner");
  const { agent } = await signIn(h, "owner");
  const agency = await agent.get("/app/?scope=agency").expect(200);
  const at = (marker) => agency.text.indexOf(marker);
  expect(at('id="my-tasks"')).toBe(-1);
  expect(at("data-home-performance")).toBeGreaterThan(at("data-home-scope"));
  const me = await agent.get("/app/?scope=me").expect(200);
  expect(me.text.indexOf('id="my-tasks"')).toBeGreaterThan(-1);
  expect(me.text.indexOf('id="my-tasks"')).toBeLessThan(me.text.indexOf("data-home-performance"));
});

test("signed-out /app/ does not crash (login page or redirect, never 500)", async () => {
  const r = await request(h.app.app).get("/app/");
  expect(r.status).toBeLessThan(500);
});

test("Home refresh separates calls and showings, keeps personal scope and clears completed work", async () => {
  const Leads = require("../../services/leads");
  for (const [who, name, phones] of [["broker", "Home showing", "01034121011"], ["broker", "Home call", "01034121012"], ["colleague", "Other showing", "01034121013"]]) {
    const [person] = await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]);
    await Leads.captureLead(h.pool, person, { name, phones });
  }
  await h.query("UPDATE leads SET follow_up_kind = CASE WHEN name = 'Home call' THEN 'call' ELSE 'viewing' END, follow_up_status = 'open', next_follow_up_at = now() - interval '2 hours'");
  const { agent } = await signIn(h, "broker");
  const refresh = () => agent.get("/app/?priorities=1&scope=agency").set("HX-Request", "true").expect(200);
  const panel = await refresh();
  expect(panel.text).not.toContain("<html");
  expect(panel.text).toContain("tab=overdue_calls&amp;mine=1");
  expect(panel.text).toContain("homeQueue=overdue&amp;scope=me");
  const calendar = await agent.get("/app/calendar?homeQueue=overdue&scope=me").expect(200);
  expect(calendar.text).toContain("Home showing");
  expect(calendar.text).not.toMatch(/Other showing|Home call/);
  await h.query("UPDATE leads SET next_follow_up_at = now() + interval '3 days'");
  const rescheduled = await refresh();
  expect(rescheduled.text).not.toMatch(/data-priority="overdue_/);
  // Two new leads under an hour old are the live card's on Me, not a tile, so nothing else needs attention.
  expect(rescheduled.text).toContain("data-all-clear");
  await h.query("UPDATE leads SET created_at = now() - interval '2 hours'");
  expect((await refresh()).text).toMatch(/data-tiles="urgent".*?data-priority="waiting".*?<b>2<\/b>/s);
  await h.query("UPDATE leads SET last_contact_at = now()");
  expect((await refresh()).text).not.toContain("data-priority=");
});

test("a thousand overdue showings use bounded pages and independent priority counts", async () => {
  const { agent } = await signIn(h, "admin");
  await h.query(`INSERT INTO leads (agency_id, ref, name, phone_e164, phones, lawful_basis, stage, source, assigned_broker_id, follow_up_kind, follow_up_status, next_follow_up_at, created_at)
    SELECT $1, 2000 + n, 'Sample ' || n, '+2010' || lpad(n::text, 8, '0'), ARRAY['+2010' || lpad(n::text, 8, '0')], 'client_request', 'new', 'manual', $2, 'viewing', 'open', now() - interval '1 hour', now() - interval '2 hours'
    FROM generate_series(1, 1001) n`, [h.AGENCY_A, h.BROKERS.broker.id]);
  const dashboard = await agent.get("/app/?priorities=1&scope=agency").set("HX-Request", "true").expect(200);
  expect(dashboard.text).toMatch(/data-priority="overdue_viewings".*?<b>1001<\/b>/);
  expect(dashboard.text).toMatch(/data-priority="waiting".*?<b>1001<\/b>/);
  expect(dashboard.text).not.toContain('data-priority="overdue_calls"');
  const path = "/app/calendar?homeQueue=overdue&scope=agency";
  const first = await agent.get(path).expect(200);
  expect(first.text.match(/class="calendar-time"/g)).toHaveLength(20);
  expect(first.text).toContain("scope=agency&amp;page=1");
  const last = await agent.get(path + "&page=50").expect(200);
  expect(last.text.match(/class="calendar-time"/g)).toHaveLength(1);
  expect(last.text).toContain("Sample 1001");
  expect(last.text).not.toContain("scope=agency&amp;page=51");
});

test("Today pages through personal tasks without routing the next page to overdue calls", async () => {
  const { agent } = await signIn(h, "broker");
  await h.query(`INSERT INTO leads (agency_id, ref, name, phone_e164, phones, lawful_basis, stage, source, assigned_broker_id, follow_up_kind, follow_up_status, next_follow_up_at)
    SELECT $1, 5000 + n, 'Task ' || n, '+2011' || lpad(n::text, 8, '0'), ARRAY['+2011' || lpad(n::text, 8, '0')], 'client_request', 'new', 'manual', $2, 'call', 'open', now() - interval '4 days'
    FROM generate_series(1, 12) n`, [h.AGENCY_A, h.BROKERS.broker.id]);
  const first = await agent.get("/app/?agenda=calls").expect(200);
  const next = first.text.match(/href="([^"]+tasks=1#my-tasks)"/);
  expect(next).toBeTruthy();
  const second = await agent.get(next[1].replaceAll("&amp;", "&").split("#")[0]).expect(200);
  const refs = page => [...page.text.matchAll(/data-task="([^"]+)"/g)].map(m => m[1]);
  expect(refs(first)).toHaveLength(8);
  expect(refs(second).length).toBeGreaterThanOrEqual(4);
  expect(refs(second).some(ref => refs(first).includes(ref))).toBe(false);
});

test("Home scopes and period links match mobile and preserve personal agenda filters", async () => {
  await h.seedBroker("owner");
  const { agent } = await signIn(h, "owner");
  const home = await agent.get("/app/?scope=me&window=month&agenda=calls").expect(200);
  expect(home.text).toContain('href="/app/?scope=agency&amp;window=month&amp;agenda=calls"');
  expect(home.text).toContain('href="/app/?scope=me&amp;window=month&amp;agenda=calls" aria-current="page"');
  expect(home.text).toContain('window=month&amp;agenda=viewings&amp;tasks=0#my-tasks');
  const links = [...home.text.matchAll(/href="([^"]+)" data-performance="(\w+)"/g)];
  expect(links.map(m => m[2])).toEqual(["leads", "primary", "resale", "leases"]);
  for (const [, link, key] of links) {
    const path = link.replaceAll("&amp;", "&");
    expect(path).toContain(key === "leads" ? "mine=1" : "scope=me");
    await agent.get(path).expect(200);
  }
  const broker = await signIn(h, "broker");
  const personal = await broker.agent.get("/app/?scope=agency&window=bad").expect(200);
  expect(personal.text).toContain("scope=me&amp;window=week");
  expect(personal.text).not.toContain("scope=agency");
  await broker.agent.get(links[1][1].replaceAll("&amp;", "&").replace("scope=me", "scope=agency")).expect(403);
  // A manager has Company and Me too, and keeps the Me they asked for.
  const manager = await signIn(h, "admin");
  const mine = await manager.agent.get("/app/?scope=me").expect(200);
  expect(mine.text).toContain("scope=agency&amp;window=week");
  expect(mine.text).toMatch(/href="\/app\/\?scope=me&amp;window=week[^"]*" aria-current="page"/);
});

test("web agenda highlights the next lead before paging and keeps calls separate", async () => {
  const Today = require("../../services/today");
  const now = new Date("2026-10-10T08:00:00Z");
  const actor = (await h.query("SELECT * FROM brokers WHERE id=$1", [h.BROKERS.broker.id]))[0];
  for (const [kind, name, phones, delay] of [["viewing", "Agenda showing", "01034121021", 60000], ["call", "Agenda call", "01034121022", 120000]]) {
    const { lead } = await require("../../services/leads").captureLead(h.pool, actor, { name, phones });
    await h.query("UPDATE leads SET follow_up_kind=$1, follow_up_status='open', next_follow_up_at=$2 WHERE id=$3", [kind, new Date(+now + delay), lead.id]);
  }
  const day = await Today.build(h.pool, actor, now, { agenda: "all", taskLimit: 1 });
  expect(day.tasks[0]).toMatchObject({ name: "Agenda showing", kind: "viewing", nextViewing: true });
  await h.query(`INSERT INTO viewings (agency_id, lead_id, broker_id, starts_at, place, lang, token_hash)
    SELECT agency_id, id, assigned_broker_id, $1, 'Demo', 'en', 'test-home-booking' FROM leads WHERE name='Agenda call'`, [new Date(+now + 30000)]);
  const booked = await Today.build(h.pool, actor, now, { agenda: "viewings" });
  expect(booked.tasks[0]).toMatchObject({ name: "Agenda call", nextViewing: true, phone: "201034121022" });
  expect(booked.tasks.filter(t => t.nextViewing)).toHaveLength(1);
  const calls = await Today.build(h.pool, actor, now, { agenda: "calls" });
  expect(calls.tasks.some(t => t.name === "Agenda call")).toBe(true);
  expect(calls.tasks.some(t => t.name === "Agenda showing")).toBe(false);
});

test("team sales open a restricted list and exclude the team lead's own activity", async () => {
  const member = (await h.query("SELECT * FROM brokers WHERE id=$1", [h.BROKERS.colleague.id]))[0];
  await h.query("UPDATE brokers SET role='team_lead' WHERE id=$1", [h.BROKERS.admin.id]);
  await h.query("UPDATE brokers SET team_lead_id=$1 WHERE id=$2", [h.BROKERS.admin.id, member.id]);
  await h.insertListing({ code: "MINT-SALE", market: "resale" });
  const { lead } = await require("../../services/leads").captureLead(h.pool, member, { phones: "01034121023", name: "Restricted buyer" });
  const { deal } = await require("../../services/deals").createDeal(h.pool, member, { leadKey: lead.ref, unitCode: "MINT-SALE", price: 3000000, mode: "pct", pct: 2 });
  await h.query("UPDATE deals SET status='paid', signed_at=now(), collected_at=now() WHERE id=$1", [deal.id]);
  const { agent } = await signIn(h, "admin");
  const team = await agent.get("/app/?scope=team").expect(200);
  const link = team.text.match(/href="([^"]+)" data-performance="resale"/)[1].replaceAll("&amp;", "&");
  expect(team.text).toContain("team=members");
  expect(team.text).toContain("scope=me&amp;window=week");
  const records = await agent.get(link).expect(200);
  expect(records.text).toContain("data-team-closing");
  expect(records.text).toContain("MINT-SALE");
  expect(records.text).not.toMatch(/Restricted buyer|3,000,000|60,000/);
  const mine = await agent.get(link.replace("scope=team", "scope=me")).expect(200);
  expect(mine.text).not.toContain("MINT-SALE");
  await agent.get(link.replace("scope=team", "scope=agency")).expect(403);
});

test("Today's live lead card: a new lead shows with its countdown and contact buttons, and 'I reached them' returns to Today", async () => {
  const Leads = require("../../services/leads");
  const [person] = await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]);
  await h.query("UPDATE agencies SET lead_rules = $2::jsonb WHERE id = $1", [person.agency_id, JSON.stringify({ enabled: true, wait_minutes: 30, start: 0, end: 24, days: [0, 1, 2, 3, 4, 5, 6] })]);
  await Leads.captureLead(h.pool, person, { name: "Live card lead", phones: "01034121099" });
  await h.query("UPDATE leads SET stage = 'new', last_contact_at = NULL, assigned_at = now(), response_due_at = now() + interval '25 minutes' WHERE name = 'Live card lead'");
  const { agent, csrf } = await signIn(h, "broker");
  const card = await agent.get("/app/?live=1").set("HX-Request", "true").expect(200);
  expect(card.text).toContain("Live card lead");
  expect(card.text).toMatch(/<progress max="1800" value="\d+"/);
  const ref = card.text.match(/data-live-lead="([^"]+)"/)[1];
  const done = await agent.post(`/app/leads/${ref}/contacted`).type("form").send({ _csrf: csrf, back_to: "/app/" });
  expect(done.status).toBe(303);
  expect(done.headers.location).toMatch(/^\/app\/\?called=/);
  expect((await agent.get("/app/?live=1").set("HX-Request", "true").expect(200)).text).not.toContain("Live card lead");
});

test("Home phase 6: the live card posts in place, keeps the Home address, and every section reloads after a save", async () => {
  const Leads = require("../../services/leads");
  const [person] = await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]);
  await h.query("UPDATE agencies SET lead_rules = $2::jsonb WHERE id = $1", [person.agency_id, JSON.stringify({ enabled: true, wait_minutes: 30, start: 0, end: 24, days: [0, 1, 2, 3, 4, 5, 6] })]);
  await Leads.captureLead(h.pool, person, { name: "In place lead", phones: "01034121098" });
  await h.query("UPDATE leads SET stage = 'new', last_contact_at = NULL, assigned_at = now(), response_due_at = now() + interval '25 minutes' WHERE name = 'In place lead'");
  const { agent, csrf } = await signIn(h, "broker");
  const address = "/app/?scope=me&amp;window=month&amp;agenda=calls&amp;tasks=0";
  const page = await agent.get("/app/?scope=me&window=month&agenda=calls").expect(200);
  // The forms come back to the same Home (no script), and the live card and agenda reload with it after a save.
  expect(page.text).toContain(`name="back_to" value="${address}"`);
  expect(page.text).toMatch(/data-live-leads hx-get="\/app\/\?live=1&amp;scope=me&amp;window=month&amp;agenda=calls&amp;tasks=0"[^>]*hx-trigger="every 30s, homeChanged from:body"/);
  expect(page.text).toMatch(/data-today hx-get="\/app\/\?scope=me&amp;window=month&amp;agenda=calls&amp;tasks=0" hx-select="\[data-today\]" hx-trigger="homeChanged from:body"/);
  expect(page.text).toMatch(/hx-post="\/app\/leads\/L-\d+\/contacted" hx-swap="none"/);
  // The 30-second partial keeps the address too.
  const partial = await agent.get("/app/?live=1&scope=me&window=month&agenda=calls&tasks=0").set("HX-Request", "true").expect(200);
  expect(partial.headers["cache-control"]).toContain("no-store");
  expect(partial.text).toContain(`name="back_to" value="${address}"`);
  const ref = partial.text.match(/data-live-lead="([^"]+)"/)[1];
  const version = partial.text.match(/name="version" value="(\d+)"/)[1];
  // In place: 204, no page, one line in the event; private.
  const done = await agent.post(`/app/leads/${ref}/contacted`).set("HX-Request", "true").type("form")
    .send({ _csrf: csrf, version, outcome: "no_answer", home: "1", back_to: "/app/?scope=me&window=month&agenda=calls&tasks=0" });
  expect(done.status).toBe(204);
  expect(done.headers["cache-control"]).toContain("no-store");
  const event = JSON.parse(done.headers["hx-trigger"]).homeChanged;
  expect(event).toMatchObject({ notice: expect.stringContaining(ref), bad: false, undo: { url: expect.stringContaining("/undo") } });
  // The same press again with the old version: the lead changed, so it says so and the card refreshes.
  const stale = await agent.post(`/app/leads/${ref}/contacted`).set("HX-Request", "true").type("form")
    .send({ _csrf: csrf, version, home: "1", back_to: "/app/" });
  expect(stale.status).toBe(204);
  expect(JSON.parse(stale.headers["hx-trigger"]).homeChanged.bad).toBe(true);
  // Without script the same form comes back to the same Home.
  const plain = await agent.post(`/app/leads/${ref}/contacted`).type("form").send({ _csrf: csrf, home: "1", back_to: "/app/?scope=me&window=month&agenda=calls&tasks=0" });
  expect(plain.status).toBe(303);
  expect(plain.headers.location).toMatch(/^\/app\/\?scope=me&window=month&agenda=calls&tasks=0&called=/);
});

test("an agenda page that is now empty shows the page before it", async () => {
  const { agent } = await signIn(h, "broker");
  await h.query("UPDATE leads SET follow_up_status = NULL, next_follow_up_at = NULL WHERE assigned_broker_id = $1", [h.BROKERS.broker.id]);
  const r = await agent.get("/app/?scope=me&window=week&agenda=all&tasks=3").expect(303);
  expect(r.headers.location).toBe("/app/?scope=me&window=week&agenda=all&tasks=2");
});

test("came / didn't come on a late showing closes it and goes to the next step", async () => {
  const [{ ref, version }] = await h.query(`INSERT INTO leads (agency_id, ref, name, phone_e164, phones, lawful_basis, stage, source, assigned_broker_id, follow_up_kind, follow_up_status, next_follow_up_at)
    VALUES ($1, 9001, 'Late Visit', '+201099990001', ARRAY['+201099990001'], 'client_request', 'new', 'manual', $2, 'viewing', 'open', now() - interval '30 days') RETURNING ref, version`, [h.AGENCY_A, h.BROKERS.broker.id]);
  const { agent } = await signIn(h, "broker");
  const list = await agent.get("/app/calendar?homeQueue=overdue&scope=me").expect(200);
  const code = `L-${ref}`;
  expect(list.text).toContain(`action="/app/leads/${code}/showing"`);
  const csrf = /name="_csrf" value="([^"]+)"/.exec(list.text)[1];
  const done = await agent.post(`/app/leads/${code}/showing`).type("form").send({ _csrf: csrf, version, came: "0" }).expect(303);
  expect(done.headers.location).toBe(`/app/leads/${code}?done=showing_noshow#viewing`);
  const [{ came }] = await h.query("SELECT e.data->>'came' AS came FROM lead_events e JOIN leads l ON l.id = e.lead_id WHERE l.ref = 9001 AND e.kind = 'follow_up_done'");
  expect(came).toBe("false");
});

describe("Home phase 1: tell the truth when something fails", () => {
  const Digest = require("../../services/dailyDigest");

  test("a failed agenda shows the failure line with retry, never the all-clear", async () => {
    const s = jest.spyOn(Digest, "briefData").mockRejectedValue(new Error("boom"));
    try {
      const { agent } = await signIn(h, "broker");
      const r = await agent.get("/app/?lang=en").expect(200);
      expect(r.text).toMatch(/data-section-error="agenda"/);
      expect(r.text).toMatch(/role="alert"/);
      expect(r.text).toMatch(/data-retry/);
      expect(r.text).not.toMatch(/data-empty\b/);
    } finally {
      s.mockRestore();
    }
  });

  test("the owner's company view shows a failed section too", async () => {
    await h.seedBroker("owner");
    // Leases are a tile on the company view (no leases list there), so the money section stands in.
    const s = jest.spyOn(require("../../services/dealMoney"), "monthlySummary").mockRejectedValue(new Error("boom"));
    try {
      const { agent } = await signIn(h, "owner");
      const r = await agent.get("/app/?scope=agency").expect(200);
      expect(r.text).toMatch(/data-section-error="money"/);
    } finally {
      s.mockRestore();
    }
  });

  test("an empty calls filter says no calls, an empty showings filter says no showings", async () => {
    // Earlier tests in this file leave follow-ups on this broker: start from none.
    await h.query("UPDATE leads SET follow_up_status = NULL, next_follow_up_at = NULL WHERE assigned_broker_id = $1", [h.BROKERS.broker.id]);
    await h.query("UPDATE viewings SET status = 'cancelled' WHERE broker_id = $1", [h.BROKERS.broker.id]);
    const { agent } = await signIn(h, "broker");
    expect((await agent.get("/app/?agenda=calls").expect(200)).text).toMatch(/data-empty-calls/);
    expect((await agent.get("/app/?agenda=viewings").expect(200)).text).toMatch(/data-empty-viewings/);
  });

  test("the late-calls link follows the scope; Team has no agenda, only the tile", async () => {
    await h.seedBroker("owner");
    const owner = await signIn(h, "owner");
    expect((await owner.agent.get("/app/?scope=me").expect(200)).text).toContain("tab=overdue_calls&amp;mine=1");
    await h.query("UPDATE brokers SET role = 'team_lead' WHERE id = $1", [h.BROKERS.colleague.id]);
    await h.query("UPDATE brokers SET team_lead_id = $1 WHERE id = $2", [h.BROKERS.colleague.id, h.BROKERS.broker.id]);
    try {
      const [member] = await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]);
      const { lead } = await require("../../services/leads").captureLead(h.pool, member, { name: "Member late", phones: "01034121031" });
      await h.query("UPDATE leads SET stage = 'contacted', follow_up_kind = 'call', follow_up_status = 'open', next_follow_up_at = now() - interval '2 days' WHERE id = $1", [lead.id]);
      const teamLead = await signIn(h, "colleague");
      const team = (await teamLead.agent.get("/app/?scope=team").expect(200)).text;
      expect(team).toContain("tab=overdue_calls&amp;team=members");
      expect(team).not.toContain('id="my-tasks"');
    } finally {
      await h.query("UPDATE brokers SET role = 'broker', team_lead_id = NULL WHERE id IN ($1, $2)", [h.BROKERS.colleague.id, h.BROKERS.broker.id]);
    }
  });
});
