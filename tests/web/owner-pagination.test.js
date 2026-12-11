// tests/web/owner-pagination.test.js — P14: the owner's long lists page in plain links (no JS), 25 a page, keeping the tab and other query values.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const { resetConfig } = require("../../config");

jest.setTimeout(90000);

let h, agent;
beforeAll(async () => {
  h = await createHarness();
  process.env.OWNER_BROKER_IDS = h.BROKERS.admin.id;
  resetConfig();
  for (let i = 0; i < 28; i++) await h.query("INSERT INTO agencies (name, phone) VALUES ($1, $2)", [`Pager Co ${String(i).padStart(2, "0")}`, `02300000${String(i).padStart(2, "0")}`]);
  ({ agent } = await signIn(h, "admin"));
});
afterAll(async () => {
  delete process.env.OWNER_BROKER_IDS;
  resetConfig();
  await closeHarness();
});

const foot = (t, k) => (t.match(new RegExp(`data-pager="${k}">.*?</div>`, "s")) || [""])[0];
const rows = (t) => (t.match(/data-agency-row="/g) || []).length;

test("agencies: 25 a page, range text, next link keeps tab and other params", async () => {
  const p1 = (await agent.get("/app/owner?lang=en&period=7d")).text;
  expect(rows(p1)).toBe(25);
  expect(p1).toContain("Showing 1–25 of 30");
  expect(foot(p1, "ag")).toMatch(/data-pager-next href="[^"]*tab=agencies[^"]*ag_page=2[^"]*#agencies"/);
  expect(p1).toContain("period=7d");
  expect(foot(p1, "ag")).not.toContain("data-pager-prev");
  const p2 = (await agent.get("/app/owner?lang=en&ag_page=2&tab=agencies")).text;
  expect(rows(p2)).toBe(5);
  expect(p2).toContain("Showing 26–30 of 30");
  expect(foot(p2, "ag")).toContain("data-pager-prev");
  expect(foot(p2, "ag")).not.toContain("data-pager-next");
  expect(p2).toContain("Agencies (30)");
});

test("bad or huge page numbers clamp; Arabic shows the Arabic range", async () => {
  expect(rows((await agent.get("/app/owner?ag_page=abc")).text)).toBe(25);
  expect(rows((await agent.get("/app/owner?ag_page=-4")).text)).toBe(25);
  const last = (await agent.get("/app/owner?ag_page=9999")).text;
  expect(rows(last)).toBe(5);
  expect((await agent.get("/app/owner?ag_page=2&lang=ar")).text).toContain("عرض 26–30 من 30");
});

test("a short list shows no pager", async () => {
  const t = (await agent.get("/app/owner")).text;
  expect(t).not.toContain('data-pager="err"');
  expect(t).not.toContain('data-pager="stuck"');
});
