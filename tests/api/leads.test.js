// tests/api/leads.test.js — The app's leads: own leads only, quick actions with version checks, errors that say what is wrong.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");

jest.setTimeout(90000);

let h;
let tokens;
beforeEach(async () => {
  h = await createHarness();
  tokens = {};
});
afterAll(() => closeHarness());

async function token(who) {
  if (tokens[who]) return tokens[who];
  const b = h.BROKERS[who];
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  tokens[who] = (await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code })).body.token;
  return tokens[who];
}
const call = async (who, method, path, body) => {
  const r = request(h.app.app)[method](`/api/v1${path}`).set("Authorization", `Bearer ${await token(who)}`);
  return body ? r.send(body) : r;
};

test("leads need a sign-in", async () => {
  expect((await request(h.app.app).get("/api/v1/leads")).status).toBe(401);
});

test("add a lead, list it, open it; a colleague never sees it", async () => {
  const add = await call("broker", "post", "/leads", { phone1: "01012345678", name: "Sara Hassan", kind: "buyer", lawfulBasis: "client_request" });
  expect(add.status).toBe(201);
  expect(add.body.lead.ref).toMatch(/^L-\d{4}$/);
  const ref = add.body.lead.ref;
  const list = await call("broker", "get", "/leads");
  expect(list.body.items.map((l) => l.ref)).toContain(ref);
  expect((await call("broker", "get", `/leads/${ref}`)).body.lead.name).toBe("Sara Hassan");
  expect((await call("colleague", "get", "/leads")).body.items.map((l) => l.ref)).not.toContain(ref);
  expect((await call("colleague", "get", `/leads/${ref}`)).status).toBe(404);
  expect((await call("colleague", "post", `/leads/${ref}/note`, { text: "x" })).status).toBe(404);
});

test("an action is undone by its own lead's owner only, once", async () => {
  const { lead } = (await call("broker", "post", "/leads", { phone1: "01012345678", name: "Undo Me", kind: "buyer", lawfulBasis: "client_request" })).body;
  const done = await call("broker", "post", `/leads/${lead.ref}/contacted`, { version: lead.version });
  const path = `/leads/${lead.ref}/undo`;
  expect((await call("colleague", "post", path, { eventId: done.body.undoEventId })).status).toBe(404);
  expect((await call("broker", "post", path, { eventId: "x" })).status).toBe(404);
  expect((await call("broker", "post", path, { eventId: done.body.undoEventId })).status).toBe(200);
  expect((await call("broker", "post", path, { eventId: done.body.undoEventId })).status).toBeGreaterThanOrEqual(400);
});

test("the mobile lead form and lead detail add requests to the same lead", async () => {
  const add = await call("broker", "post", "/leads", {
    phone1: "01012345678", kind: "tenant", requestCriteria: { place: "Mivida", budget: "25000" }
  });
  expect(add.status).toBe(201);
  const path = `/leads/${add.body.lead.ref}`;
  const criteria = { requestCriteria: { type: "apartment", budget: "30000" } };
  expect((await call("colleague", "post", path + "/client-requests", criteria)).status).toBe(404);
  expect((await call("broker", "post", path + "/client-requests", criteria)).status).toBe(201);
  expect((await call("broker", "get", path + "/matches")).body.requests.map((r) => r.criteria.price_max)).toEqual([25000, 30000]);
});

test("a bad phone is refused with a clear error", async () => {
  const r = await call("broker", "post", "/leads", { phone1: "12", name: "X" });
  expect(r.status).toBe(422);
  expect(r.body.error).toBeTruthy();
});

test("called, stage, follow-up and note change the lead; a stale version gets a 409 with the latest", async () => {
  const ref = (await call("broker", "post", "/leads", { phone1: "01112345678", name: "Omar", lawfulBasis: "client_request" })).body.lead.ref;
  const called = await call("broker", "post", `/leads/${ref}/contacted`, {});
  expect(called.status).toBe(200);
  const v = called.body.lead.version;
  const stage = await call("broker", "post", `/leads/${ref}/stage`, { stage: "interested", version: v });
  expect(stage.body.lead.stage).toBe("interested");
  const stale = await call("broker", "post", `/leads/${ref}/stage`, { stage: "viewing", version: v });
  expect(stale.status).toBe(409);
  expect(stale.body.lead.stage).toBe("interested");
  expect((await call("broker", "post", `/leads/${ref}/stage`, { stage: "lost" })).status).toBe(422);
  const at = new Date(Date.now() + 3600 * 1000).toISOString();
  const fu = await call("broker", "post", `/leads/${ref}/follow-up`, { at, kind: "call" });
  expect(fu.body).toMatchObject({ lead: { followUpKind: "call" } }); // a showing is booked, never a follow-up kind
  expect((await call("broker", "post", `/leads/${ref}/follow-up`, { at: new Date(Date.now() - 3600 * 1000).toISOString() })).status).toBe(422);
  expect((await call("broker", "post", `/leads/${ref}/note`, { text: "  " })).status).toBe(422);
  expect((await call("broker", "post", `/leads/${ref}/note`, { text: "Wants 3 bedrooms" })).status).toBe(200);
  const t = await call("broker", "get", `/leads/${ref}`);
  expect(t.body.timeline.length).toBeGreaterThan(2);
});

test("extract reads a pasted message into a lead form and never saves", async () => {
  const r = await call("broker", "post", "/leads/extract", { message: "عايز شقة في التجمع 01012345678" });
  expect(r.status).toBe(200);
  expect(r.body.phones).toContain("01012345678");
  // The AI is down in this harness: the answer says so and does not invent a client type.
  expect(r.body).toMatchObject({ aiFailed: true, kind: null });
  expect((await call("broker", "get", "/leads")).body.total).toBe(0);
  expect((await call("broker", "post", "/leads/extract", {})).status).toBe(400);
});

test("merge and erase are for managers; erase needs the last 4 digits; draft and send answer", async () => {
  const a = (await call("broker", "post", "/leads", { phone1: "01012345678", name: "Sara", kind: "buyer", lawfulBasis: "client_request" })).body.lead;
  const b = (await call("broker", "post", "/leads", { phone1: "01099887766", name: "Sara H", kind: "buyer", lawfulBasis: "client_request" })).body.lead;
  expect((await call("broker", "post", `/leads/${a.ref}/merge`, { other: b.ref, confirm: "x" })).status).toBe(403);
  expect((await call("broker", "post", `/leads/${a.ref}/erase`, { confirm: "5678" })).status).toBe(403);
  expect((await call("broker", "post", `/leads/${a.ref}/send`, { code: "NOPE" })).status).toBe(422);
  await h.seedBroker("manager");
  expect((await call("manager", "post", `/leads/${a.ref}/erase`, { confirm: "0000" })).status).toBe(422);
  expect((await call("manager", "post", `/leads/${b.ref}/erase`, { confirm: "7766" })).status).toBe(200);
  expect((await call("manager", "get", `/leads/${b.ref}`)).status).toBe(404);
});

test("lead counts can be limited to one broker (managers)", async () => {
  await call("broker", "post", "/leads", { phone1: "01012345678", name: "Sara", kind: "buyer", lawfulBasis: "client_request" });
  const all = await call("broker", "get", "/leads/counts");
  expect(all.body.counts.all).toBe(1);
  await h.seedBroker("manager");
  const other = await call("manager", "get", `/leads/counts?broker=${h.BROKERS.colleague.id}`);
  expect(other.body.counts.all).toBe(0);
});
test("latest assignment filters counts and list to the same Cairo calendar month", async () => {
  const older = (await call("broker", "post", "/leads", { phone1: "01012345678", name: "Prior assignment" })).body.lead;
  await call("broker", "post", "/leads", { phone1: "01112345678", name: "Current assignment" });
  await h.pool.query(
    "UPDATE leads SET assigned_at = ((date_trunc('month', now() AT TIME ZONE 'Africa/Cairo') - interval '1 day') AT TIME ZONE 'Africa/Cairo') WHERE agency_id = $1 AND ref = $2",
    [h.BROKERS.broker.agency_id, Number(older.ref.slice(2))]
  );
  const listing = await call("broker", "get", "/leads?assigned=last");
  const counts = await call("broker", "get", "/leads/counts?assigned=last");
  expect(listing.body.items.map((lead) => lead.ref)).toEqual([older.ref]);
  expect(counts.body.counts.all).toBe(listing.body.total);
  expect(counts.body.counts.new).toBe(1);
  expect((await call("colleague", "get", "/leads?assigned=last")).body.total).toBe(0);
});

test("confirmed stage and note update atomically and a retry cannot append the note twice", async () => {
  const lead = (await call("broker", "post", "/leads", { phone1: "01112345678", name: "Previewed lead" })).body.lead;
  const url = `/leads/${lead.ref}/update`;
  const change = { version: lead.version, stage: "viewing", note: "Confirmed note" };
  expect((await call("colleague", "post", url, change)).status).toBe(404);
  expect((await call("broker", "post", url, { ...change, stage: "lost" })).status).toBe(422);
  expect((await call("broker", "get", `/leads/${lead.ref}`)).body.lead.stage).toBe("new");
  expect((await call("broker", "post", url, change)).body.lead.stage).toBe("viewing");
  expect((await call("broker", "post", url, change)).status).toBe(409);
  const details = (await call("broker", "get", `/leads/${lead.ref}`)).body;
  expect(details.timeline.filter((event) => event.text === change.note)).toHaveLength(1);
});

test("uncontacted, pending late first response, and overdue follow-up remain distinct queues", async () => {
  const created = await call("broker", "post", "/leads", { phone1: "01012345678", name: "Queue fixture" });
  const ref = created.body.lead.ref;
  expect((await call("broker", "get", "/leads?queue=uncontacted")).body.total).toBe(1);
  expect((await call("broker", "get", "/leads?queue=late-response")).body.total).toBe(0);
  await h.pool.query("UPDATE leads SET response_due_at = now() - interval '1 minute' WHERE agency_id = $1", [h.BROKERS.broker.agency_id]);
  expect((await call("broker", "get", "/leads/counts?queue=late-response")).body.counts.all).toBe(1);
  expect((await call("broker", "get", "/leads?queue=late-response")).body.items[0].ref).toBe(ref);
  expect((await call("broker", "get", "/leads?queue=overdue")).body.total).toBe(0);
  expect((await call("colleague", "get", "/leads?queue=late-response")).body.total).toBe(0);
});

test("matching uses a visible lead's saved requests and does not expose another broker's lead", async () => {
  const lead = (await call("broker", "post", "/leads", { phone1: "01012345678", name: "Matching fixture" })).body.lead;
  const actor = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]))[0];
  await h.insertListing({ code: "MATCH-01", property_type: "apartment" });
  const service = require("../../services/leadRequests");
  expect((await service.saveRequest(h.pool, actor, lead.ref, { property_types: ["apartment"] })).ok).toBe(true);
  const matches = await call("broker", "get", `/leads/${lead.ref}/matches`);
  expect(matches.status).toBe(200);
  expect(matches.body.requests[0].items).toEqual([expect.objectContaining({ code: "MATCH-01" })]);
  const requestId = matches.body.requests[0].id;
  const adjusted = await call("broker", "get", `/leads/${lead.ref}/matches?requestId=${requestId}&price_max=1000`);
  expect(adjusted.status).toBe(200);
  expect(adjusted.body.requests[0].criteria.price_max).toBe(1000);
  expect(adjusted.body.requests[0].items).toEqual([]);
  expect((await call("broker", "get", `/leads/${lead.ref}/matches`)).body.requests[0].criteria.price_max).toBeNull();
  expect((await call("colleague", "get", `/leads/${lead.ref}/matches`)).status).toBe(404);
  const reverse = await call("broker", "get", "/units/MATCH-01/matching-leads");
  expect(reverse.status).toBe(200);
  expect(reverse.body.items).toEqual([expect.objectContaining({ ref: lead.ref })]);
  const another = await call("colleague", "get", "/units/MATCH-01/matching-leads");
  expect(another.body.items).toEqual([]);
  expect((await call("rival", "get", "/units/MATCH-01/matching-leads")).status).toBe(404);
});

test("follow-up completion is versioned and removes the lead from its follow-up queue", async () => {
  const lead = (await call("broker", "post", "/leads", { phone1: "01112345678", name: "Follow-up fixture" })).body.lead;
  const path = `/leads/${lead.ref}/follow-up`;
  const scheduled = await call("broker", "post", path, { at: new Date(Date.now() + 3600000).toISOString(), kind: "call" });
  expect(scheduled.status).toBe(200);
  expect((await call("broker", "post", path + "/complete", { version: lead.version })).status).toBe(409);
  const completed = await call("broker", "post", path + "/complete", { version: scheduled.body.lead.version });
  expect(completed.status).toBe(200);
  expect(completed.body.lead.followUpKind).toBeNull();
});

test("the missing-photo unit list uses the same filter for rows and status counts", async () => {
  const withImage = await h.insertListing({ code: "QA-WITH" });
  await h.insertListing({ code: "QA-WITHOUT" });
  await h.pool.query("INSERT INTO listing_images (agency_id, listing_id, url, position) VALUES ($1, $2, $3, 0)",
    [withImage.agency_id, withImage.id, "fixture/photo.jpg"]);
  const result = await call("broker", "get", "/units?missingPhotos=true");
  expect(result.status).toBe(200);
  expect(result.body.items.map((unit) => unit.code)).toEqual(["QA-WITHOUT"]);
  expect(result.body.counts.active).toBe(1);
});

test("sent offers filter on the selected lead, even when two leads share a name", async () => {
  await h.insertListing({ code: "OFFER-A" });
  await h.insertListing({ code: "OFFER-B" });
  const a = (await call("broker", "post", "/leads", { phone1: "01012345678", name: "Sara" })).body.lead;
  const b = (await call("broker", "post", "/leads", { phone1: "01112345678", name: "Sara" })).body.lead;
  expect((await call("broker", "post", `/leads/${a.ref}/send`, { code: "OFFER-A" })).status).toBe(200);
  expect((await call("broker", "post", `/leads/${b.ref}/send`, { code: "OFFER-B" })).status).toBe(200);
  const selected = await call("broker", "get", `/opened-links?leadRef=${b.ref}`);
  expect(selected.body.rows.map((row) => row.unit_code)).toEqual(["OFFER-B"]);
  expect((await call("colleague", "get", `/opened-links?leadRef=${b.ref}`)).status).toBe(404);
});

test("waiting-over-1h queue returns assigned new leads uncontacted for over an hour within scope", async () => {
  const twoHoursAgo = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
  const tenMinAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const oldLead = (await call("broker", "post", "/leads", { phone1: "01022223333", name: "Waiting 2h" })).body.lead;
  const freshLead = (await call("broker", "post", "/leads", { phone1: "01022224444", name: "Fresh 10m" })).body.lead;
  await h.query("UPDATE leads SET created_at = $2 WHERE agency_id = $1 AND ref = $3", [h.AGENCY_A, twoHoursAgo, Number(oldLead.ref.replace(/\D/g, ""))]);
  await h.query("UPDATE leads SET created_at = $2 WHERE agency_id = $1 AND ref = $3", [h.AGENCY_A, tenMinAgo, Number(freshLead.ref.replace(/\D/g, ""))]);

  const own = await call("broker", "get", "/leads?queue=waiting-over-1h");
  expect(own.status).toBe(200);
  expect(own.body.items.map((x) => x.ref)).toEqual([oldLead.ref]);

  const admin = await call("admin", "get", "/leads?queue=waiting-over-1h");
  expect(admin.status).toBe(200);
  expect(admin.body.items.map((x) => x.ref)).toEqual([oldLead.ref]);

  const colleague = await call("colleague", "get", "/leads?queue=waiting-over-1h");
  expect(colleague.body.items).toEqual([]);
});

test("manual lead nudge notifies assigned broker, enforces team scope and 2h cooldown", async () => {
  const lead = (await call("broker", "post", "/leads", { phone1: "01077771111", name: "Nudge Me" })).body.lead;
  expect((await call("broker", "post", `/leads/${lead.ref}/nudge`)).status).toBe(403);
  expect((await call("colleague", "post", `/leads/${lead.ref}/nudge`)).status).toBe(403);

  await h.query("UPDATE brokers SET role = 'team_lead' WHERE id = $1", [h.BROKERS.colleague.id]);
  expect((await call("colleague", "post", `/leads/${lead.ref}/nudge`)).status).toBe(404);

  const notifySpy = jest.spyOn(require("../../lib/notifications"), "notifyBroker");
  const mgrRes = await call("admin", "post", `/leads/${lead.ref}/nudge`);
  expect(mgrRes.status).toBe(200);
  expect(mgrRes.body).toEqual({ ok: true });
  const nudgeCall = notifySpy.mock.calls.find(([, , opts]) => String(opts?.dedupeKey || "").startsWith("lead_nudge:"));
  notifySpy.mockRestore();
  expect(nudgeCall[2].buttons).toBeUndefined();
  const notes = await h.query("SELECT * FROM notifications WHERE broker_id = $1 AND dedupe_key LIKE 'lead_nudge:%'", [h.BROKERS.broker.id]);
  expect(notes).toHaveLength(1);

  const repeat = await call("admin", "post", `/leads/${lead.ref}/nudge`);
  expect(repeat.status).toBe(429);
  expect(repeat.body.error).toBe("too_many");

  const unassigned = (await call("admin", "post", "/leads", { phone1: "01077772222", name: "No Broker", assignTo: null })).body.lead;
  expect((await call("admin", "post", `/leads/${unassigned.ref}/nudge`)).status).toBe(422);
});

test("nobody is asked to update themselves: own lead and own broker row are refused", async () => {
  const mine = (await call("admin", "post", "/leads", { phone1: "01077772222", name: "My Own" })).body.lead;
  await h.query("UPDATE leads SET assigned_broker_id = $1 WHERE ref = $2", [h.BROKERS.admin.id, Number(mine.ref.slice(2))]);
  expect((await call("admin", "post", `/leads/${mine.ref}/nudge`)).status).toBe(422);
  expect((await call("admin", "post", `/brokers/${h.BROKERS.admin.id}/nudge`)).status).toBe(422);
});

test("bulk actions: distribute unassigned spreads leads evenly, nudge-overdue pings each overdue broker once", async () => {
  expect((await call("broker", "post", "/leads/distribute-unassigned")).status).toBe(403);
  expect((await call("broker", "post", "/leads/nudge-overdue")).status).toBe(403);

  for (const p of ["01066660001", "01066660002", "01066660003", "01066660004"]) {
    await call("admin", "post", "/leads", { phone1: p, name: "Pool", assignTo: null });
  }
  const dist = await call("admin", "post", "/leads/distribute-unassigned");
  expect(dist.status).toBe(200);
  expect(dist.body.assigned).toBe(4);
  const counts = await h.query("SELECT assigned_broker_id, count(*)::int AS n FROM leads WHERE agency_id = $1 AND assigned_broker_id IS NOT NULL GROUP BY 1", [h.AGENCY_A]);
  const ns = counts.map((r) => r.n);
  expect(Math.max(...ns) - Math.min(...ns)).toBeLessThanOrEqual(1);
  expect((await call("admin", "post", "/leads/distribute-unassigned")).body.assigned).toBe(0);

  await h.query("UPDATE leads SET follow_up_status = 'open', next_follow_up_at = now() - interval '1 day' WHERE agency_id = $1", [h.AGENCY_A]);
  const brokers = new Set(counts.map((r) => r.assigned_broker_id));
  const nudge = await call("admin", "post", "/leads/nudge-overdue");
  expect(nudge.status).toBe(200);
  expect(nudge.body).toEqual({ nudged: brokers.size, skipped: 0, totalBrokers: brokers.size, capped: false });
  // Cooldown: a second press inside 2h nudges nobody.
  expect((await call("admin", "post", "/leads/nudge-overdue")).body.nudged).toBe(0);
});

test("broker nudge: manager or the broker's team lead only, 204, counts in the message without names, 1 per broker per 2h, 404 outside scope", async () => {
  const brokerId = h.BROKERS.broker.id;
  const lead = (await call("broker", "post", "/leads", { phone1: "01077773333", name: "Secret Client" })).body.lead;
  await h.query("UPDATE leads SET created_at = now() - interval '3 hours' WHERE ref = $1 AND agency_id = $2", [Number(lead.ref.replace(/[^0-9]/g, "")), h.AGENCY_A]);
  expect((await call("broker", "post", `/brokers/${brokerId}/nudge`)).status).toBe(403);
  expect((await request(h.app.app).post(`/api/v1/brokers/${brokerId}/nudge`)).status).toBe(401);
  expect((await call("admin", "post", "/brokers/00000000-0000-4000-8000-000000000000/nudge")).status).toBe(404);
  expect((await call("admin", "post", "/brokers/nope/nudge")).status).toBe(404);

  // A team lead of another team cannot reach the broker; the broker's own team lead can.
  await h.query("UPDATE brokers SET role = 'team_lead' WHERE id = $1", [h.BROKERS.colleague.id]);
  expect((await call("colleague", "post", `/brokers/${brokerId}/nudge`)).status).toBe(404);
  await h.query("UPDATE brokers SET team_lead_id = $1 WHERE id = $2", [h.BROKERS.colleague.id, brokerId]);

  const logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
  const ok = await call("colleague", "post", `/brokers/${brokerId}/nudge`);
  logSpy.mockRestore();
  expect(ok.status).toBe(204);
  const [note] = await h.query("SELECT title, body FROM notifications WHERE broker_id = $1 AND dedupe_key LIKE 'broker_nudge:%'", [brokerId]);
  expect(note.body).toMatch(/1/);
  expect(note.body + note.title).not.toContain("Secret Client");
  const ops = await h.query("SELECT metadata FROM operation_logs WHERE operation_type = 'broker_nudge'");
  expect(JSON.stringify(ops)).not.toContain("Secret Client");

  const again = await call("admin", "post", `/brokers/${brokerId}/nudge`);
  expect(again.status).toBe(429);
  expect(again.body).toMatchObject({ error: "rate_limited" });
});

test("manager can filter waiting-over-1h, uncontacted, and overdue leads by team parameter", async () => {
  const twoHoursAgo = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
  await h.query("UPDATE brokers SET role = 'team_lead' WHERE id = $1", [h.BROKERS.colleague.id]);
  await h.query("UPDATE brokers SET team_lead_id = $1 WHERE id = $2", [h.BROKERS.colleague.id, h.BROKERS.broker.id]);

  const teamLeadLead = (await call("colleague", "post", "/leads", { phone1: "01033331111", name: "Team Old" })).body.lead;
  const outsiderLead = (await call("admin", "post", "/leads", { phone1: "01033332222", name: "Outside Team" })).body.lead;

  await h.query("UPDATE leads SET created_at = $2 WHERE agency_id = $1 AND ref IN ($3, $4)", [
    h.AGENCY_A, twoHoursAgo,
    Number(teamLeadLead.ref.replace(/\D/g, "")),
    Number(outsiderLead.ref.replace(/\D/g, ""))
  ]);

  const res = await call("admin", "get", `/leads?queue=waiting-over-1h&team=${h.BROKERS.colleague.id}`);
  expect(res.status).toBe(200);
  expect(res.body.items.map((x) => x.ref)).toEqual([teamLeadLead.ref]);

  const uncontacted = await call("admin", "get", `/leads?queue=uncontacted&team=${h.BROKERS.colleague.id}`);
  expect(uncontacted.status).toBe(200);
  expect(uncontacted.body.items.some((x) => x.ref === teamLeadLead.ref)).toBe(true);
  expect(uncontacted.body.items.some((x) => x.ref === outsiderLead.ref)).toBe(false);
});

test("the app's lead create passes assignTo through for a manager, refuses a non-UUID, and a broker's assignTo is ignored", async () => {
  const created = await call("admin", "post", "/leads", { phone1: "01088880001", name: "Assigned By App", assignTo: h.BROKERS.colleague.id });
  expect(created.status).toBe(201);
  expect(created.body.lead.assigneeId).toBe(h.BROKERS.colleague.id);
  expect((await call("admin", "post", "/leads", { phone1: "01088880002", name: "Bad Id", assignTo: "not-a-uuid" })).status).toBe(422);
  const byBroker = await call("broker", "post", "/leads", { phone1: "01088880003", name: "Broker Own", assignTo: h.BROKERS.colleague.id });
  expect(byBroker.status).toBe(201);
  expect(byBroker.body.lead.assigneeId).toBe(h.BROKERS.broker.id);
});

test("a dashboard period (days or from/to) limits the list and tab counts to leads created in that window", async () => {
  const old = (await call("broker", "post", "/leads", { phone1: "01033335555", name: "Old lead" })).body.lead;
  await call("broker", "post", "/leads", { phone1: "01033336666", name: "New lead" });
  const fortyDaysAgo = new Date(Date.now() - 40 * 86400 * 1000).toISOString();
  await h.query("UPDATE leads SET created_at = $2 WHERE agency_id = $1 AND ref = $3", [h.AGENCY_A, fortyDaysAgo, Number(old.ref.replace(/\D/g, ""))]);

  expect((await call("broker", "get", "/leads")).body.total).toBe(2);
  const last30 = await call("broker", "get", "/leads?days=30");
  expect(last30.body.total).toBe(1);
  expect(last30.body.items[0].name).toBe("New lead");
  expect((await call("broker", "get", "/leads/counts?days=30")).body.counts.all).toBe(1);
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(new Date(fortyDaysAgo));
  expect((await call("broker", "get", `/leads?from=${day}&to=${day}`)).body.items.map((l) => l.name)).toEqual(["Old lead"]);
});

test("a client's data export (agency owner only, as base64 zip) and the viewing calendar file", async () => {
  const add = await call("broker", "post", "/leads", { phone1: "01012345678", name: "Sara Hassan", kind: "buyer", lawfulBasis: "client_request" });
  const ref = add.body.lead.ref;
  await h.seedBroker("owner");
  expect((await call("broker", "get", `/leads/${ref}/export`)).status).toBe(403);
  expect((await call("admin", "get", `/leads/${ref}/export`)).status).toBe(403);
  const ex = await call("owner", "get", `/leads/${ref}/export`);
  expect(ex.status).toBe(200);
  expect(ex.body.mime).toBe("application/zip");
  expect(ex.body.filename).toMatch(/\.zip$/);
  expect(Buffer.from(ex.body.base64, "base64").subarray(0, 2).toString()).toBe("PK");
  expect((await call("owner", "get", "/leads/L-9999/export")).status).toBe(404);

  expect((await call("broker", "get", `/leads/${ref}/viewing.ics`)).status).toBe(404);
  const at = new Date(Date.now() + 2 * 86400000).toISOString();
  expect((await call("broker", "post", `/leads/${ref}/viewing`, { at })).status).toBeLessThan(300);
  const ics = await call("broker", "get", `/leads/${ref}/viewing.ics`);
  expect(ics.status).toBe(200);
  expect(ics.body.text).toContain("BEGIN:VCALENDAR");
  expect((await call("colleague", "get", `/leads/${ref}/viewing.ics`)).status).toBe(404);
});

test("adding a number that is already a lead keeps the new notes as a note on that lead", async () => {
  const first = await call("broker", "post", "/leads", { phone1: "01012349999", name: "Mona", kind: "buyer", lawfulBasis: "client_request", notes: "first notes" });
  const again = await call("broker", "post", "/leads", { phone1: "01012349999", name: "Mona B", kind: "buyer", lawfulBasis: "client_request", notes: "wants 3BR in Zayed, budget 6M" });
  expect(again.body.outcome).toBe("merged");
  const rows = await h.query("SELECT data->>'text' AS t FROM lead_events WHERE lead_id = (SELECT id FROM leads WHERE ref = $1 AND agency_id = $2) AND kind = 'note'", [Number(first.body.lead.ref.slice(2)), h.AGENCY_A]);
  expect(rows.map((r) => r.t)).toContain("wants 3BR in Zayed, budget 6M");
});

test("a client who asked to be erased can be saved again only with allowErased", async () => {
  await h.seedBroker("manager");
  const a = (await call("broker", "post", "/leads", { phone1: "01012345678", name: "Sara", kind: "buyer", lawfulBasis: "client_request" })).body.lead;
  expect((await call("manager", "post", `/leads/${a.ref}/erase`, { confirm: "5678" })).status).toBe(200);
  const again = { phone1: "01012345678", name: "Sara", kind: "buyer", lawfulBasis: "client_request" };
  expect((await call("broker", "post", "/leads", again)).body.error).toBe("erased_before");
  expect((await call("broker", "post", "/leads", { ...again, allowErased: true })).status).toBe(201);
});

test("paste retains a second phone the extractor missed without duplicating the first", async () => {
  require("../harness/fake-ai").respond(() => ({ phones: ["01012345678"], name: "Sara", kind: "buyer" }));
  const r = await call("broker", "post", "/leads/extract", { message: "Sara 01012345678 / 01112345678" });
  expect(r.status).toBe(200);
  expect(r.body.aiFailed).toBeUndefined();
  expect(r.body.phones).toEqual(["01012345678", "01112345678"]);
});

test("a closed follow-up is no longer the lead's next step", async () => {
  const ref = (await call("broker", "post", "/leads", { phone1: "01112340009", name: "Closed Step", lawfulBasis: "client_request" })).body.lead.ref;
  const set = await call("broker", "post", `/leads/${ref}/follow-up`, { at: new Date(Date.now() + 3600 * 1000).toISOString(), kind: "call" });
  expect(set.body.lead.nextFollowUpAt).toBeTruthy();
  const done = await call("broker", "post", `/leads/${ref}/follow-up/complete`, { version: set.body.lead.version });
  expect(done.body.lead.nextFollowUpAt).toBeNull();
});

test("completing with a result saves both or neither, so a retry never writes the note twice", async () => {
  const ref = (await call("broker", "post", "/leads", { phone1: "01112340012", name: "Came Once", lawfulBasis: "client_request" })).body.lead.ref;
  const set = await call("broker", "post", `/leads/${ref}/follow-up`, { at: new Date(Date.now() + 3600 * 1000).toISOString(), kind: "call" });
  const body = { version: set.body.lead.version, note: "Came to the showing" };
  const done = await call("broker", "post", `/leads/${ref}/follow-up/complete`, body);
  expect(done.status).toBe(200);
  expect(done.body.lead.nextFollowUpAt).toBeNull();
  expect((await call("broker", "post", `/leads/${ref}/follow-up/complete`, body)).status).toBe(409);
  expect((await call("broker", "post", `/leads/${ref}/follow-up/complete`, { ...body, version: done.body.lead.version })).status).toBe(422);
  const [{ n }] = await h.query("SELECT count(*)::int AS n FROM lead_events e JOIN leads l ON l.id = e.lead_id WHERE e.kind = 'note' AND l.name = 'Came Once'");
  expect(n).toBe(1);
});

test("a past booked showing closes even when the open follow-up is a call, which stays", async () => {
  const ref = (await call("broker", "post", "/leads", { phone1: "01112340013", name: "Booked Then Call", lawfulBasis: "client_request" })).body.lead.ref;
  const at = new Date(Date.now() + 3600 * 1000).toISOString();
  const set = await call("broker", "post", `/leads/${ref}/follow-up`, { at, kind: "call" });
  const body = { version: set.body.lead.version, note: "Came to the showing", showing: true };
  expect((await call("broker", "post", `/leads/${ref}/follow-up/complete`, body)).status).toBe(422);
  await h.query("INSERT INTO viewings (agency_id, lead_id, broker_id, starts_at, status, created_at, token_hash) SELECT agency_id, id, assigned_broker_id, now() - interval '1 day', 'confirmed', now() - interval '2 days', 'past-showing' FROM leads WHERE name = 'Booked Then Call'");
  const done = await call("admin", "post", `/leads/${ref}/follow-up/complete`, body);
  expect(done.status).toBe(200);
  expect(done.body.lead.nextFollowUpAt).toBe(set.body.lead.nextFollowUpAt);
  expect((await call("broker", "post", `/leads/${ref}/follow-up/complete`, { ...body, version: done.body.lead.version })).body).toMatchObject({ error: "showing_recorded" });
  // Recorded by a manager, counted for the lead's broker.
  const [{ ok }] = await h.query("SELECT (e.data->>'credit')::uuid = l.assigned_broker_id AND e.broker_id <> l.assigned_broker_id AS ok FROM lead_events e JOIN leads l ON l.id = e.lead_id WHERE e.kind = 'follow_up_done' AND l.name = 'Booked Then Call'");
  expect(ok).toBe(true);
});

test("a no-show closes the showing but counts as neither a showing nor a call", async () => {
  const ref = (await call("broker", "post", "/leads", { phone1: "01112340014", name: "Never Came", lawfulBasis: "client_request" })).body.lead.ref;
  const set = await call("broker", "post", `/leads/${ref}/follow-up`, { at: new Date(Date.now() + 3600 * 1000).toISOString(), kind: "call" });
  await h.query("INSERT INTO viewings (agency_id, lead_id, broker_id, starts_at, status, created_at, token_hash) SELECT agency_id, id, assigned_broker_id, now() - interval '1 day', 'confirmed', now() - interval '2 days', 'no-show' FROM leads WHERE name = 'Never Came'");
  const [{ agency, broker }] = await h.query("SELECT agency_id AS agency, assigned_broker_id AS broker FROM leads WHERE name = 'Never Came'");
  const counted = async () => (await require("../../services/dashboards").brokerActivity(h.pool, agency, { since: new Date(Date.now() - 86400000), until: new Date(Date.now() + 60000) })).find((b) => b.id === broker);
  const before = await counted();
  const done = await call("broker", "post", `/leads/${ref}/follow-up/complete`, { version: set.body.lead.version, showing: true, came: false });
  expect(done.status).toBe(200);
  const after = await counted();
  expect([after.viewings, after.calls]).toEqual([before.viewings, before.calls]);
  const card = await call("broker", "get", `/leads/${ref}`);
  expect(card.body.timeline.map((e) => e.explanation)).toContain("العميل مجاش المعاينة");
});

test("Postpone a day moves the open follow-up one day on, the same service as the website's button", async () => {
  const ref = (await call("broker", "post", "/leads", { phone1: "01112340011", name: "Later Please", lawfulBasis: "client_request" })).body.lead.ref;
  const at = new Date(Date.now() + 3600 * 1000).toISOString();
  const set = await call("broker", "post", `/leads/${ref}/follow-up`, { at, kind: "call" });
  const moved = await call("broker", "post", `/leads/${ref}/follow-up/postpone`, { version: set.body.lead.version });
  expect(moved.status).toBe(200);
  expect(new Date(moved.body.lead.nextFollowUpAt).getTime() - new Date(set.body.lead.nextFollowUpAt).getTime()).toBe(86400000);
  // Nothing open: the server's sentence, as on the website.
  await call("broker", "post", `/leads/${ref}/follow-up/complete`, { version: moved.body.lead.version });
  const none = await call("broker", "post", `/leads/${ref}/follow-up/postpone`, {});
  expect(none.status).toBe(422);
  expect(none.body).toMatchObject({ error: "no_open_follow_up" });
  expect(none.body.message).toBeTruthy();
});

test("a lead tried with no answer stays new and still shows as stuck after two quiet weeks", async () => {
  const ref = (await call("broker", "post", "/leads", { phone1: "01112340010", name: "Quiet Tried", lawfulBasis: "client_request" })).body.lead.ref;
  const lead = (await call("broker", "get", `/leads/${ref}`)).body.lead;
  const tried = await call("broker", "post", `/leads/${ref}/contacted`, { version: lead.version, outcome: "no_answer" });
  expect(tried.body.lead.stage).toBe("new");
  await h.pool.query("UPDATE leads SET last_activity_at = now() - interval '20 days' WHERE name = 'Quiet Tried'");
  const stuck = await call("broker", "get", "/leads?queue=stuck");
  expect(JSON.stringify(stuck.body)).toContain("Quiet Tried");
});

test("each match says why it fits, on the app and the website", async () => {
  await h.insertListing({ code: "WHY-1", market: "resale", compound: "Mivida", property_type: "apartment", listing_type: "sale", price_value: 5000000 });
  const add = await call("broker", "post", "/leads", { phone1: "01012345679", kind: "buyer", requestCriteria: { type: "apartment", budget: "900000000" } });
  const { requests } = (await call("broker", "get", `/leads/${add.body.lead.ref}/matches`)).body;
  const items = requests.flatMap((r) => r.items);
  expect(items.length).toBeGreaterThan(0);
  expect(items[0].reasons.map((r) => r.key)).toEqual(expect.arrayContaining(["price", "type"]));
  const { agent } = await require("../harness/web").signIn(h, "broker");
  const page = await agent.get(`/app/leads/${add.body.lead.ref.replace(/\D/g, "").replace(/^0+/, "")}`).expect(200);
  expect(page.text).toContain('data-reason="yes"');
});
