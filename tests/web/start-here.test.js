// "Start here" on Home (services/dailyList.js): order, one row per lead, one button, and what finishes a row.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");

jest.setTimeout(120000);
let h;
let broker;
const Leads = () => require("../../services/leads");
const Daily = () => require("../../services/dailyList");
const person = async (key) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[key].id]))[0];
const lead = async (name, n, set = "") => {
  const { lead: l } = await Leads().captureLead(h.pool, broker, { name, phones: `0103412${String(n).padStart(4, "0")}` });
  await h.query(`UPDATE leads SET last_contact_at = ${name === "New one" ? "NULL" : "now() - interval '9 days'"}, stage = '${name === "Late showing" ? "viewing" : name === "New one" ? "new" : "contacted"}' ${set ? `, ${set}` : ""} WHERE id = $1`, [l.id]);
  return l;
};
const list = async (key = "broker", scope = null) => Daily().shown(await Daily().forHome(h.pool, { ...(await person(key)), preferred_lang: "en" }, new Date(), scope), null);

beforeAll(async () => {
  h = await createHarness();
  broker = await person("broker");
  await h.query("UPDATE leads SET stage = 'lost' WHERE assigned_broker_id = $1", [broker.id]);
});
afterAll(closeHarness);

test("late first, then new, then clients who reopened an offer; each lead once with one reason and one button", async () => {
  const LATE = "follow_up_kind = 'call', follow_up_status = 'open', next_follow_up_at = now() - interval '3 days'";
  await lead("Late and hot", 1, `${LATE}, hot_at = now()`);
  await lead("Hot one", 2, "hot_at = now()");
  await lead("New one", 3, "next_follow_up_at = NULL");
  await lead("Late showing", 4, "follow_up_kind = 'viewing', follow_up_status = 'open', next_follow_up_at = now() - interval '1 day'");
  const { items, more, summary } = await list();
  expect(summary).toBe("4 clients are waiting for you");
  expect(items.map((i) => i.name)).toEqual(["Late and hot", "Late showing", "New one", "Hot one"]);
  expect(items.map((i) => i.action)).toEqual(["call", "result", "call", "call"]);
  expect(items.every((i) => i.reason && i.actionLabel)).toBe(true);
  expect(more).toBe(0);
  expect(items[0].details[0]).toBe("Opened your offer several times"); // what else is due, inside the row
});

test("a long late list still leaves room for new leads and never passes five", () => {
  const rows = [...Array.from({ length: 30 }, (_, i) => ({ kind: "late_call", ref: i })), { kind: "new", ref: 100 }, { kind: "hot", ref: 101 }];
  const kept = Daily().trim(rows);
  expect(kept).toHaveLength(5);
  expect(kept.slice(-2).map((r) => r.ref)).toEqual([100, 101]);
  expect(kept[0].ref).toBe(0);
});

test("the page shows the row; finishing it removes it and Undo brings it back", async () => {
  const { agent, csrf } = await signIn(h, "broker");
  const row = (page, ref) => page.text.includes(`data-start="late_call:${ref}"`);
  const late = (await list()).items[0];
  const n = Number(late.ref.replace(/\D/g, ""));
  expect(row(await agent.get("/app/").expect(200), n)).toBe(true);
  const done = await agent.post(`/app/leads/${late.ref}/follow-up/done`).set("HX-Request", "true").type("form").send({ _csrf: csrf, version: late.version, home: "1" }).expect(204);
  const { undo } = JSON.parse(done.headers["hx-trigger"]).homeChanged;
  expect(row(await agent.get("/app/"), n)).toBe(false);
  await agent.post(undo.url).set("HX-Request", "true").type("form").send({ _csrf: csrf, event: undo.event, home: "1" }).expect(204);
  expect(row(await agent.get("/app/"), n)).toBe(true);
});

test("a manager sees late calls by broker with Reassign, not the brokers' clients; the app gets the same rows", async () => {
  const start = await list("admin");
  expect(start.kind).toBe("brokers");
  expect(start.items[0]).toMatchObject({ broker: broker.id, action: "reassign", count: 1 });
  const { agent } = await signIn(h, "admin");
  const page = await agent.get("/app/").expect(200);
  expect(page.text).toContain(`/app/leads?tab=overdue_calls&amp;broker=${broker.id}`);
});

test("data entry gets items to review and units to confirm, never a client", async () => {
  await require("../../services/reviewList").add(h.pool, broker, { text: "Flat for sale" });
  await h.query("UPDATE listings SET confirmed_at = now() - interval '40 days', updated_at = now() - interval '40 days', created_at = now() - interval '40 days' WHERE agency_id = $1 AND status = 'active'", [h.AGENCY_A]);
  const start = await Daily().forHome(h.pool, { ...broker, role: "data_entry", preferred_lang: "en" });
  expect(start.kind).toBe("entry");
  expect(start.items.length).toBeGreaterThan(0);
  expect(start.items.every((i) => ["unit", "review"].includes(i.kind) && !i.phone)).toBe(true);
});

test("a new lead on the live card is not repeated, and the next ones take its place", () => {
  const start = { kind: "people", items: [..."1234567"].map((n) => ({ kind: n < 6 ? "new" : "hot", ref: `L-${n}` })), more: 0 };
  const live = { kind: "countdown", items: [..."12345"].map((n) => ({ ref: `L-${n}` })) };
  expect(Daily().shown(start, live).items.map((i) => i.ref)).toEqual(["L-6", "L-7"]);
  expect(Daily().shown({ ...start, lang: "en" }, null)).toMatchObject({ summary: "5 to start with, 7 due in total", items: { length: 5 } });
});
