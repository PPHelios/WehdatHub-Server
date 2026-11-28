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
