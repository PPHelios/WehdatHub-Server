// tests/web/web-features.test.js — The website's copies of app features: nudge late clients, call next, money drill-down,
// first-time tips, rating the assistant, profile photo, assign list with open counts, counters, one-click call buttons,
// instant switches, the shared empty state and "No answer".
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const sharp = require("sharp");
const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const Leads = require("../../services/leads");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
const lateLead = async (phone, name = "Sara", assignTo = h.BROKERS.broker.id) => {
  const admin = await row("admin");
  const r = await Leads.captureLead(h.pool, admin, { phones: phone, name, assignTo });
  await h.pool.query("UPDATE leads SET follow_up_status = 'open', next_follow_up_at = now() - interval '2 days' WHERE id = $1", [r.lead.id]);
  return (await h.query("SELECT * FROM leads WHERE id = $1", [r.lead.id]))[0];
};
const ref = (lead) => `L-${String(lead.ref).padStart(4, "0")}`;

test("counters link to late / due-today / no-answer lists and each row has call + mark-called buttons", async () => {
  const lead = await lateLead("01012345678");
  const { agent } = await signIn(h, "broker");
  const page = await agent.get("/app/leads");
  expect(page.status).toBe(200);
  expect(page.text).toMatch(/data-counter="overdue" href="\/app\/leads\?tab=overdue"><span>[\s\S]*?<\/span><b>1<\/b>/);
  expect(page.text).toContain('href="/app/leads?tab=due_today"');
  expect(page.text).toContain('href="/app/leads?tab=no_answer"');
  expect(page.text).toContain(`action="/app/leads/${ref(lead)}/contacted"`);
  expect(page.text).toContain('name="outcome" value="no_answer"');
  expect(page.text).toContain('href="tel:+201012345678"');
  const late = await agent.get("/app/leads?tab=overdue");
  expect(late.text).toContain(ref(lead));
});

test("No answer: POST contacted with the outcome, the No answer tab lists the lead, a bad outcome is refused", async () => {
  const lead = await lateLead("01012345678");
  const { agent, csrf } = await signIn(h, "broker");
  const bad = await agent.post(`/app/leads/${ref(lead)}/contacted`).type("form").send({ _csrf: csrf, version: lead.version, outcome: "bogus" });
  expect(bad.status).toBe(422);
  const res = await agent.post(`/app/leads/${ref(lead)}/contacted`).type("form").send({ _csrf: csrf, version: lead.version, outcome: "no_answer", back_to: "/app/leads?tab=overdue" });
  expect(res.status).toBe(303);
  expect(res.headers.location).toBe(`/app/leads?tab=overdue&noanswer=${ref(lead)}`);
  expect((await h.query("SELECT last_call_outcome FROM leads WHERE id = $1", [lead.id]))[0].last_call_outcome).toBe("no_answer");
  const tab = await agent.get("/app/leads?tab=no_answer");
  expect(tab.text).toContain(ref(lead));
  expect(tab.text).toContain('aria-current="page"');
  const note = await agent.get(res.headers.location);
  expect(note.text).toContain("data-list-notice");
  // An outside address is never followed.
  const evil = await agent.post(`/app/leads/${ref(lead)}/contacted`).type("form").send({ _csrf: csrf, outcome: "answered", back_to: "https://evil.example/" });
  expect(evil.headers.location).toMatch(/^\/app\/leads\?called=/);
  // The lead page has the button too.
  expect((await agent.get(`/app/leads/${ref(lead)}`)).text).toContain("data-no-answer");
});

test("nudge one late client and all at once: managers only, with the 2-hour limit", async () => {
  const lead = await lateLead("01012345678");
  const { agent: mgr, csrf } = await signIn(h, "admin");
  const list = await mgr.get("/app/leads?tab=overdue");
  expect(list.text).toContain(`action="/app/leads/${ref(lead)}/nudge"`);
  const first = await mgr.post(`/app/leads/${ref(lead)}/nudge`).type("form").send({ _csrf: csrf, back_to: "/app/leads?tab=overdue" });
  expect(first.headers.location).toBe("/app/leads?tab=overdue&nudge=sent");
  const again = await mgr.post(`/app/leads/${ref(lead)}/nudge`).type("form").send({ _csrf: csrf, back_to: "/app/leads?tab=overdue" });
  expect(again.headers.location).toBe("/app/leads?tab=overdue&nudge=recent");

  const second = await lateLead("01012345679", "Omar", h.BROKERS.colleague.id);
  const withAll = await mgr.get("/app/leads?tab=overdue");
  expect(withAll.text).toMatch(/action="\/app\/leads\/nudge-overdue" data-confirm="[^"]+"/);
  const all = await mgr.post("/app/leads/nudge-overdue").type("form").send({ _csrf: csrf });
  expect(all.status).toBe(303);
  expect(all.headers.location).toMatch(/^\/app\/leads\?tab=overdue&nudged=\d+,\d+,0$/);
  expect(second.id).toBeTruthy();

  const { agent: b, csrf: bc } = await signIn(h, "broker");
  expect((await b.post(`/app/leads/${ref(lead)}/nudge`).type("form").send({ _csrf: bc })).status).toBe(403);
  expect((await b.post("/app/leads/nudge-overdue").type("form").send({ _csrf: bc })).status).toBe(403);
  expect((await b.get("/app/leads?tab=overdue")).text).not.toContain("nudge-overdue");
  expect((await b.get("/app/leads")).text).toContain(">📋 ");
});

test("late leads that are all yours offer no nudge, on the web list or the app home", async () => {
  await lateLead("01012345681", "Mine", h.BROKERS.admin.id);
  await lateLead("01012345682", "Mine too", h.BROKERS.admin.id);
  const { agent } = await signIn(h, "admin");
  const list = (await agent.get("/app/leads?tab=overdue")).text;
  expect(list).not.toContain("nudge-overdue");
  expect(list).not.toContain("/nudge\"");
  const home = await require("../../services/today").home(h.pool, await row("admin"));
  const late = [...home.tiles.urgent, ...home.tiles.rest].find((t) => t.key === "overdue_calls");
  expect(late).toMatchObject({ canNudge: false, lead: { assigneeId: null } });
});

test("distribute unassigned leads evenly, with the batch size in the confirmation", async () => {
  const admin = await row("admin");
  for (const p of ["01012345671", "01012345672", "01012345673"]) await Leads.captureLead(h.pool, admin, { phones: p, name: "X" });
  const { agent, csrf } = await signIn(h, "admin");
  const page = await agent.get("/app/leads");
  expect(page.text).toMatch(/action="\/app\/leads\/distribute-unassigned" data-confirm="[^"]*3[^"]*"/);
  const res = await agent.post("/app/leads/distribute-unassigned").type("form").send({ _csrf: csrf });
  expect(res.headers.location).toBe("/app/leads?distributed=3");
  expect((await h.query("SELECT count(*)::int AS n FROM leads WHERE assigned_broker_id IS NULL"))[0].n).toBe(0);
  expect((await agent.get(res.headers.location)).text).toContain("Distributed 3 leads");
  const { agent: b, csrf: bc } = await signIn(h, "broker");
  expect((await b.post("/app/leads/distribute-unassigned").type("form").send({ _csrf: bc })).status).toBe(403);
});

test("assign lists show each broker's open clients and who is away", async () => {
  await lateLead("01012345678");
  await h.pool.query("UPDATE brokers SET away_until = now() + interval '3 days' WHERE id = $1", [h.BROKERS.colleague.id]);
  const lead = (await h.query("SELECT * FROM leads LIMIT 1"))[0];
  const { agent } = await signIn(h, "admin");
  const page = (await agent.get(`/app/leads/${ref(lead)}`)).text;
  expect(page).toContain("Broker One · 1 open");
  expect(page).toContain("Broker Two · 0 open · away");
  expect((await agent.get("/app/leads/new")).text).toMatch(/<option value="[^"]+" disabled>Broker Two · 0 open · away<\/option>/);
});

test("money totals open the dated list (agency owner), nobody else", async () => {
  await h.seedBroker("owner");
  // Empty figures are hidden, so record one collection this month for the drill button to show.
  const owner = await row("owner");
  const lead = await lateLead("01055566677", "Money Client", h.BROKERS.owner.id);
  const deal = (await require("../../services/deals").createDeal(h.pool, owner, { leadKey: ref(lead), price: 1000000, mode: "pct", pct: 2, status: "paid" })).deal;
  const Money = require("../../services/dealMoney");
  const { balance } = await Money.addBalance(h.pool, owner, deal.id, { payer: "seller", currency: "EGP", amount: "20000" });
  expect(await Money.recordCollection(h.pool, owner, deal.id, balance.id, { amount: "20000", idem: "web-money-1" })).toMatchObject({ ok: true });
  const { agent } = await signIn(h, "owner");
  const money = (await agent.get("/app/deals?money=1")).text;
  expect(money).toMatch(/data-money-drill="received" href="\/app\/deals\/cash\?metric=received&(?:amp;)?from=\d{4}-\d{2}-\d{2}&(?:amp;)?to=\d{4}-\d{2}-\d{2}"/);
  const drill = await agent.get("/app/deals/cash?metric=received&from=2025-01-01&to=2025-02-01");
  expect(drill.status).toBe(200);
  expect(drill.text).toMatch(/No entries in this period\.|مفيش حركات في الفترة دي\./); // no entries: the shared empty state (without retry)
  expect((await agent.get("/app/deals/cash?metric=nope&from=2026-12-01&to=2027-01-01")).status).toBe(422);
  const { agent: b } = await signIn(h, "broker");
  expect((await b.get("/app/deals/cash?metric=received&from=2026-12-01&to=2027-01-01")).status).toBe(403);
  expect((await b.get("/app/deals?money=1")).text).not.toContain("data-money-drill");
});

test("call next: one tap opens the next cold-call number", async () => {
  const mgr = await signIn(h, "admin");
  const grid = await mgr.agent.post("/app/cold-calls/import/grid").set("X-CSRF-Token", mgr.csrf).send({
    title: "Oct", source_label: "Oct", default_assignee_id: h.BROKERS.broker.id, filename: "a.xlsx",
    tabs: [{ name: "Sheet1", rows: [{ n: 1, v: ["Tarek", "01050505050", "Mivida"] }] }]
  });
  const impId = JSON.parse(grid.text).url.split("/").pop();
  await mgr.agent.post(`/app/cold-calls/import/${impId}/apply`).type("form").send({ _csrf: mgr.csrf });
  const { agent } = await signIn(h, "broker");
  const list = await agent.get("/app/cold-calls");
  expect(list.text).toMatch(/<a class="ui-btn" data-call-next-tel href="tel:\+201050505050">/);
  const sheetId = (await h.query("SELECT id FROM cold_call_sheets LIMIT 1"))[0].id;
  expect((await agent.get(`/app/cold-calls/${sheetId}`)).text).toContain("data-call-next-tel");
  // Someone with nothing assigned sees no button.
  const { agent: other } = await signIn(h, "colleague");
  expect((await other.get("/app/cold-calls")).text).not.toContain("data-call-next-tel");
});

test("first-time tips mirror the app's ids, per broker", async () => {
  const { agent } = await signIn(h, "broker");
  const leads = (await agent.get("/app/leads")).text;
  expect(leads).toContain(`data-coach="leadSwipe" data-coach-broker="${h.BROKERS.broker.id}" hidden`);
  expect((await agent.get("/app/ask")).text).toContain('data-coach="mic"');
  // Home shows one thing at a time: the tip waits until the first steps list is closed.
  const home = (await agent.get("/app/")).text;
  expect(home).not.toContain('data-coach="hubTabs"');
  await require("../../services/onboarding").closeWelcome(h.pool, h.BROKERS.broker);
  expect((await agent.get("/app/")).text).toContain('data-coach="hubTabs"');
  const js = require("../../web/appScript").appScript();
  expect(js).toContain('"wehdathub.coach:"'); // the app's storage key
});

test("rate the assistant's answer: wrong / not what I asked", async () => {
  const { agent, csrf } = await signIn(h, "broker");
  const ok = await agent.post("/app/ask/feedback").type("form").send({ _csrf: csrf, q: "show me units, call 01012345678", intent: "ask", route: "ai", reason: "not_asked" });
  expect(ok.status).toBe(200);
  expect(ok.text).toContain("data-feedback-thanks");
  const saved = await h.query("SELECT verdict, reason, intent, broker_id, question FROM assistant_feedback");
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ verdict: "down", reason: "not_asked", intent: "ask", broker_id: h.BROKERS.broker.id });
  expect(saved[0].question).not.toContain("01012345678"); // scrubbed like the app's
  expect((await agent.post("/app/ask/feedback").type("form").send({ _csrf: csrf, q: "x", reason: "other-thing" })).status).toBe(422);
  expect((await agent.post("/app/ask/feedback").type("form").send({ _csrf: csrf, q: "", reason: "wrong" })).status).toBe(422);
});

test("profile photo: upload to storage (no disk), show, remove", async () => {
  const { agent, csrf } = await signIn(h, "broker");
  const png = await sharp({ create: { width: 600, height: 400, channels: 3, background: "#369" } }).png().toBuffer();
  const up = await agent.post("/app/settings/avatar").set("X-CSRF-Token", csrf).attach("photo", png, { filename: "me.png", contentType: "image/png" });
  expect(up.status).toBe(303);
  expect(up.headers.location).toContain("avatar=saved");
  const path = (await h.query("SELECT avatar_path FROM brokers WHERE id = $1", [h.BROKERS.broker.id]))[0].avatar_path;
  expect(path).toMatch(/^avatars\//);
  expect(h.Storage.objects.has(path)).toBe(true);
  expect((await agent.get("/app/settings")).text).toContain("data-avatar-img");
  const bad = await agent.post("/app/settings/avatar").set("X-CSRF-Token", csrf).attach("photo", Buffer.from("not an image"), { filename: "x.png", contentType: "image/png" });
  expect(bad.headers.location).toContain("avatar=bad");
  const gone = await agent.post("/app/settings/avatar/remove").type("form").send({ _csrf: csrf });
  expect(gone.headers.location).toContain("avatar=removed");
  expect(h.Storage.objects.has(path)).toBe(false);
});

test("single switches save at once (data-instant) and the empty state has Try again", async () => {
  await h.seedBroker("owner");
  const { agent } = await signIn(h, "owner");
  const settings = (await agent.get("/app/settings")).text;
  expect(settings).toMatch(/action="\/app\/dashboard\/brokers-edit-units"[^>]*data-instant/);
  const js = require("../../web/appScript").appScript();
  expect(js).toContain("form[data-instant]");
  const { agent: b } = await signIn(h, "broker");
  const empty = (await b.get("/app/leads?tab=won")).text;
  expect(empty).toMatch(/data-empty[\s\S]*data-retry/);
  expect(js).toContain("[data-retry]");
});

test("the Today page keeps its markup (not escaped) next to the tip", async () => {
  const { agent } = await signIn(h, "broker");
  await require("../../services/onboarding").closeWelcome(h.pool, h.BROKERS.broker);
  const text = (await agent.get("/app/")).text;
  expect(text).toContain('data-coach="hubTabs"');
  expect(text).not.toContain("&lt;section");
  expect(text).not.toContain("&lt;div");
});
