// tests/crm/erase-all-tables.test.js — P3-01: after an erase and after the retention sweep, the client's name and phone
// are in no table (portal enquiries, lease tenants and cold-call rows included), and another agency's rows that carry
// the same phone are never read or changed.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const Leads = require("../../services/leads");
const Privacy = require("../../services/privacy");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

const NAME = "Zebulon Sentinelson";
const PHONE = "01098761234";
const E164 = "+201098761234";
const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];

async function seed() {
  const broker = await row("broker");
  const lead = (await Leads.captureLead(h.pool, broker, { phones: PHONE, name: NAME })).lead;
  const A = h.AGENCY_A;
  const B = h.AGENCY_B;
  await h.query("INSERT INTO portal_enquiries (agency_id, portal, client_name, link, phone_e164, lead_id, status) VALUES ($1, 'p', $2, 'https://x.test/1', $3, $4, 'assigned')", [A, NAME, E164, lead.id]);
  // Same phone, no link yet: still this client's data in this agency.
  await h.query("INSERT INTO portal_enquiries (agency_id, portal, client_name, link, phone_e164) VALUES ($1, 'p', $2, 'https://x.test/2', $3)", [A, NAME, E164]);
  const unit = await h.insertListing({ code: "ER-1" });
  await h.query("INSERT INTO leases (agency_id, listing_id, tenant_name, tenant_lead_id, start_date, months) VALUES ($1, $2, $3, $4, '2026-01-01', 12)", [A, unit.id, NAME, lead.id]);
  const [sheet] = await h.query("INSERT INTO cold_call_sheets (agency_id, title) VALUES ($1, 'S') RETURNING id", [A]);
  await h.query("INSERT INTO cold_call_rows (agency_id, sheet_id, row_num, name, phone_e164, converted_lead_id) VALUES ($1, $2, 1, $3, '+201555555555', $4)", [A, sheet.id, NAME, lead.id]);
  // Another agency holds the same person: must stay exactly as it is.
  await h.query("INSERT INTO portal_enquiries (agency_id, portal, client_name, link, phone_e164) VALUES ($1, 'p', $2, 'https://x.test/3', $3)", [B, NAME, E164]);
  const [bSheet] = await h.query("INSERT INTO cold_call_sheets (agency_id, title) VALUES ($1, 'S') RETURNING id", [B]);
  await h.query("INSERT INTO cold_call_rows (agency_id, sheet_id, row_num, name, phone_e164) VALUES ($1, $2, 1, $3, $4)", [B, bSheet.id, NAME, E164]);
  return lead;
}

/** Every agency-A row of every table that still shows the name or the number (audit and hash tables excluded). */
async function leaks() {
  const tables = (await h.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'")).map((t) => t.table_name);
  const found = [];
  for (const t of tables) {
    if (["operation_logs", "lead_erasures"].includes(t)) continue;
    const cols = (await h.query("SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1", [t])).map((c) => c.column_name);
    const scope = cols.includes("agency_id") ? "AND agency_id = $3" : "";
    const params = [`%${NAME}%`, "%1098761234%"].concat(scope ? [h.AGENCY_A] : []);
    const r = await h.query(`SELECT 1 FROM ${t} x WHERE (x::text ILIKE $1 OR x::text ILIKE $2) ${scope} LIMIT 1`, params);
    if (r.length) found.push(t);
  }
  return found;
}

const rivalIntact = async () => {
  const pe = await h.query("SELECT client_name, phone_e164 FROM portal_enquiries WHERE agency_id = $1", [h.AGENCY_B]);
  const cc = await h.query("SELECT name, phone_e164 FROM cold_call_rows WHERE agency_id = $1", [h.AGENCY_B]);
  expect(pe).toEqual([{ client_name: NAME, phone_e164: E164 }]);
  expect(cc).toEqual([{ name: NAME, phone_e164: E164 }]);
};

test("erase: name and phone are in no table afterwards; the other agency's rows are untouched", async () => {
  const lead = await seed();
  expect(await leaks()).toEqual(expect.arrayContaining(["portal_enquiries", "leases", "leads"]));
  expect((await Privacy.eraseLead(h.pool, await row("admin"), lead.id, { confirm: "1234" })).ok).toBe(true);
  expect(await leaks()).toEqual([]);
  await rivalIntact();
  // The agency-A rows themselves stay (only the personal data goes).
  expect(await h.query("SELECT 1 FROM portal_enquiries WHERE agency_id = $1", [h.AGENCY_A])).toHaveLength(2);
  expect(await h.query("SELECT 1 FROM leases")).toHaveLength(1);
});

test("retention sweep: same guarantee, and the other agency's rows are untouched", async () => {
  const lead = await seed();
  await h.query("UPDATE leads SET last_activity_at = '2025-01-01T00:00:00Z' WHERE id = $1", [lead.id]);
  await h.query("UPDATE leases SET start_date = '2024-01-01'"); // ended: a running lease keeps its tenant
  const r = await Privacy.retentionSweep(h.pool, { now: new Date("2026-10-25T08:00:00Z") });
  expect(r.erased).toBe(1);
  expect(await leaks()).toEqual([]);
  await rivalIntact();
});

test("a manager of the other agency cannot erase or read this client", async () => {
  const lead = await seed();
  const rival = await row("rival");
  expect((await Privacy.eraseLead(h.pool, { ...rival, role: "admin" }, lead.id, { confirm: "1234" })).error).toBe("not_found");
  expect(await h.query("SELECT 1 FROM leads WHERE id = $1", [lead.id])).toHaveLength(1);
  expect(await h.query("SELECT 1 FROM portal_enquiries WHERE agency_id = $1 AND client_name IS NOT NULL", [h.AGENCY_A])).toHaveLength(2);
});
