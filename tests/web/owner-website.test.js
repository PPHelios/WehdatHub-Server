// tests/web/owner-website.test.js — The platform owner's website pages (/app/owner): each tab with data and when empty, a part
// that fails, who may open them, where old links land, and every form (problem states, targets, test mark, source).
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const { resetConfig } = require("../../config");
const Today = require("../../services/ownerToday");
const Quality = require("../../services/ownerQuality");

jest.setTimeout(120000);

const TABS = ["", "?tab=agencies", "?tab=money", "?tab=problems", "?tab=growth", "?tab=quality", "?tab=more"];
const SECTIONS = ["signups", "new", "stuck", "referrals", "announce", "settings", "plans", "leads", "market", "places"];

let h, owner;
beforeEach(async () => {
  h = await createHarness();
  process.env.OWNER_BROKER_IDS = h.BROKERS.admin.id;
  resetConfig();
  owner = await signIn(h, "admin");
});
afterEach(() => jest.restoreAllMocks());
afterAll(async () => {
  delete process.env.OWNER_BROKER_IDS;
  resetConfig();
  await closeHarness();
});

const get = (path) => owner.agent.get(`/app/owner${path}`);
const post = (path, body = {}) => owner.agent.post(`/app/owner${path}`).type("form").send({ _csrf: owner.csrf, ...body });
const sql = (q, args) => h.query(q, args);
const main = (text) => text.slice(text.indexOf("<main"), text.indexOf("</main>"));

async function seed() {
  await sql("UPDATE agencies SET is_test = false, approval = 'approved' WHERE id = $1", [h.AGENCY_A]);
  await sql("UPDATE agencies SET is_test = true WHERE id = $1", [h.AGENCY_B]);
  await sql("INSERT INTO payments (agency_id, kind, plan, months, amount_egp, reference, status) VALUES ($1, 'plan', 'solo', 1, 199, 'WEB-PEND', 'pending')", [h.AGENCY_A]);
  await sql("INSERT INTO error_events (kind, source, fingerprint, message, stack, path, agency_id, broker_id) VALUES ('error', 'web', 'fp-web', 'boom on save', 'at save (a.js:1)', '/app/units/new', $1, $2)", [h.AGENCY_A, h.BROKERS.broker.id]);
  await sql("INSERT INTO error_events (kind, source, fingerprint, message, agency_id, broker_id) VALUES ('report', 'app', 'fp-rep', 'photos do not load', $1, $2)", [h.AGENCY_A, h.BROKERS.broker.id]);
}

test("every tab and More section opens when empty and with data, in both languages, with no failed part and no inline style", async () => {
  for (const filled of [false, true]) {
    if (filled) await seed();
    for (const lang of ["ar", "en"]) {
      await sql("UPDATE brokers SET preferred_lang = $2 WHERE id = $1", [h.BROKERS.admin.id, lang]);
      owner = await signIn(h, "admin");
      for (const path of [...TABS, ...SECTIONS.map((s) => `?tab=more&section=${s}`), `/agencies/${h.AGENCY_A}`, `/agencies/${h.AGENCY_B}`]) {
        const res = await get(path);
        expect([path, res.status]).toEqual([path, 200]);
        expect([path, res.text.match(/data-part-failed="[^"]*"/g)]).toEqual([path, null]);
        expect(main(res.text)).not.toMatch(/\sstyle=|undefined|NaN|\[object/);
      }
    }
  }
}, 240000);

test("each tab shows its own data and leads somewhere", async () => {
  await seed();
  const today = (await get("?lang=en")).text;
  expect(today).toContain('id="owner-inbox"');
  expect(today.match(/data-kpi="/g)).toHaveLength(8);
  for (const [, href] of main(today).matchAll(/class="ui-metric-link" href="([^"]+)"/g)) expect((await owner.agent.get(href.replace(/&amp;/g, "&"))).status).toBe(200);
  expect(today).not.toContain('id="error-log"');
  const agencies = (await get("?tab=agencies&lang=en")).text;
  expect(agencies).toContain(`href="/app/owner/agencies/${h.AGENCY_A}"`);
  expect(agencies).toContain("data-test-agency");
  const money = (await get("?tab=money&lang=en")).text;
  expect(money).toContain('data-payment="WEB-PEND"');
  expect(money).toMatch(/payments\/\d+\/confirm" data-confirm="[^"]+/);
  const problems = (await get("?tab=problems&lang=en")).text;
  for (const text of ["boom on save", "photos do not load", "at save (a.js:1)"]) expect(problems).toContain(text);
  expect((await get("?tab=problems&kind=report&lang=en")).text).not.toContain("boom on save");
});

test("every place a need can lead to on the website opens", async () => {
  for (const [id, target] of Object.entries(Today.NEED_TARGETS)) {
    if (!target.path) continue;
    let res = await owner.agent.get(target.path.split("#")[0]);
    if (res.status === 302) res = await owner.agent.get(res.headers.location);
    expect([id, res.status]).toEqual([id, 200]);
  }
});

test("a part that fails shows a note in its place and the rest of the page stays", async () => {
  jest.spyOn(Quality, "load").mockRejectedValue(new Error("no numbers"));
  const res = await get("?tab=quality&lang=en");
  expect(res.status).toBe(200);
  expect(res.text).toContain('data-part-failed="quality"');
  expect(res.text).toContain('id="delivery"');
});

test("a failing trend leaves the eight numbers and the needs on Today", async () => {
  jest.spyOn(require("../../services/ownerMoney"), "trend").mockRejectedValue(new Error("no trend"));
  const res = await get("?lang=en");
  expect(res.status).toBe(200);
  expect(res.text).toContain('data-part-failed="trend"');
  expect(res.text.match(/data-kpi="/g)).toHaveLength(8);
  expect(res.text).toContain('id="owner-inbox"');
});

test("only the platform owner: everyone else gets 404 on pages and forms, and a form needs its token", async () => {
  await seed();
  const broker = await signIn(h, "broker");
  const id = h.AGENCY_A;
  for (const path of [...TABS, `/agencies/${id}`, "?tab=more&section=settings"]) expect([path, (await broker.agent.get(`/app/owner${path}`)).status]).toEqual([path, 404]);
  for (const path of ["/problems", "/targets", `/agencies/${id}/test`, `/agencies/${id}/source`]) {
    const res = await broker.agent.post(`/app/owner${path}`).type("form").send({ _csrf: broker.csrf, key: "e:fp-web", state: "fixed", on: "1", source: "google", paying: "3" });
    expect([path, res.status]).toEqual([path, 404]);
    expect([path, (await owner.agent.post(`/app/owner${path}`).type("form").send({ on: "1" })).status]).toEqual([path, 403]);
  }
  expect(await sql("SELECT 1 FROM error_states")).toHaveLength(0);
  expect((await sql("SELECT is_test, signup_source FROM agencies WHERE id = $1", [id]))[0]).toEqual({ is_test: false, signup_source: null });
});

test("old tab links land on the closest new place, and the page knows where each moved part went", async () => {
  const lands = { overview: "/app/owner", health: "/app/owner?tab=quality", market: "/app/owner?tab=more&section=leads", admin: "/app/owner?tab=more", errors: "/app/owner?tab=problems&kind=error", reports: "/app/owner?tab=problems&kind=report" };
  for (const [tab, to] of Object.entries(lands)) {
    const res = await get(`?tab=${tab}`);
    expect([tab, res.status, res.headers.location]).toEqual([tab, 302, to]);
  }
  for (const tab of ["agencies", "money", "nonsense"]) expect((await get(`?tab=${tab}`)).status).toBe(200);
  expect((await get(`?an_agency=${h.AGENCY_A}`)).headers.location).toBe(`/app/owner?tab=more&section=market&an_agency=${h.AGENCY_A}`);
  const moved = JSON.parse((await get("")).text.match(/data-hash-places="([^"]+)"/)[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
  // Every part named there is on the page it points to.
  for (const part of ["places", "announce", "stuck", "referrals", "payments", "agencies", "error-log", "delivery", "new-agency", "lead-intake", "targets", "credit-plans"]) {
    if (part === "payments" || part === "delivery") await seed().catch(() => {});
    expect([part, typeof moved[part]]).toEqual([part, "string"]);
    expect([part, (await owner.agent.get(moved[part])).text.includes(`id="${part}"`)]).toEqual([part, true]);
  }
});

test("problems: fixed, ignored and open again, and the answer returns to where it was asked", async () => {
  await seed();
  const state = async () => (await sql("SELECT state FROM error_states WHERE fingerprint = 'fp-web'"))[0]?.state || null;
  let res = await post("/problems", { key: "e:fp-web", state: "fixed", back: "/app/owner?tab=problems&kind=error" });
  expect([res.status, res.headers.location]).toEqual([303, "/app/owner?tab=problems&kind=error&saved=fixed"]);
  expect(await state()).toBe("fixed");
  expect((await get("?tab=problems&kind=error&saved=fixed&lang=en")).text).toContain("Closed. You hear about it if it comes back.");
  expect((await get("?tab=problems&state=closed&lang=en")).text).toContain("boom on save");
  await post("/problems", { key: "e:fp-web", state: "open" });
  expect(await state()).toBe(null);
  res = await post("/problems", { key: "e:fp-web", state: "ignored", back: "https://example.com/" });
  expect(res.headers.location).toBe("/app/owner?tab=problems&saved=ignored");
  expect(await state()).toBe("ignored");
  expect((await post("/problems", { key: "e:none", state: "fixed" })).status).toBe(404);
  expect((await post("/problems", { key: "e:fp-web", state: "gone" })).status).toBe(422);
});

test("targets are saved and shown; a bad number keeps what was typed", async () => {
  const ok = await post("/targets", { paying: "5", uptime: "99", at_risk: "" });
  expect([ok.status, ok.headers.location]).toEqual([303, "/app/owner?tab=more&section=settings&saved=1#targets"]);
  expect(await Today.targets(h.pool)).toMatchObject({ paying: 5, uptime: 99 });
  expect((await get("?tab=more&section=settings")).text).toMatch(/value="5" name="paying"/);
  const bad = await post("/targets", { paying: "-4" });
  expect(bad.status).toBe(422);
  expect(bad.text).toMatch(/value="-4" name="paying"/);
  expect(await Today.targets(h.pool)).toMatchObject({ paying: 5 });
});

test("the test switch and the source are on the agency page, and a test agency leaves the numbers and the plan chart", async () => {
  await seed();
  const page = (await get(`/agencies/${h.AGENCY_A}?lang=en`)).text;
  expect(page).toContain('data-test-switch="0"');
  expect(page).toMatch(/agencies\/[^"]+\/plan" class="stack" data-confirm="/);
  expect(page).toMatch(/agencies\/[^"]+\/suspend" data-confirm="/);
  let res = await post(`/agencies/${h.AGENCY_A}/source`, { source: "google" });
  expect(res.status).toBe(303);
  expect((await post(`/agencies/${h.AGENCY_A}/source`, { source: "radio" })).status).toBe(422);
  res = await post(`/agencies/${h.AGENCY_A}/test`, { on: "1" });
  expect(res.status).toBe(303);
  expect((await sql("SELECT is_test, signup_source FROM agencies WHERE id = $1", [h.AGENCY_A]))[0]).toEqual({ is_test: true, signup_source: "google" });
  expect((await get(`/agencies/${h.AGENCY_A}`)).text).toContain('data-test-switch="1"');
  const money = (await get("?tab=money&lang=en")).text;
  expect(money).not.toContain('data-payment="WEB-PEND"');
  expect((await get("?tab=agencies&lang=en")).text).not.toContain('id="plan-mix"');
  // An unticked switch turns the mark off.
  await post(`/agencies/${h.AGENCY_A}/test`);
  expect((await sql("SELECT is_test FROM agencies WHERE id = $1", [h.AGENCY_A]))[0].is_test).toBe(false);
});
