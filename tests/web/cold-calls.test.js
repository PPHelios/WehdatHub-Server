// tests/web/cold-calls.test.js — Task 6: Web Cold Calls import, sheet view, status updates, 409 self-healing, SSE privacy, and parity
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const http = require("http");
const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const ColdCallScope = require("../../services/coldCallScope");
const ColdCalls = require("../../services/coldCalls");

jest.setTimeout(60000);

let h;
let owner;
let manager;
let broker;
let de;

beforeEach(async () => {
  h = await createHarness();
  owner = await h.seedBroker("owner");
  manager = await h.seedBroker("manager");
  broker = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]))[0];
  await h.pool.query(
    "INSERT INTO brokers (id, agency_id, phone_number, name, role, is_active, preferred_lang, notify_prefs) VALUES ($1, $2, '201000000088', 'Nada DE', 'data_entry', true, 'en', '{\"quiet\":{\"enabled\":false}}')",
    ["10000000-0000-0000-0000-000000000088", h.AGENCY_A]
  );
  de = (await h.query("SELECT * FROM brokers WHERE id = $1", ["10000000-0000-0000-0000-000000000088"]))[0];
});
afterAll(closeHarness);

test("manager uploads browser-grid Cold Call sheet, previews, applies, assigns, and broker converts with 409 protection", async () => {
  const mgr = await signIn(h, "manager");
  const gridRes = await mgr.agent
    .post("/app/cold-calls/import/grid")
    .set("X-CSRF-Token", mgr.csrf)
    .send({
      title: "October Mivida",
      source_label: "Mivida Oct",
      default_assignee_id: broker.id,
      filename: "mivida.xlsx",
      tabs: [{ name: "Sheet1", rows: [{ n: 1, v: ["Tarek", "01050505050", "Mivida"] }] }]
    });
  expect(gridRes.status).toBe(200);
  const { url } = JSON.parse(gridRes.text);
  expect(url).toMatch(/^\/app\/cold-calls\/import\/[0-9a-f-]+$/);
  const impId = url.split("/").pop();

  const preview = await mgr.agent.get(url);
  expect(preview.status).toBe(200);
  expect(preview.text).toContain("October Mivida");

  const apply = await mgr.agent.post(`/app/cold-calls/import/${impId}/apply`).type("form").send({ _csrf: mgr.csrf });
  expect(apply.status).toBe(303);
  const sheetUrl = apply.headers.location;
  expect(sheetUrl).toMatch(/^\/app\/cold-calls\/[0-9a-f-]+$/);
  const sheetId = sheetUrl.split("/").pop();

  const br = await signIn(h, "broker");
  const sheetPage = await br.agent.get(sheetUrl);
  expect(sheetPage.status).toBe(200);
  expect(sheetPage.text).toContain("Tarek");

  const row = (await ColdCalls.getSheet(h.pool, broker, sheetId)).rows[0];
  const stRes = await br.agent
    .post(`/app/cold-calls/rows/${row.id}/status`)
    .set("X-CSRF-Token", br.csrf)
    .send({ status: "no_answer", notes: "No reply", version: row.version });
  expect(stRes.status).toBe(200);

  // Stale version returns 409 with latest row + bilingual message
  const staleRes = await br.agent
    .post(`/app/cold-calls/rows/${row.id}/status`)
    .set("X-CSRF-Token", br.csrf)
    .send({ status: "wrong_number", version: row.version });
  expect(staleRes.status).toBe(409);
  const staleBody = JSON.parse(staleRes.text);
  expect(staleBody.error).toBe("conflict");
  expect(staleBody.message).toBeTruthy();
  expect(staleBody.row.version).toBe(row.version + 1);
  expect(sheetPage.text).toContain('name="request_budget"');

  const conv = await br.agent
    .post(`/app/cold-calls/rows/${row.id}/convert`)
    .set("X-CSRF-Token", br.csrf)
    .send({ version: row.version + 1, kind: "buyer", request_place: "Mivida", request_budget: "8000000" });
  expect(conv.status).toBe(200);
  expect(conv.body.requestError).toBeUndefined();
  const saved = await h.query("SELECT filters FROM saved_searches WHERE lead_id = $1", [conv.body.lead.id]);
  expect(saved).toEqual([{ filters: expect.objectContaining({ listing_type: "sale", price_max: 8000000 }) }]);
});

test("SSE stream delivers live updates and strips converted_lead_id and broker notes for data_entry", async () => {
  await ColdCallScope.setDataEntryManage(h.pool, owner, true);
  const plan = await ColdCalls.planSheet(h.pool, de, { rows: [{ rowNumber: 1, cells: { name: "SSE Client", phone: "01060606060" } }] }, { title: "DE SSE", defaultAssigneeId: broker.id });
  const { sheet } = await ColdCalls.createSheet(h.pool, de, plan);
  const row = (await ColdCalls.getSheet(h.pool, broker, sheet.id)).rows[0];

  const deWeb = await signIn(h, de);
  const srv = h.app.app.listen(0);
  const { port } = srv.address();
  const cookie = deWeb.agent.jar.getCookies({ domain: "127.0.0.1", path: "/", script: false, secure: false }).map((c) => `${c.name}=${c.value}`).join("; ");

  const chunks = [];
  await new Promise((resolve, reject) => {
    const req = http.get(`http://127.0.0.1:${port}/app/cold-calls/stream?sheetId=${sheet.id}`, { headers: { Cookie: cookie } }, (res) => {
      expect(res.statusCode).toBe(200);
      res.on("data", async (buf) => {
        chunks.push(buf.toString("utf8"));
        const text = chunks.join("");
        if (text.includes("event: connected") && !text.includes("converted")) {
          const upd = await ColdCalls.updateRowStatus(h.pool, broker, row.id, { status: "no_answer", notes: "Top secret note", version: row.version });
          await ColdCalls.convertRowToLead(h.pool, broker, row.id, { version: upd.row.version });
        }
        if (text.includes("event: cold_call")) {
          req.destroy();
          resolve();
        }
      });
    });
    req.on("error", (err) => { if (chunks.join("").includes("event: cold_call")) resolve(); else reject(err); });
    setTimeout(() => { req.destroy(); reject(new Error("SSE timeout: " + chunks.join(""))); }, 8000);
  }).finally(() => srv.close());

  const full = chunks.join("");
  expect(full).toContain("event: cold_call");
  expect(full).not.toContain("Top secret note");
  expect(full).not.toContain("converted_lead_id");
});

test("web UI wires leads SSE, sheet controls (call_back/assign/pagination), submitter script, and scrubs web_imports PII", async () => {
  const fs = require("fs");
  const path = require("path");
  const Leads = require("../../services/leads");
  const ccJs = fs.readFileSync(path.join(__dirname, "../../web/static/coldcalls.js"), "utf8");
  const piJs = fs.readFileSync(path.join(__dirname, "../../web/static/peopleImport.js"), "utf8");
  expect(ccJs).toContain("ev.submitter");
  expect(piJs).toContain('out[el.name] = el.checked ? (el.value || "1") : "0"');

  await Leads.captureLead(h.pool, broker, { phones: "01033334444", name: "Existing CRM" });
  const mgr = await signIn(h, "manager");

  // /app/leads mounts live SSE banner and script
  const leadsHtml = (await mgr.agent.get("/app/leads")).text;
  expect(leadsHtml).toContain("data-leads-live");
  expect(leadsHtml).toContain("data-leads-live-note");
  expect(leadsHtml).toContain("coldcalls");

  // Unchecking skip_existing_leads ("0") keeps CRM match as flagged existing_lead; applying scrubs PII from web_imports
  const gridRes = await mgr.agent
    .post("/app/cold-calls/import/grid")
    .set("X-CSRF-Token", mgr.csrf)
    .send({
      title: "PII Scrub Sheet",
      skip_existing_leads: "0",
      tabs: [{ name: "T1", rows: [{ n: 1, v: ["Name", "Phone"] }, { n: 2, v: ["CRM Twin", "01033334444"] }, { n: 3, v: ["Fresh Lead", "01033334445"] }] }]
    });
  expect(gridRes.status).toBe(200);
  const impId = gridRes.body.url.split("/").pop();
  const planRes = await mgr.agent.get(`/app/cold-calls/import/${impId}?lang=en`);
  expect(planRes.text).toContain("Import unassigned");

  const applyRes = await mgr.agent.post(`/app/cold-calls/import/${impId}/apply`).set("X-CSRF-Token", mgr.csrf).type("form").send({});
  expect(applyRes.status).toBe(303);
  const sheetId = applyRes.headers.location.split("/").pop();

  const stored = (await h.query("SELECT payload FROM web_imports WHERE id = $1", [impId]))[0];
  expect(stored.payload.items).toBeUndefined();
  expect(stored.payload.grid).toBeUndefined();

  // Sheet view has call_back form & per-row assign select
  const sheetHtml = (await mgr.agent.get(`/app/cold-calls/${sheetId}`)).text;
  expect(sheetHtml).toContain('value="call_back"');
  expect(sheetHtml).toContain(`/rows/`);
  expect(sheetHtml).toContain("/assign");
});

test("web cold call owners: sheet_kind=owners, convert-owner, inline note, unit prefill, and owners unitless filter", async () => {
  const mgr = await signIn(h, "manager");
  const gridRes = await mgr.agent
    .post("/app/cold-calls/import/grid")
    .set("X-CSRF-Token", mgr.csrf)
    .send({
      title: "Owners Campaign",
      sheet_kind: "owners",
      default_assignee_id: broker.id,
      tabs: [{ name: "S1", rows: [{ n: 1, v: ["Name", "Phone", "Area", "Notes"] }, { n: 2, v: ["Hossam Adel", "01099998888", "Madinaty", "01099998888 Hossam Adel 3BR Madinaty 7M"] }] }]
    });
  expect(gridRes.status).toBe(200);
  const impId = gridRes.body.url.split("/").pop();
  const applyRes = await mgr.agent.post(`/app/cold-calls/import/${impId}/apply`).set("X-CSRF-Token", mgr.csrf).type("form").send({});
  expect(applyRes.status).toBe(303);
  const sheetId = applyRes.headers.location.split("/").pop();

  const br = await signIn(h, "broker");
  const sheetPage = await br.agent.get(`/app/cold-calls/${sheetId}?lang=en`);
  expect(sheetPage.status).toBe(200);
  expect(sheetPage.text).toContain("Need to add unit");
  expect(sheetPage.text).toContain("Unit collected");
  expect(sheetPage.text).toContain("Add as owner");
  expect(sheetPage.text).toContain("Include property summary");
  expect(sheetPage.text).toContain('target="_blank"');

  const row = (await ColdCalls.getSheet(h.pool, broker, sheetId)).rows[0];
  const noteRes = await br.agent
    .post(`/app/cold-calls/rows/${row.id}/notes`)
    .set("X-CSRF-Token", br.csrf)
    .set("Content-Type", "application/json")
    .send({ notes: "01099998888 Hossam Adel 3BR Madinaty 7.5M", version: row.version });
  expect(noteRes.status).toBe(200);
  expect(noteRes.body.row.notes).toContain("7.5M");

  const convRes = await br.agent
    .post(`/app/cold-calls/rows/${row.id}/convert-owner`)
    .set("X-CSRF-Token", br.csrf)
    .set("Content-Type", "application/json")
    .send({ version: noteRes.body.row.version });
  expect(convRes.status).toBe(200);
  expect(convRes.body.outcome).toBe("created");
  expect(convRes.body.row.status).toBe("need_unit");

  // Prefilled Add Unit with ccNotes=1 carries the property summary, never the raw notes
  const unitNewOn = await br.agent.get(`/app/units/new?ccRow=${row.id}&ccNotes=1&lang=en`);
  expect(unitNewOn.status).toBe(200);
  expect(unitNewOn.text).toContain("Madinaty");
  expect(unitNewOn.text).not.toContain("7.5M");
  expect(unitNewOn.text).not.toContain("01099998888 Hossam Adel 3BR");
  // The row id rides along in the form so saving marks this row collected
  expect(unitNewOn.text).toContain(`name="cc_row" value="${row.id}"`);

  // Prefilled Add Unit with ccNotes=0 omits notes
  const unitNewOff = await br.agent.get(`/app/units/new?ccRow=${row.id}&ccNotes=0&lang=en`);
  expect(unitNewOff.status).toBe(200);
  expect(unitNewOff.text).not.toContain("3BR Madinaty 7.5M");

  // Owners page with ?cold_call_unitless=1 shows the unitless Cold-Call owner to creator broker
  const ownersRes = await br.agent.get("/app/owners?cold_call_unitless=1&lang=en");
  expect(ownersRes.status).toBe(200);
  expect(ownersRes.text).toContain("Hossam Adel");
  // Each waiting call row gets its own Create unit, so the saved unit lands on that row.
  expect(ownersRes.text).toContain(`/app/units/new?ccRow=${row.id}`);
});

test("the sheet shows campaign controls and completed run history to managers", async () => {
  const mgr = await signIn(h, "manager");
  const plan = await ColdCalls.planSheet(h.pool, manager, {
    rows: [{ rowNumber: 1, cells: { name: "Web Run Contact", phone: "01070707072" } }]
  });
  const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
  const path = `/app/cold-calls/${sheet.id}`;
  const apply = await mgr.agent.post(`${path}/runs`).type("form").send({ _csrf: mgr.csrf, campaignName: "West Campaign" });
  expect(apply.status).toBe(303);
  const page = await mgr.agent.get(path);
  expect(page.text).toContain("West Campaign");
  const { rows: [run] } = await h.pool.query("SELECT id FROM cold_call_runs WHERE sheet_id = $1", [sheet.id]);
  expect((await mgr.agent.post(`${path}/runs/${run.id}/close`).type("form").send({ _csrf: mgr.csrf })).status).toBe(303);
  const history = await mgr.agent.get(path);
  expect(history.text).toContain("West Campaign");
  expect(history.text).toContain("cc-campaign-names");
  const { rows } = await h.pool.query("SELECT action FROM audit_logs WHERE target_type = 'cold_call_run' AND target_id = $1 ORDER BY created_at", [run.id]);
  expect(rows.map(({ action }) => action)).toEqual(["cold_call_run_started", "cold_call_run_closed"]);
});

test("web calling offers do not contact, and undo after a wrong number returns to the calling queue", async () => {
  const brk = await signIn(h, "broker");
  const plan = await ColdCalls.planSheet(h.pool, manager, {
    rows: [{ rowNumber: 1, cells: { name: "Web Wrong", phone: "01070707073", phone2: "01070707074" } }]
  }, { defaultAssigneeId: broker.id });
  const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
  const calling = await brk.agent.get(`/app/cold-calls/${sheet.id}?calling=1`);
  expect(calling.text).toContain('value="do_not_contact"');
  expect(calling.text).toContain('name="phoneSlot" value="1"');
  const [row] = await h.query("SELECT id, version FROM cold_call_rows WHERE sheet_id = $1", [sheet.id]);
  const wrong = await brk.agent.post(`/app/cold-calls/rows/${row.id}/status`).set("X-CSRF-Token", brk.csrf)
    .send({ status: "wrong_number", phoneSlot: "1", version: String(row.version) });
  expect(wrong.status).toBe(200);
  expect(wrong.body).toMatchObject({ undoable: true, row: { call_slot: 2 } });
  const banner = await brk.agent.get(`/app/cold-calls/${sheet.id}?calling=1&undo=${row.id}&v=${wrong.body.row.version}`);
  expect(banner.text).toContain(`/app/cold-calls/rows/${row.id}/undo`);
  const undo = await brk.agent.post(`/app/cold-calls/rows/${row.id}/undo`).type("form")
    .send({ _csrf: brk.csrf, version: String(wrong.body.row.version), calling: "1" });
  expect(undo.status).toBe(303);
  expect(undo.headers.location).toBe(`/app/cold-calls/${sheet.id}?calling=1`);
  expect((await h.query("SELECT phone1_wrong FROM cold_call_rows WHERE id = $1", [row.id]))[0].phone1_wrong).toBe(false);
});

test("web shows import limits, asks before do not contact, and lets a manager lift the block", async () => {
  const mgr = await signIn(h, "manager");
  const form = await mgr.agent.get("/app/cold-calls/import");
  expect(form.text).toContain("5,000");
  expect(form.text).toContain("data-cc-limits");
  const plan = await ColdCalls.planSheet(h.pool, manager, {
    rows: [{ rowNumber: 1, cells: { name: "Web Block", phone: "01070707141" } }]
  }, { defaultAssigneeId: broker.id });
  const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
  const brk = await signIn(h, "broker");
  const page = await brk.agent.get(`/app/cold-calls/${sheet.id}`);
  expect(page.text).toMatch(/value="do_not_contact"[^>]*data-confirm=/);
  const [row] = await h.query("SELECT id, version FROM cold_call_rows WHERE sheet_id = $1", [sheet.id]);
  await ColdCalls.updateRowStatus(h.pool, broker, row.id, { status: "do_not_contact", version: row.version });
  expect((await brk.agent.get(`/app/cold-calls/${sheet.id}`)).text).not.toContain("/unblock");
  const mPage = await mgr.agent.get(`/app/cold-calls/${sheet.id}`);
  expect(mPage.text).toContain(`/app/cold-calls/rows/${row.id}/unblock`);
  const lift = await mgr.agent.post(`/app/cold-calls/rows/${row.id}/unblock`).set("X-CSRF-Token", mgr.csrf).send({});
  expect(lift.status).toBe(200);
  expect(lift.body.row.status).toBe("unworked");
});

test("web review page lists a removal request for managers only and approves it", async () => {
  const plan = await ColdCalls.planSheet(h.pool, manager, { rows: [{ rowNumber: 1, cells: { name: "Web Remove", phone: "01070707171" } }] }, { defaultAssigneeId: broker.id });
  const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
  const [row] = await h.query("SELECT id FROM cold_call_rows WHERE sheet_id = $1", [sheet.id]);
  const brk = await signIn(h, "broker");
  expect((await brk.agent.get(`/app/cold-calls/${sheet.id}`)).text).toContain(`/app/cold-calls/rows/${row.id}/removal`);
  const r = await brk.agent.post(`/app/cold-calls/rows/${row.id}/removal`).set("X-CSRF-Token", brk.csrf).send({ phoneSlot: "1" });
  expect(r.status).toBe(200);
  expect((await brk.agent.get(`/app/cold-calls/${sheet.id}/review`)).status).toBe(404);
  const mgr = await signIn(h, "manager");
  const page = await mgr.agent.get(`/app/cold-calls/${sheet.id}/review`);
  expect(page.status).toBe(200);
  const [{ id }] = await h.query("SELECT id FROM cold_call_removal_requests WHERE row_id = $1", [row.id]);
  expect(page.text).toContain(`/app/cold-calls/removals/${id}/approve`);
  const ok = await mgr.agent.post(`/app/cold-calls/removals/${id}/approve`).type("form").send({ _csrf: mgr.csrf });
  expect(ok.status).toBe(303);
  expect(ok.headers.location).toBe(`/app/cold-calls/${sheet.id}/review`);
});

test("unit details from the sheet show on the row and prefill Create unit", async () => {
  const plan = await ColdCalls.planSheet(h.pool, manager, { rows: [{ rowNumber: 1, cells: {
    name: "Unit Owner", phone: "01070707181", area_or_compound: "Mivida", property_type: "Villa", area_value: "300", bedrooms: "4", price_value: "15M"
  } }] }, { defaultAssigneeId: broker.id, sheetKind: "owners" });
  expect(plan.counts.with_unit_details).toBe(1);
  const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
  const [row] = await h.query("SELECT id, unit_fields FROM cold_call_rows WHERE sheet_id = $1", [sheet.id]);
  expect(row.unit_fields).toEqual({ property_type: "villa", area_value: 300, bedrooms: 4, price_value: 15000000 });
  const br = await signIn(h, "broker");
  expect((await br.agent.get(`/app/cold-calls/${sheet.id}`)).text).toContain("data-cc-unit");
  const form = await br.agent.get(`/app/units/new?ccRow=${row.id}&ccNotes=1`);
  expect(form.text).toMatch(/name="price_value"[^>]*value="15000000"/);
  expect(form.text).not.toContain("Unit Owner ·");
});

test("managers see the do-not-contact list and can lift a block from it", async () => {
  const plan = await ColdCalls.planSheet(h.pool, manager, { rows: [{ rowNumber: 1, cells: { phone: "01070707191" } }] }, { defaultAssigneeId: broker.id });
  const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
  const [row] = await h.query("SELECT id, version FROM cold_call_rows WHERE sheet_id = $1", [sheet.id]);
  await ColdCalls.updateRowStatus(h.pool, broker, row.id, { status: "do_not_contact", version: row.version });
  const brk = await signIn(h, "broker");
  expect((await brk.agent.get("/app/cold-calls/do-not-contact")).status).toBe(404);
  const mgr = await signIn(h, "manager");
  const page = await mgr.agent.get("/app/cold-calls/do-not-contact?q=01070707191");
  expect(page.text).toContain("data-cc-dnc");
  const lift = await mgr.agent.post("/app/cold-calls/do-not-contact/remove").type("form").send({ _csrf: mgr.csrf, phone: "+201070707191" });
  expect(lift.status).toBe(303);
  expect((await h.query("SELECT status FROM cold_call_rows WHERE id = $1", [row.id]))[0].status).toBe("unworked");
  expect((await mgr.agent.get("/app/cold-calls/do-not-contact")).text).not.toMatch(/data-cc-dnc(?![-\w])/);
});

test("calling queue offers Log outcome, Save and next / stay, and asks about the unit after an owner is saved", async () => {
  const plan = await ColdCalls.planSheet(h.pool, manager, { rows: [
    { rowNumber: 1, cells: { name: "First Owner", phone: "01070707201" } },
    { rowNumber: 2, cells: { name: "Second", phone: "01070707202" } }
  ] }, { defaultAssigneeId: broker.id, sheetKind: "owners" });
  const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
  const brk = await signIn(h, "broker");
  const page = await brk.agent.get(`/app/cold-calls/${sheet.id}?calling=1`);
  expect(page.text).toContain("data-cc-log");
  expect(page.text).toContain("data-cc-call");
  expect(page.text).toContain("data-cc-queue");
  expect(page.text).toContain("جرّب بكرة");
  expect(page.text).not.toContain(`/app/cold-calls/${sheet.id}?status=unworked`);
  const mgr = await signIn(h, "manager");
  const unassigned = await mgr.agent.get(`/app/cold-calls/${sheet.id}?calling=1`);
  expect(unassigned.text).toContain("مفيش أرقام متوزعة عليك في الشيت ده");
  const all = await brk.agent.get(`/app/cold-calls/${sheet.id}`);
  expect(all.text).toContain(`/app/cold-calls/${sheet.id}?status=wrong_number`);
  expect(all.text).toContain("رقم غلط (0)");
  expect(page.text).toContain('name="after" value="stay"');
  const [first] = await h.query("SELECT id, version FROM cold_call_rows WHERE sheet_id = $1 AND row_num = 1", [sheet.id]);
  await ColdCalls.convertRowToOwner(h.pool, broker, first.id, { version: first.version });
  // Without "stay" the queue moves on; with it the saved row stays and asks about its unit.
  expect((await brk.agent.get(`/app/cold-calls/${sheet.id}?calling=1`)).text).not.toContain(`data-cc-row="${first.id}"`);
  const stay = await brk.agent.get(`/app/cold-calls/${sheet.id}?calling=1&stay=${first.id}&unit=1`);
  expect(stay.text).toContain(`data-cc-row="${first.id}"`);
  expect(stay.text).toContain("data-cc-has-unit");
  expect(stay.text).toContain(`/app/units/new?ccRow=${first.id}`);
});

test("results page shows totals with drill-down for managers, Home shows campaign and due-call cards, and a saved unit credits the run", async () => {
  const Runs = require("../../services/coldCallRuns");
  const ListingStore = require("../../lib/listingStore");
  const { withTransaction } = require("../../lib/db");
  const plan = await ColdCalls.planSheet(h.pool, manager, { rows: [
    { rowNumber: 1, cells: { name: "Res One", phone: "01070707211" } },
    { rowNumber: 2, cells: { name: "Res Two", phone: "01070707212" } }
  ] }, { title: "Results Sheet", defaultAssigneeId: broker.id, sheetKind: "owners" });
  const { sheet } = await ColdCalls.createSheet(h.pool, manager, plan);
  const { run } = await Runs.startRun(h.pool, manager, sheet.id, "Web Run");
  const [one] = await h.query("SELECT id, version FROM cold_call_rows WHERE sheet_id = $1 AND row_num = 1", [sheet.id]);
  const owner = await ColdCalls.convertRowToOwner(h.pool, broker, one.id, { version: one.version });
  const fields = { listing_type: "sale", inventory_type: "resale_unit", market: "resale", property_type: "apartment", compound: "Rehab",
    location_keywords: ["Rehab"], feature_keys: [], features_other: [], features: [], collateral: {}, language: "en", raw_text: "unit",
    price_value: 6000000, area_sqm: 160, details: { owner_name: "Res One", owner_phone: "+201070707211" } };
  await withTransaction(h.pool, (tx) => ListingStore.createListing(tx, broker, { fields, ccRowId: owner.row.id }));
  const [unitEvent] = await h.query("SELECT run_id FROM cold_call_run_events WHERE row_id = $1 AND kind = 'unit_created'", [one.id]);
  expect(unitEvent.run_id).toBe(run.id);

  const mgr = await signIn(h, "manager");
  const page = await mgr.agent.get(`/app/cold-calls/${sheet.id}/results?run=${run.id}`);
  expect(page.status).toBe(200);
  expect(page.text).toContain("data-cc-results");
  expect(page.text).toContain('data-cc-outcome="owner_created"');
  const drill = await mgr.agent.get(`/app/cold-calls/${sheet.id}/results?run=${run.id}&kind=owner_created`);
  expect(drill.text).toContain('data-cc-drill="owner_created"');
  expect(drill.text).toContain("Res One");
  const brk = await signIn(h, "broker");
  expect((await brk.agent.get(`/app/cold-calls/${sheet.id}/results`)).status).toBe(404);

  const home = await mgr.agent.get("/app/");
  expect(home.text).toContain(`data-today-campaign="${run.id}"`);
  expect((await brk.agent.get("/app/")).text).toContain("data-today-cold-due");
});

test("GET /app/cold-calls/import/:id/failed.xlsx downloads problem rows as Excel", async () => {
  const mgr = await signIn(h, "manager");
  const res = await mgr.agent
    .post("/app/cold-calls/import/grid")
    .set("X-CSRF-Token", mgr.csrf)
    .send({
      title: "Bad Sheet",
      filename: "bad.xlsx",
      tabs: [{ name: "T1", rows: [{ n: 1, v: ["Name", "Phone"] }, { n: 2, v: ["Good", "01011112222"] }, { n: 3, v: ["Bad", "123"] }] }]
    });
  const { url } = JSON.parse(res.text);
  const preview = await mgr.agent.get(url);
  expect(preview.text).toContain(`${url}/failed.xlsx`);
  const dl = await mgr.agent.get(`${url}/failed.xlsx`).buffer(true).parse((r, cb) => {
    const chunks = [];
    r.on("data", (c) => chunks.push(c));
    r.on("end", () => cb(null, Buffer.concat(chunks)));
  });
  expect(dl.status).toBe(200);
  expect(dl.headers["content-type"]).toContain("spreadsheetml.sheet");
  expect(dl.body.slice(0, 2).toString()).toBe("PK");
});
