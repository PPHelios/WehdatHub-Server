// tests/web/owner-needs.test.js — The owner page's trial tiles (Overview and Agencies) and the "Needs you" card (Overview):
// the numbers come from the database, a row shows only when its count is above zero, and the empty state says so.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const { resetConfig } = require("../../config");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterEach(() => {
  delete process.env.OWNER_BROKER_IDS;
  resetConfig();
});
afterAll(closeHarness);

const asPlatformOwner = async () => {
  process.env.OWNER_BROKER_IDS = h.BROKERS.admin.id;
  resetConfig();
  return signIn(h, "admin");
};
const tile = (html, key) => (html.match(new RegExp(`data-trial-tile="${key}"[\\s\\S]*?ui-kpi-val">(\\d+)<`)) || [])[1];

test("quiet day: the tiles show zero on Overview and Agencies, and the inbox says nothing needs the owner", async () => {
  const s = await asPlatformOwner();
  const page = await s.agent.get("/app/owner?lang=en");
  expect(page.status).toBe(200);
  expect(page.text.match(/id="trial-tiles"/g)).toHaveLength(2);
  expect(tile(page.text, "on-trial")).toBe("0");
  expect(page.text).toContain('id="owner-inbox"');
  expect(page.text).toContain("Nothing needs you");
  expect(page.text).not.toMatch(/data-need="/);
});

test("a trial agency counts as on trial and ending soon, and a waiting payment gets one row with a link", async () => {
  await h.query("UPDATE agencies SET trial_ends_at = NOW() + interval '2 days', paid_until = NULL, pilot = false, approval = 'approved' WHERE id = $1", [h.AGENCY_A]);
  await h.query("INSERT INTO payments (agency_id, kind, plan, months, amount_egp, reference, status) VALUES ($1, 'plan', 'office', 1, 199, 'NEEDS-1', 'pending')", [h.AGENCY_A]);
  const s = await asPlatformOwner();
  const page = (await s.agent.get("/app/owner?lang=en")).text;
  expect(tile(page, "on-trial")).toBe("1");
  expect(tile(page, "ending")).toBe("1");
  expect(tile(page, "ended")).toBe("0");
  expect(page).toMatch(/data-need="payments"[\s\S]*?href="\/app\/owner\?tab=money#payments"[\s\S]*?<b dir="ltr">1<\/b>/);
  expect(page).not.toMatch(/data-need="stuck"/);
  expect(page).not.toContain("Nothing needs you");
});

test("Arabic page: the same tiles and inbox in Egyptian Arabic", async () => {
  const s = await asPlatformOwner();
  const page = (await s.agent.get("/app/owner?lang=ar")).text;
  expect(page).toContain("محتاج منك");
  expect(page).toContain("مفيش حاجة محتاجاك دلوقتي");
});

test("waiting search words add an inbox row but no second Search review link", async () => {
  await h.query("INSERT INTO search_aliases (term, target, kind, status) VALUES ('مفيده', 'شقه', 'type', 'pending')");
  const s = await asPlatformOwner();
  const page = (await s.agent.get("/app/owner?lang=en")).text;
  expect(page).toMatch(/data-need="searches"/);
  expect(page.replace(/<nav class="sidemenu"[\s\S]*?<\/nav>/, "").match(/href="\/app\/owner\/searches"/g) || []).toHaveLength(1);
});
