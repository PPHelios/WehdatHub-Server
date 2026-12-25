// tests/crm/recheck-faults.test.js — Faults from the staging recheck: area filters, the late tile, the daily limit page, money words.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const Leads = require("../../services/leads");
const { areaOf } = require("../../domain/unitFilters");
const ProjectNotes = require("../../domain/projectNotes");
const { moneyWords } = require("../../domain/dealMoney");

jest.setTimeout(90000);

let h;
const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];

beforeEach(async () => {
  h = await createHarness();
  await h.seedBroker("manager");
});
afterAll(closeHarness);

test("an area name is read as an area, and a New Cairo search covers its compounds", () => {
  expect(areaOf("الشيخ زايد")).toBe("sheikh_zayed");
  expect(areaOf("New Cairo")).toBe("new_cairo");
  expect(areaOf("nowhere at all")).toBeFalsy();
  expect(ProjectNotes.matchesPlace({ name: "Mivida", district: null, city: null }, ["new cairo"])).toBe(true);
});

test("money reads in Arabic without empty cents", () => {
  expect(moneyWords("0.00 EGP", false)).toBe("0 ج.م");
  expect(moneyWords("1250.50 USD", true)).toBe("1,250.50 USD");
});

test("the late tile counts what it opens when the list is filtered", async () => {
  const past = new Date(Date.now() - 3 * 86_400_000);
  await Leads.captureLead(h.pool, await row("broker"), { phones: "01012345678", name: "Late One" });
  await Leads.setFollowUp(h.pool, await row("broker"), "L-0001", { at: past, kind: "call", now: new Date(past.getTime() - 3_600_000) });
  const s = await signIn(h, "manager");
  const tile = async (url) => (await s.agent.get(url)).text.match(/data-counter="overdue"[\s\S]*?<b>(\d+)<\/b>/)[1];
  expect(await tile("/app/leads")).toBe("1");
  expect(await tile(`/app/leads?broker=${h.BROKERS.manager.id}`)).toBe("0");
});

test("a broker without the manager's pages gets an Arabic not-found page, not a bare line", async () => {
  const s = await signIn(h, "broker");
  const r = await s.agent.get("/app/library");
  expect(r.status).toBe(404);
  expect(r.text).toContain("الصفحة غير موجودة");
});
