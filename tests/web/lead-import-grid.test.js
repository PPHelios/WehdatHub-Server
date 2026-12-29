// tests/web/lead-import-grid.test.js — Task 3: Lead Import browser-grid endpoint, interactive column re-map, and operation logs
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const LeadImports = require("../../services/leadImports");

jest.setTimeout(60000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

test("POST /app/leads/import/grid parses multi-tab workbook grids, supports column remap, and logs telemetry without PII", async () => {
  const { agent, csrf } = await signIn(h, "broker");
  const res = await agent
    .post("/app/leads/import/grid")
    .set("X-CSRF-Token", csrf)
    .send({
      filename: "clients.xlsx",
      tabs: [
        {
          name: "Sheet1",
          rows: [
            { n: 1, v: ["أحمد علي", "٠١٠١١١١٢٢٢٢", "ميفيدا"] },
            { n: 2, v: ["سارة حسن", "01233334444", "هايد بارك"] }
          ]
        }
      ]
    });
  expect(res.status).toBe(200);
  const { url } = JSON.parse(res.text);
  expect(url).toMatch(/^\/app\/leads\/import\/[0-9a-f-]+$/);
  const impId = url.split("/").pop();

  const preview = await agent.get(url);
  expect(preview.status).toBe(200);
  expect(preview.text).toContain("data-read-card");

  const remap = await agent
    .post(`/app/leads/import/${impId}/mapping`)
    .type("form")
    .send({ _csrf: csrf, tab: "Sheet1", map_1: "name", map_2: "phone", map_3: "notes" });
  expect(remap.status).toBe(303);

  const apply = await agent.post(`/app/leads/import/${impId}/apply`).type("form").send({ _csrf: csrf });
  expect(apply.status).toBe(303);
  await LeadImports.waitForApply(impId);

  const leads = await h.query("SELECT name, phone_e164, notes FROM leads ORDER BY ref");
  expect(leads).toEqual([
    { name: "أحمد علي", phone_e164: "+201011112222", notes: "ميفيدا" },
    { name: "سارة حسن", phone_e164: "+201233334444", notes: "هايد بارك" }
  ]);

  const ops = await h.query("SELECT operation_type, metadata FROM operation_logs WHERE operation_type IN ('lead_import_preview', 'lead_import_apply') ORDER BY created_at");
  expect(ops.map((o) => o.operation_type)).toEqual(["lead_import_preview", "lead_import_apply"]);
  expect(JSON.stringify(ops)).not.toMatch(/01011112222|01233334444|أحمد|سارة/);
});

test("peopleGrid recovers phones under a corrupted header and yields an empty mapped Phone column", () => {
  const PeopleGrid = require("../../lib/peopleGrid");
  const corrupted = PeopleGrid.buildSheet([
    {
      name: "Leads",
      rows: [
        { n: 1, v: ["Name", "1029244950", "Notes"] },
        { n: 2, v: ["Faten Soliman", "01029244950", "New Cairo"] },
        { n: 3, v: ["Karim Adel", "01122334455", "Zayed"] }
      ]
    }
  ], { mode: "leads" });
  expect(corrupted.rows).toHaveLength(2);
  expect(corrupted.rows[0].cells.phone).toBe("01029244950");

  const emptyYield = PeopleGrid.buildSheet([
    {
      name: "Cold",
      rows: [
        { n: 1, v: ["Name", "Phone", "Alt Contact", "Notes"] },
        { n: 2, v: ["Mona Hassan", "", "01233334444", "Mivida"] },
        { n: 3, v: ["Omar Tarek", "", "01055556666", "Villette"] }
      ]
    }
  ], { mode: "cold_calls" });
  expect(emptyYield.rows).toHaveLength(2);
  expect(emptyYield.rows[0].cells.phone).toBe("01233334444");
});

test("GET /app/leads/import/:id/failed.xlsx downloads problem rows as Excel", async () => {
  const { agent, csrf } = await signIn(h, "broker");
  const res = await agent
    .post("/app/leads/import/grid")
    .set("X-CSRF-Token", csrf)
    .send({
      filename: "bad.xlsx",
      tabs: [
        {
          name: "Sheet1",
          rows: [
            { n: 1, v: ["Name", "Phone"] },
            { n: 2, v: ["Good", "01011112222"] },
            { n: 3, v: ["Bad", "12345"] }
          ]
        }
      ]
    });
  const { url } = JSON.parse(res.text);
  const preview = await agent.get(url);
  expect(preview.text).toContain(`${url}/failed.xlsx`);
  const dl = await agent.get(`${url}/failed.xlsx`).buffer(true).parse((r, cb) => {
    const chunks = [];
    r.on("data", (c) => chunks.push(c));
    r.on("end", () => cb(null, Buffer.concat(chunks)));
  });
  expect(dl.status).toBe(200);
  expect(dl.headers["content-type"]).toContain("spreadsheetml.sheet");
  expect(dl.body.slice(0, 2).toString()).toBe("PK");
});
