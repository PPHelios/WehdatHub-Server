// tests/api/auditFixes.test.js — one small test per server-audit fix (bad dates, reminders, helper lookups, deals, credits, login).
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");

jest.setTimeout(90000);

let h;
const tokens = {};
beforeEach(async () => {
  h = await createHarness();
  for (const k of Object.keys(tokens)) delete tokens[k];
});
afterAll(() => closeHarness());

async function token(who) {
  const b = h.BROKERS[who];
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  return (await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code })).body.token;
}
const call = async (who, method, path, body) => {
  tokens[who] = tokens[who] || (await token(who));
  const r = request(h.app.app)[method](path).set("Authorization", `Bearer ${tokens[who]}`);
  return body ? r.send(body) : r;
};

test("3: dashboard with a reversed date range answers 422, not 500", async () => {
  const res = await call("admin", "get", "/api/v1/dashboard?from=2026-12-10&to=2026-12-01");
  expect(res.status).toBe(422);
});

test("1: follow-ups already fully reminded do not fill the reminder batch", async () => {
  const Leads = require("../../services/leads");
  const Reminders = require("../../services/followUpReminders");
  const broker = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]))[0];
  const now = new Date();
  const mk = async (phone, name, dueMin) => {
    const l = (await Leads.captureLead(h.pool, broker, { phones: phone, name })).lead;
    await h.query("UPDATE leads SET follow_up_status = 'open', follow_up_kind = 'call', next_follow_up_at = $2 WHERE id = $1", [l.id, new Date(now.getTime() + dueMin * 60000).toISOString()]);
    return l;
  };
  for (const [i, ago] of [[1, 500], [2, 400], [3, 300]]) {
    const l = await mk(`0101230010${i}`, `Stale ${i}`, -ago);
    await h.query("UPDATE leads SET follow_up_reminded_steps = ARRAY[60], follow_up_reminded_at = now() WHERE id = $1", [l.id]);
  }
  await mk("01012300109", "Fresh", -5);
  const r = await Reminders.remindDue(h.pool, { now, limit: 2 });
  expect(r.reminded).toBe(1);
});

test("6: the helper finds a broker's own old lead even when 2,000+ newer leads belong to others", async () => {
  const LeadCommand = require("../../services/leadCommand");
  const broker = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]))[0];
  const other = h.BROKERS.colleague;
  await h.query(
    `INSERT INTO leads (agency_id, ref, assigned_broker_id, created_by_broker_id, name, phone_e164, phones, lawful_basis, stage, last_activity_at)
     SELECT $1, 5000 + g, $2, $2, 'Filler ' || g, '+2013' || lpad(g::text, 8, '0'), ARRAY['+2013' || lpad(g::text, 8, '0')], 'consent', 'new', now()
       FROM generate_series(1, 2100) g`,
    [broker.agency_id, other.id]
  );
  await h.query(
    `INSERT INTO leads (agency_id, ref, assigned_broker_id, created_by_broker_id, name, phone_e164, phones, lawful_basis, stage, last_activity_at)
     VALUES ($1, 4999, $2, $2, 'Zeinab Oldlead', '+201400000001', ARRAY['+201400000001'], 'consent', 'new', now() - interval '90 days')`,
    [broker.agency_id, broker.id]
  );
  const found = await LeadCommand.candidatesFor(h.pool, broker, "Zeinab Oldlead called", "Zeinab Oldlead");
  expect(found.map((c) => c.name)).toEqual(["Zeinab Oldlead"]);
});

test("5: the Leads search finds Arabic names whatever spelling is typed", async () => {
  const Leads = require("../../services/leads");
  const broker = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]))[0];
  await Leads.captureLead(h.pool, broker, { phones: "01012399991", name: "أحمد محمد" });
  await Leads.captureLead(h.pool, broker, { phones: "01012399992", name: "منى فاطمة" });
  const names = async (q) => (await call("broker", "get", `/api/v1/leads?q=${encodeURIComponent(q)}`)).body.items.map((l) => l.name);
  expect(await names("احمد")).toEqual(["أحمد محمد"]);
  expect(await names("مني")).toEqual(["منى فاطمة"]);
  expect(await names("فاطمه")).toEqual(["منى فاطمة"]);
});

test("1b: a VIP (private) lead's follow-up reminder goes to the agency owner, not to the assigned broker or anyone else", async () => {
  const Leads = require("../../services/leads");
  const Reminders = require("../../services/followUpReminders");
  await h.seedBroker("owner");
  const broker = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]))[0];
  const l = (await Leads.captureLead(h.pool, broker, { phones: "01012300777", name: "VIP Client" })).lead;
  const now = new Date();
  await h.query("UPDATE leads SET is_private = true, follow_up_status = 'open', follow_up_kind = 'call', next_follow_up_at = $2 WHERE id = $1", [l.id, new Date(now.getTime() - 5 * 60000).toISOString()]);
  const r = await Reminders.remindDue(h.pool, { now });
  expect(r.reminded).toBe(1);
  const who = (await h.query("SELECT DISTINCT broker_id FROM notifications WHERE dedupe_key LIKE 'fu:%'")).map((x) => x.broker_id);
  expect(who).toEqual([h.BROKERS.owner.id]);
});

test("2: calls_made_today and entered_<stage> tabs count by the Cairo-day range (boundary minute is excluded)", async () => {
  const Leads = require("../../services/leads");
  const Stages = require("../../domain/leadStages");
  const broker = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]))[0];
  const a = (await Leads.captureLead(h.pool, broker, { phones: "01012300881", name: "Today Call" })).lead;
  const b = (await Leads.captureLead(h.pool, broker, { phones: "01012300882", name: "Yesterday Call" })).lead;
  const midnight = Stages.cairoDayAt(new Date(), 0, 0);
  const ins = (lead, kind, data, at) => h.query("INSERT INTO lead_events (agency_id, lead_id, broker_id, kind, data, created_at) VALUES ($1, $2, $3, $4, $5::jsonb, $6)", [broker.agency_id, lead.id, broker.id, kind, JSON.stringify(data), at.toISOString()]);
  await ins(a, "contacted", {}, new Date());
  await ins(b, "contacted", {}, new Date(midnight.getTime() - 60000));
  await ins(a, "stage", { to: "interested" }, new Date());
  await ins(b, "stage", { to: "interested" }, new Date(midnight.getTime() - 60000));
  const res = await call("broker", "get", "/api/v1/leads/counts");
  expect(res.status).toBe(200);
  expect(res.body.counts.calls_made_today).toBe(1);
  expect(res.body.counts.entered_interested).toBe(1);
});

test("10: a USD unit's price is never taken as EGP in a deal", async () => {
  const Leads = require("../../services/leads");
  const Deals = require("../../services/deals");
  const broker = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]))[0];
  const lead = (await Leads.captureLead(h.pool, broker, { phones: "01012300991", name: "Buyer" })).lead;
  await h.insertListing({ code: "DL-USD", broker_id: broker.id, listing_type: "sale", price_value: 250000, details: { currency: "USD" } });
  const input = { leadKey: lead.id, unitCode: "DL-USD", mode: "pct", pct: 2 };
  expect(await Deals.prepare(h.pool, broker, input)).toMatchObject({ draft: { price: 13750000 } });
  await h.query("UPDATE agencies SET crm_settings = jsonb_set(coalesce(crm_settings, '{}'::jsonb), '{fx}', '{\"USD\": 50}') WHERE id = $1", [broker.agency_id]);
  const ok = await Deals.prepare(h.pool, broker, input);
  expect(ok.error).toBeUndefined();
  expect(Number(ok.draft.price)).toBe(12500000);
});

test("12: a made-up helperActionId does not skip the credit charge", async () => {
  const Leads = require("../../services/leads");
  const broker = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]))[0];
  const lead = (await Leads.captureLead(h.pool, broker, { phones: "01012300661", name: "Charge Me" })).lead;
  const res = await call("broker", "post", `/api/v1/leads/${lead.ref ? "L-" + String(lead.ref).padStart(4, "0") : lead.id}/update`, { version: Number(lead.version), requestId: "audit-req-0001", note: "hello", helperActionId: "x", text: "note hello" });
  expect(res.status).toBe(200);
  const n = (await h.query("SELECT count(*)::int AS n FROM operation_logs WHERE agency_id = $1 AND operation_type = 'client_command'", [broker.agency_id]))[0].n;
  expect(n).toBe(1);
});

test("11: after 10 wrong tries on one phone (from any IPs) the next try is refused", async () => {
  const RateLimit = require("../../lib/rateLimit");
  const phone = h.BROKERS.broker.phone;
  for (let i = 0; i < 10; i++) await RateLimit.hit(h.pool, `login_code_try:phone:${phone}`, { limit: 10, windowSec: 900 });
  const r = await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone, code: "000000" });
  expect(r.status).toBe(429);
});

test("16: a search for area key sheikh_zayed counts under the area named 'sheikh zayed'", async () => {
  const Search = require("../../services/analyticsSearch");
  const AREA = "30000000-0000-0000-0000-0000000000aa";
  await h.query("INSERT INTO areas (id, name_key, name_en, name_ar) VALUES ($1, 'sheikh zayed', 'Sheikh Zayed', 'الشيخ زايد')", [AREA]);
  await h.query(
    `INSERT INTO search_log (agency_id, broker_id, channel, query_text, source, used_filters, total, created_at)
     VALUES ($1, $2, 'web', 'q', 'parser', $3::jsonb, 1, '2026-11-16T09:00:00Z')`,
    [h.BROKERS.broker.agency_id, h.BROKERS.broker.id, JSON.stringify({ places: [{ kind: "area", key: "sheikh_zayed" }] })]
  );
  await Search.rollThrough(h.pool, { now: new Date("2026-11-19T10:00:00Z") });
  const rows = await h.query("SELECT area_id FROM analytics_search_daily");
  expect(rows.map((r) => r.area_id)).toEqual([AREA]);
});

test("8: Team overdue counts only open call follow-ups on open leads, like the Leads overdue list", async () => {
  const Leads = require("../../services/leads");
  const Team = require("../../services/team");
  const broker = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]))[0];
  const admin = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.admin.id]))[0];
  const past = new Date(Date.now() - 3600000).toISOString();
  const mk = async (phone, name, set) => {
    const l = (await Leads.captureLead(h.pool, broker, { phones: phone, name })).lead;
    await h.query(`UPDATE leads SET follow_up_status = 'open', next_follow_up_at = $2, ${set} WHERE id = $1`, [l.id, past]);
  };
  await mk("01012300441", "Call", "follow_up_kind = 'call'");
  await mk("01012300442", "Viewing", "follow_up_kind = 'viewing'");
  await mk("01012300443", "Won", "follow_up_kind = 'call', stage = 'won'");
  const row = (await Team.teamBoard(h.pool, admin)).find((m) => m.id === broker.id);
  expect(row.overdue).toBe(1);
});

test("9: each weekly bar equals the list its range opens (whole Cairo days, no lead in two bars)", async () => {
  const Leads = require("../../services/leads");
  const { weekStart: _w } = {}; // eslint-disable-line no-unused-vars
  const broker = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]))[0];
  const ages = [0, 6, 7, 13, 14];
  for (const [i, d] of ages.entries()) {
    const l = (await Leads.captureLead(h.pool, broker, { phones: `0101230055${i}`, name: `Week ${d}` })).lead;
    await h.query("UPDATE leads SET created_at = now() - make_interval(days => $2) WHERE id = $1", [l.id, d]);
  }
  const dash = (await call("admin", "get", "/api/v1/dashboard?days=90")).body;
  for (const i of [7, 6, 5]) {
    const { from, to } = dash.weeklyRanges[i];
    const list = (await call("admin", "get", `/api/v1/leads?from=${from}&to=${to}`)).body.total;
    expect(dash.weekly[i]).toBe(list);
  }
  const lastThree = dash.weeklyRanges.slice(5).map(({ from, to }) =>
    ages.filter((d) => {
      const ymd = new Date(Date.now() - d * 86400000).toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" });
      return ymd >= from && ymd <= to;
    }).length
  );
  expect(dash.weekly.slice(5)).toEqual(lastThree);
});

test("17: two units saved at once with one new owner phone make one owner; team leads are not asked to approve renames", async () => {
  const Owners = require("../../services/unitOwners");
  const agencyId = h.BROKERS.broker.agency_id;
  await Promise.all([1, 2, 3].map(() => Owners.findOrCreate(h.pool, agencyId, { phone: "01055500111", name: "Same Owner", brokerId: h.BROKERS.broker.id })));
  expect((await h.query("SELECT count(*)::int AS n FROM unit_owners WHERE agency_id = $1", [agencyId]))[0].n).toBe(1);
  await h.query("UPDATE brokers SET role = 'team_lead' WHERE id = $1", [h.BROKERS.colleague.id]);
  const owner = (await h.query("SELECT * FROM unit_owners WHERE agency_id = $1", [agencyId]))[0];
  const asked = (await Owners.approversFor(h.pool, owner)).map((b) => b.id);
  expect(asked).toContain(h.BROKERS.admin.id);
  expect(asked).not.toContain(h.BROKERS.colleague.id);
});

test("14: 'my day' shows the late calls once, not the same number twice", async () => {
  const Leads = require("../../services/leads");
  const Answers = require("../../services/helperAnswers");
  const broker = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]))[0];
  const l = (await Leads.captureLead(h.pool, broker, { phones: "01012300331", name: "Late Call" })).lead;
  await h.query("UPDATE leads SET follow_up_status = 'open', follow_up_kind = 'call', next_follow_up_at = now() - interval '2 days' WHERE id = $1", [l.id]);
  const out = await Answers.answer(h.pool, broker, { key: "day" }, { en: true, stageLabel: (s) => s });
  expect(out.cards[0].rows.map((r) => r.count)).toEqual([1]);
});

test("15 + 19: a unit search is not read as 'client ل broker'; real assign wordings and ل-names still work", () => {
  const H = require("../../services/helperCommands");
  const now = new Date("2026-12-05T10:00:00Z");
  expect(H.readHelper("شقة للبيع في التجمع", now)).toBeNull();
  expect(H.readHelper("عين احمد لمنى", now)).toMatchObject({ kind: "helper_assign", client: "احمد", broker: "منى" });
  expect(H.readHelper("احمد لمنى", now)).toMatchObject({ kind: "helper_assign", verbless: true });
  expect(H.readHelper("عين احمد ليلى", now)).toMatchObject({ broker: "يلى", brokerWithL: "ليلى" });
});

test("19: assigning to a non-UUID broker id answers 422, not 500", async () => {
  const Leads = require("../../services/leads");
  const broker = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]))[0];
  const lead = (await Leads.captureLead(h.pool, broker, { phones: "01012300221", name: "Assign Me" })).lead;
  const res = await call("admin", "post", `/api/v1/leads/L-${String(lead.ref).padStart(4, "0")}/assign`, { brokerId: "abc", version: Number(lead.version) });
  expect(res.status).toBe(422);
});
