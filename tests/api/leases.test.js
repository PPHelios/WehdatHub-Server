// tests/api/leases.test.js — The app's leases: the list (own / all), marking one handled, Today's soon list, reminders to managers too.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const Leases = require("../../services/leases");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
});

test("a stored date keeps its day in any server timezone", () => {
  expect(require("../../domain/leases").ymd(new Date(2026, 0, 31))).toBe("2026-01-31");
});

test("lease filters use Cairo days and clamp month ends", async () => {
  const broker = h.BROKERS.broker;
  const actor = { id: broker.id, agency_id: broker.agency_id, role: "broker" };
  for (const [code, start] of [["ENDS-TODAY", "2026-01-31"], ["ENDED", "2026-01-27"], ["ENDS-IN-90", "2026-04-29"], ["ENDS-IN-91", "2026-04-30"]]) {
    await h.insertListing({ code, listing_type: "rent", broker_id: broker.id });
    await h.query("INSERT INTO leases (agency_id, listing_id, broker_id, start_date, months) SELECT agency_id, id, broker_id, $2, 1 FROM listings WHERE code = $1 AND agency_id = $3", [code, start, broker.agency_id]);
  }
  const now = new Date("2026-02-27T22:30:00Z");
  expect(await Leases.summary(h.pool, actor, now, "me")).toEqual({ expiredLeases: 1, leasesSoon: 2, nearestLeaseDays: 0, unassignedLeases: 0 });
  expect((await Leases.list(h.pool, actor, { soon: true, now })).map((lease) => [lease.code, lease.daysLeft])).toEqual([["ENDS-TODAY", 0], ["ENDS-IN-90", 90]]);
  expect((await Leases.list(h.pool, actor, { expired: true, now })).map((lease) => lease.code)).toEqual(["ENDED"]);
});
afterAll(() => closeHarness());

async function login(who) {
  await h.seedBroker(who);
  const b = h.BROKERS[who];
  const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
  const res = await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone, code });
  return { Authorization: `Bearer ${res.body.token}` };
}

test("list, today, handled, and reminders reach the broker and the managers", async () => {
  const owner = await login("owner");
  const broker = await login("broker");
  await h.insertListing({ code: "RENT-9", listing_type: "rent", broker_id: h.BROKERS.broker.id });
  const start = new Date(Date.now() - 320 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  const saved = await request(h.app.app).post("/api/v1/units/RENT-9/lease").set(broker).send({ startDate: start, months: 12, tenantName: "Omar", tenantPhone: "01005556667" });
  expect(saved.status).toBe(200);

  const mine = await request(h.app.app).get("/api/v1/leases").set(broker);
  expect(mine.body.items.map((r) => r.code)).toEqual(["RENT-9"]);
  const all = await request(h.app.app).get("/api/v1/leases?soon=1").set(owner);
  expect(all.body.items).toHaveLength(1);
  const today = await request(h.app.app).get("/api/v1/today").set(broker);
  expect(today.body.leases.map((r) => r.code)).toEqual(["RENT-9"]);

  const out = await Leases.remindDue(h.pool);
  expect(out.sent).toBeGreaterThanOrEqual(1);

  const bad = await request(h.app.app).post("/api/v1/units/RENT-9/lease/done").set(broker).send({ kind: "nope" });
  expect(bad.status).toBe(422);
  const ok = await request(h.app.app).post("/api/v1/units/RENT-9/lease/done").set(broker).send({ kind: "renewed" });
  expect(ok.status).toBe(200);
  expect((await request(h.app.app).get("/api/v1/leases?soon=1").set(broker)).body.items).toEqual([]);
  expect((await request(h.app.app).get("/api/v1/leases").set(broker)).body.items[0].done).toBe(true);
});

test("lease pages keep a stable order for tied end dates and preserve legacy listing", async () => {
  const headers = await login("broker");
  await h.query(`WITH added AS (
    INSERT INTO listings (agency_id, broker_id, code, title, listing_type, property_type)
    SELECT $1, $2, 'LEASE-PAGE-' || n, 'Rental', 'rent', 'apartment' FROM generate_series(1, 51) n RETURNING id, agency_id, broker_id
  ) INSERT INTO leases (agency_id, listing_id, broker_id, start_date, months)
  SELECT agency_id, id, broker_id, CURRENT_DATE, 12 FROM added`, [h.AGENCY_A, h.BROKERS.broker.id]);
  const get = (suffix = "") => request(h.app.app).get(`/api/v1/leases${suffix}`).set(headers);
  const first = await get("?offset=0");
  const last = await get("?offset=50");
  const legacy = await get();
  expect(first.body.items).toHaveLength(50);
  expect(first.body.nextOffset).toBe(50);
  expect(last.body.items).toHaveLength(1);
  expect(last.body.nextOffset).toBeNull();
  expect([...first.body.items, ...last.body.items]).toEqual(legacy.body.items);
  expect((await get("?offset=-1")).status).toBe(400);
});

test("lease extension and dismissal validate ownership, dates and notes", async () => {
  const broker = await login("broker");
  const owner = await login("owner");
  const b = h.BROKERS.broker;
  await h.insertListing({ code: "RENEW-1", listing_type: "rent", broker_id: b.id });
  await h.query(`INSERT INTO leases (agency_id, listing_id, broker_id, start_date, months, rent, increase_pct, reminded)
    SELECT agency_id, id, broker_id, '2026-01-31', 1, 12000, 10, ARRAY['end60'] FROM listings WHERE code = 'RENEW-1' AND agency_id = $1`, [b.agency_id]);
  const endpoint = (path) => request(h.app.app).post(`/api/v1/units/RENEW-1/lease/${path}`);
  const end = "2026-02-28";
  const items = (await request(h.app.app).get("/api/v1/leases?scope=me").set(broker)).body.items;
  expect(items[0]).toMatchObject({ broker_id: b.id, canManage: true, startDate: "2026-01-31", months: 1, end });
  expect((await request(h.app.app).get("/api/v1/leases?scope=team").set(broker)).body.items).toEqual([]);
  expect((await endpoint("done").set(broker).send({ kind: "dismissed", end, note: " " })).status).toBe(422);
  expect((await endpoint("done").set(owner).send({ kind: "dismissed", end, note: "Handled elsewhere" })).status).toBe(200);
  expect((await request(h.app.app).get("/api/v1/leases").set(broker)).body.items[0].doneNote).toBe("Handled elsewhere");
  expect((await endpoint("extend").set(broker).send({ months: 2, end: "2026-02-27" })).status).toBe(409);
  expect((await endpoint("extend").set(broker).send({ months: 2, end })).status).toBe(200);
  expect((await endpoint("done").set(broker).send({ kind: "dismissed", end, note: "Old term" })).status).toBe(409);
  const lease = (await h.query("SELECT * FROM leases WHERE agency_id = $1", [b.agency_id]))[0];
  expect(lease).toMatchObject({ months: 3, done_at: null, done_kind: null, done_note: null, reminded: [], rent: 12000, increase_pct: 10 });
});

test("deal attribution is verified and ordinary edits preserve the closer", async () => {
  const broker = await login("broker");
  const owner = await login("owner");
  const b = h.BROKERS.broker;
  await h.insertListing({ code: "ATTR-1", listing_type: "rent", broker_id: b.id });
  const [deal] = await h.query(`INSERT INTO deals (agency_id, ref, listing_id, unit_code, closing_broker_id, deal_type, price, commission_mode, commission_total)
    SELECT agency_id, 999, id, code, broker_id, 'rent', 10000, 'amount', 0 FROM listings WHERE code = 'ATTR-1' AND agency_id = $1 RETURNING id`, [b.agency_id]);
  const post = (auth, body) => request(h.app.app).post("/api/v1/units/ATTR-1/lease").set(auth).send({ startDate: "2026-01-01", months: 12, tenantPhone: "01005556667", ...body });
  expect((await post(owner, { dealId: "bad" })).status).toBe(422);
  expect((await post(owner, { dealId: deal.id })).status).toBe(200);
  expect((await post(owner, { months: 13 })).status).toBe(200);
  expect((await h.query("SELECT broker_id FROM leases WHERE agency_id = $1", [b.agency_id]))[0].broker_id).toBe(b.id);
  // A closer cannot take over a colleague's running lease, and the refusal leaves no earlier term behind.
  await login("colleague");
  await h.query("UPDATE leases SET broker_id = $1, start_date = CURRENT_DATE WHERE agency_id = $2", [h.BROKERS.colleague.id, b.agency_id]);
  expect((await post(broker, { dealId: deal.id })).status).toBe(403);
  expect(await h.query("SELECT 1 FROM lease_history WHERE agency_id = $1", [b.agency_id])).toHaveLength(0);
  await h.query("UPDATE deals SET status = 'cancelled' WHERE id = $1", [deal.id]);
  expect((await post(broker, { dealId: deal.id })).status).toBe(422);
});


test("lease access follows the responsible broker and their current team, with their team lead able to act", async () => {
  const colleague = await login("colleague");
  const broker = h.BROKERS.broker;
  await h.insertListing({ code: "ROLE-1", listing_type: "rent", broker_id: broker.id });
  await h.query(`INSERT INTO leases (agency_id, listing_id, broker_id, start_date, months)
    SELECT agency_id, id, broker_id, '2026-01-31', 1 FROM listings WHERE code = 'ROLE-1' AND agency_id = $1`, [broker.agency_id]);
  const get = path => request(h.app.app).get("/api/v1/" + path).set(colleague);
  expect((await get("leases?scope=agency")).body.items).toEqual([]);
  expect((await get("units/ROLE-1/lease")).status).toBe(403);
  expect((await get("units/ROLE-1/lease/contacts?party=owner")).status).toBe(403);
  await h.query("UPDATE brokers SET role = 'team_lead' WHERE id = $1", [h.BROKERS.colleague.id]);
  await h.query("UPDATE brokers SET team_lead_id = $1 WHERE id = $2", [h.BROKERS.colleague.id, broker.id]);
  expect((await get("leases?scope=team")).body.items).toMatchObject([{ code: "ROLE-1", canManage: true }]);
  expect((await get("leases?scope=me")).body.items).toEqual([]);
  expect((await get("units/ROLE-1/lease")).status).toBe(200);
  expect((await request(h.app.app).post("/api/v1/units/ROLE-1/lease/extend").set(colleague).send({ months: 1, end: "2026-02-28" })).status).toBe(200);
});

test("a lease needs one number, and another broker's lead ref is refused like a missing one", async () => {
  const broker = await login("broker");
  await login("colleague");
  await h.insertListing({ code: "NUM-1", listing_type: "rent", broker_id: h.BROKERS.broker.id });
  const post = (body) => request(h.app.app).post("/api/v1/units/NUM-1/lease").set(broker).send({ startDate: "2026-01-01", months: 12, ...body });
  expect((await post({ tenantName: "Omar" })).body.error).toBe("need_phone");
  expect((await post({ tenantName: "Omar", tenantPhone: "12" })).body.error).toBe("tenant_phone");
  const [lead] = await h.query("INSERT INTO leads (agency_id, ref, name, phone_e164, phones, assigned_broker_id, lawful_basis) VALUES ($1, 901, 'Secret', '+201001112223', ARRAY['+201001112223'], $2, 'client_request') RETURNING id", [h.AGENCY_A, h.BROKERS.colleague.id]);
  expect((await post({ tenantName: "L-901" })).body.error).toBe("bad_tenant");
  expect((await post({ tenantName: "L-902" })).body.error).toBe("bad_tenant");
  expect(lead.id).toBeTruthy();
  expect((await post({ tenantName: "Omar", tenantPhone: "01005556667" })).status).toBe(200);
  const contacts = await request(h.app.app).get("/api/v1/units/NUM-1/lease/contacts?party=tenant").set(broker);
  expect(contacts.body.tenant).toMatchObject({ name: "Omar", phone: "201005556667" });
});

test("managers assign and share out leases; data entry sees only what it was given", async () => {
  const owner = await login("owner");
  const broker = await login("broker");
  await h.seedBroker("colleague");
  const entry = await login("colleague");
  await h.query("UPDATE brokers SET role = 'data_entry' WHERE id = $1", [h.BROKERS.colleague.id]);
  for (const code of ["AS-1", "AS-2", "AS-3"]) {
    await h.insertListing({ code, listing_type: "rent", broker_id: h.BROKERS.broker.id });
    await h.query("INSERT INTO leases (agency_id, listing_id, start_date, months, tenant_phone) SELECT agency_id, id, CURRENT_DATE, 12, '+201005556667' FROM listings WHERE code = $1 AND agency_id = $2", [code, h.AGENCY_A]);
  }
  const api = (method, path, auth) => request(h.app.app)[method](`/api/v1/${path}`).set(auth);
  expect((await api("get", "leases?unassigned=1", owner)).body.items).toHaveLength(3);
  expect((await api("get", "leases?unassigned=1", broker)).body.items).toEqual([]);
  expect((await api("get", "leases", entry)).body.items).toEqual([]);
  expect((await api("post", "leases/assign", broker).send({ codes: ["AS-1"], brokerId: h.BROKERS.broker.id })).status).toBe(403);
  expect((await api("post", "leases/assign", owner).send({ codes: ["AS-1"], brokerId: h.BROKERS.colleague.id })).body).toEqual({ assigned: 1 });
  expect((await api("get", "leases", entry)).body.items.map((r) => r.code)).toEqual(["AS-1"]);
  expect((await api("get", "units/AS-1/lease/contacts", entry)).body.tenant.phone).toBe("201005556667");
  expect((await api("get", "units/AS-2/lease/contacts", entry)).status).toBe(403);
  expect((await api("post", "units/AS-1/lease/note", entry).send({ note: "Called, will renew" })).status).toBe(200);
  expect((await api("post", "units/AS-1/lease", entry).send({ remove: true })).status).toBe(403);
  expect((await api("get", "today/home", entry)).body).toMatchObject({ leasesSoon: 0, expiredLeases: 0 });
  const told = () => h.query("SELECT count(*)::int AS n FROM notifications WHERE title LIKE '%AS-1%'").then((r) => r[0].n);
  const before = await told();
  expect((await api("post", "units/AS-1/lease", entry).send({ startDate: new Date().toISOString().slice(0, 10), months: 12, tenantPhone: "01005556668" })).status).toBe(200);
  expect(await told()).toBeGreaterThan(before);
  const people = (await api("get", "leases/assignees", owner)).body.items;
  expect(people.find((p) => p.id === h.BROKERS.colleague.id)).toMatchObject({ leases: 1, open_leads: 0 });
  expect((await api("post", "leases/assign", owner).send({ codes: ["AS-2", "AS-3"], distribute: true })).body).toEqual({ assigned: 2 });
  expect((await api("get", "leases?unassigned=1", owner)).body.items).toEqual([]);
});

test("the website hides the lease from data entry until it is assigned, and assigns from the list", async () => {
  await h.seedBroker("owner");
  const { agent } = await require("../harness/web").signIn(h, "owner");
  await h.insertListing({ code: "WEB-1", listing_type: "rent" });
  await h.query("INSERT INTO leases (agency_id, listing_id, start_date, months, tenant_phone) SELECT agency_id, id, CURRENT_DATE, 12, '+201005556667' FROM listings WHERE code = 'WEB-1'");
  const unit = await agent.get("/app/units/WEB-1");
  expect(unit.text).toContain('name="tenant_phone"');
  expect((await agent.get("/app/")).text).toContain('href="/app/leases?unassigned=1"');
  const list = await agent.get("/app/leases?unassigned=1");
  expect(list.text).toContain('action="/app/leases/assign"');
});

test("a new term keeps the old one, a cancelled deal shows, and the website extends and notes", async () => {
  await h.seedBroker("owner");
  const { agent, csrf } = await require("../harness/web").signIn(h, "owner");
  const owner = await login("owner");
  const b = h.BROKERS.owner;
  await h.insertListing({ code: "HIS-1", listing_type: "rent", broker_id: b.id });
  const [deal] = await h.query(`INSERT INTO deals (agency_id, ref, listing_id, unit_code, closing_broker_id, deal_type, price, commission_mode, commission_total)
    SELECT agency_id, 998, id, code, broker_id, 'rent', 10000, 'amount', 0 FROM listings WHERE code = 'HIS-1' RETURNING id`);
  const post = (body) => request(h.app.app).post("/api/v1/units/HIS-1/lease").set(owner).send({ months: 12, tenantPhone: "01005556667", ...body });
  expect((await post({ startDate: "2024-01-01", tenantName: "First" })).status).toBe(200);
  expect((await post({ startDate: "2025-01-01", tenantName: "Second", dealId: deal.id })).status).toBe(200);
  await h.query("UPDATE deals SET status = 'cancelled' WHERE id = $1", [deal.id]);
  const got = (await request(h.app.app).get("/api/v1/units/HIS-1/lease").set(owner)).body.lease;
  expect(got).toMatchObject({ end: "2026-01-01", dealCancelled: true, history: [{ startDate: "2024-01-01", tenantName: "First" }] });
  const form = (action, body) => agent.post(`/app/units/HIS-1/lease/${action}`).type("form").send({ _csrf: csrf, ...body });
  expect((await form("extend", { months: 6, end: "2026-01-01" })).headers.location).toContain("lease=saved");
  expect((await form("note", { note: "Called the tenant" })).headers.location).toContain("lease=saved");
  const page = (await agent.get("/app/units/HIS-1")).text;
  expect(page).toContain("data-lease-history");
  expect(page).toContain("Called the tenant");
});

test("erasing a client clears their number, earlier terms and notes on the lease", async () => {
  const owner = await login("owner");
  const b = h.BROKERS.owner;
  await h.insertListing({ code: "ERA-1", listing_type: "rent", broker_id: b.id });
  const [lead] = await h.query("INSERT INTO leads (agency_id, ref, name, phone_e164, phones, assigned_broker_id, lawful_basis) VALUES ($1, 903, 'Gone', '+201001112224', ARRAY['+201001112224'], $2, 'client_request') RETURNING id", [h.AGENCY_A, b.id]);
  const post = (body) => request(h.app.app).post("/api/v1/units/ERA-1/lease").set(owner).send({ months: 12, tenantName: "Gone", tenantPhone: "01001112224", ...body });
  const note = (text) => request(h.app.app).post("/api/v1/units/ERA-1/lease/note").set(owner).send({ note: text });
  expect((await post({ startDate: "2024-01-01" })).status).toBe(200);
  expect((await note("old term")).status).toBe(200);
  expect((await post({ startDate: "2025-01-01", tenantName: "Stays", tenantPhone: "01005556667" })).status).toBe(200);
  expect((await note("next tenant")).status).toBe(200);
  const out = await require("../../services/privacy").eraseLead(h.pool, { id: b.id, agency_id: b.agency_id, role: "owner" }, "L-903", { confirm: "2224" });
  expect(out).toMatchObject({ ok: true });
  expect(lead.id).toBeTruthy();
  expect(await h.query("SELECT tenant_name FROM leases")).toEqual([{ tenant_name: "Stays" }]);
  expect(await h.query("SELECT id FROM lease_history")).toEqual([]);
  expect(await h.query("SELECT note FROM lease_notes")).toEqual([{ note: "next tenant" }]);
});

test("private leases go to the owner only, big picks are refused, and the edit switch covers the website", async () => {
  const owner = await login("owner");
  await h.seedBroker("broker");
  await h.insertListing({ code: "PRV-1", listing_type: "rent", broker_id: h.BROKERS.owner.id });
  await h.query("UPDATE listings SET is_private = true WHERE code = 'PRV-1'");
  await h.query("INSERT INTO leases (agency_id, listing_id, start_date, months, tenant_phone) SELECT agency_id, id, CURRENT_DATE, 12, '+201005556667' FROM listings WHERE code = 'PRV-1'");
  const assign = (body) => request(h.app.app).post("/api/v1/leases/assign").set(owner).send(body);
  expect((await assign({ codes: ["PRV-1"], brokerId: h.BROKERS.broker.id })).body.error).toBe("lease_private");
  expect((await assign({ codes: Array(201).fill("PRV-1"), distribute: true })).body.error).toBe("lease_too_many");
  const b = h.BROKERS.broker;
  const { agent, csrf } = await require("../harness/web").signIn(h, "broker");
  await h.query("UPDATE agencies SET crm_settings = crm_settings || '{\"brokers_edit_units\": false}'::jsonb WHERE id = $1", [b.agency_id]);
  await h.insertListing({ code: "OFF-1", listing_type: "rent", broker_id: b.id });
  expect((await agent.post("/app/units/OFF-1/lease/note").type("form").send({ _csrf: csrf, note: "x" })).status).toBe(403);
  await h.query("INSERT INTO leases (agency_id, listing_id, broker_id, start_date, months) SELECT agency_id, id, broker_id, CURRENT_DATE, 12 FROM listings WHERE code = 'OFF-1'");
  expect((await agent.get("/app/units/OFF-1")).text).not.toContain("data-lease-note");
  const mine = await login("broker");
  expect((await request(h.app.app).get("/api/v1/leases").set(mine)).body.items).toMatchObject([{ code: "OFF-1", canManage: false }]);
  expect((await request(h.app.app).get("/api/v1/units/OFF-1/lease").set(mine)).body).toMatchObject({ canWrite: false, lease: { canManage: false } });
});

test("merging two leads moves the earlier lease terms too", async () => {
  await h.seedBroker("owner");
  const b = h.BROKERS.owner;
  await h.insertListing({ code: "MRG-1", listing_type: "rent", broker_id: b.id });
  const add = (ref, phone) => h.query("INSERT INTO leads (agency_id, ref, name, phone_e164, phones, assigned_broker_id, lawful_basis) VALUES ($1, $2, 'T', $3, ARRAY[$3], $4, 'client_request') RETURNING id", [h.AGENCY_A, ref, phone, b.id]).then((r) => r[0].id);
  const keep = await add(904, "+201001112225");
  const drop = await add(905, "+201001112226");
  await h.query("INSERT INTO lease_history (agency_id, listing_id, data) SELECT agency_id, id, jsonb_build_object('tenant_lead_id', $1::text) FROM listings WHERE code = 'MRG-1'", [drop]);
  expect((await require("../../services/leadMerge").merge(h.pool, { id: b.id, agency_id: b.agency_id, role: "owner" }, "L-904", "L-905", { confirm: "L-905" })).ok).toBe(true);
  expect(await h.query("SELECT data->>'tenant_lead_id' AS lead FROM lease_history")).toEqual([{ lead: keep }]);
});
