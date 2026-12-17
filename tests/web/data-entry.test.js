// tests/web/data-entry.test.js — the data entry role on the website, and the six-digit code sign-in
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const { signIn, preOf, csrfOf } = require("../harness/web");
const WebAuth = require("../../lib/webAuth");

jest.setTimeout(60000);

let h;
beforeEach(async () => {
  h = await createHarness();
  await h.pool.query("UPDATE brokers SET role = 'data_entry' WHERE id = $1", [h.BROKERS.colleague.id]);
});
afterAll(closeHarness);

test("data entry lands on units and is kept out of leads and imports", async () => {
  const { agent } = await signIn(h, h.BROKERS.colleague);
  const home = await agent.get("/app/");
  expect(home.status).toBe(303);
  expect(home.headers.location).toBe("/app/units");
  const units = await agent.get("/app/units").expect(200);
  expect(units.text).toContain("added=week");
  await h.insertListing({ code: "MY-ENTRY", broker_id: h.BROKERS.colleague.id });
  await h.insertListing({ code: "OTHER-ENTRY", broker_id: h.BROKERS.broker.id });
  const own = await agent.get("/app/units?added=week").expect(200);
  expect(own.text).toContain("MY-ENTRY");
  expect(own.text).not.toContain("OTHER-ENTRY");
  expect((await agent.get("/app/leads")).status).toBe(303);
  expect((await agent.get("/app/deals")).status).toBe(303);
});

test("data entry gets the place list the add-unit box asks for", async () => {
  const { agent } = await signIn(h, h.BROKERS.colleague);
  // Before the fix both answered 303 to /app/units, so the box only offered "request a new place".
  for (const url of ["/app/places/box?q=mivida", "/app/places/suggest?q=mivida"]) {
    const res = await agent.get(url);
    expect(res.status).toBe(200);
    expect(Array.isArray(JSON.parse(res.text).items)).toBe(true);
  }
  // The feature half of the box comes from the dictionary, not the place cache shared across tests.
  const box = await agent.get("/app/places/box?q=" + encodeURIComponent("مربية"));
  expect(JSON.parse(box.text).items).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "feature", key: "nanny_room" })]));
});

test("a code typed on the website signs the broker in once", async () => {
  const agent = request.agent(h.app.app);
  const pre = preOf((await agent.get("/app/login")).text);
  const code = await WebAuth.issueLoginCode(h.pool, h.BROKERS.broker);
  const bad = await agent.post("/app/login/code").type("form").send({ _csrf: pre, phone: h.BROKERS.broker.phone, code: "000000" === code ? "111111" : "000000" });
  expect(bad.status).toBe(422);
  const ok = await agent.post("/app/login/code").type("form").send({ _csrf: preOf(bad.text), phone: h.BROKERS.broker.phone, code });
  expect(ok.status).toBe(303);
  const again = await agent.post("/app/login/code").type("form").send({ _csrf: preOf(ok.text) || pre, phone: h.BROKERS.broker.phone, code });
  expect(again.status).toBe(422);
});

test("data entry sees only its own places: no Today or Leads tab, the plus adds a unit, and the More page lists only allowed links", async () => {
  const { agent } = await signIn(h, h.BROKERS.colleague);
  const page = (await agent.get("/app/units")).text;
  expect(page).not.toContain('data-tab="home"');
  expect(page).not.toContain('data-tab="leads"');
  expect(page).toContain('class="fab" href="/app/units/new"');
  const more = (await agent.get("/app/more")).text;
  const moreList = more.replace(/<nav class="tabbar[\s\S]*?<\/nav>/, "").replace(/<nav class="sidemenu[\s\S]*?<\/nav>/, "");
  expect(moreList).not.toContain('href="/app/units"');
  expect(moreList).not.toContain('href="/app/owners"');
  expect(more).not.toContain('href="/app/deals"');
  expect(page).toContain('data-tab="owners"');
  expect(more).not.toContain('href="/app/owner"');
  expect(more).not.toContain('href="/app/leads/import"');
  expect((await agent.get("/app/owners")).status).toBe(200);
});

test("data entry can create a share link for a unit in its agency", async () => {
  const listing = await h.insertListing({ code: "DE-SHARE-1", broker_id: h.BROKERS.broker.id });
  const { agent } = await signIn(h, h.BROKERS.colleague);
  const csrf = csrfOf((await agent.get("/app/units")).text);
  const res = await agent.post(`/app/units/${listing.code}/share`).type("form").send({ lang: "ar", _csrf: csrf });
  expect(res.status).toBe(200);
  expect(res.text).toContain("DE-SHARE-1");
  const links = await h.query("SELECT count(*)::int AS n FROM share_links WHERE listing_id = $1", [listing.id]);
  expect(links[0].n).toBeGreaterThan(0);
});

test("data entry sees every owner except VIP ones, on the owners page", async () => {
  await h.query("INSERT INTO unit_owners (agency_id, name, phones, is_private) VALUES ($1, 'Plain Owner', ARRAY['201011111111'], false)", [h.AGENCY_A]);
  await h.query("INSERT INTO unit_owners (agency_id, name, phones, is_private) VALUES ($1, 'VIP Owner', ARRAY['201022222222'], true)", [h.AGENCY_A]);
  const { agent } = await signIn(h, h.BROKERS.colleague);
  const page = (await agent.get("/app/owners")).text;
  expect(page).toContain("Plain Owner");
  expect(page).not.toContain("VIP Owner");
});

test("data entry can edit any non-VIP owner, but not a VIP one", async () => {
  const plain = (await h.query("INSERT INTO unit_owners (agency_id, name, phones, is_private) VALUES ($1, 'Editable Owner', ARRAY['201033333333'], false) RETURNING id", [h.AGENCY_A]))[0].id;
  const vip = (await h.query("INSERT INTO unit_owners (agency_id, name, phones, is_private) VALUES ($1, 'Hidden VIP', ARRAY['201044444444'], true) RETURNING id", [h.AGENCY_A]))[0].id;
  const UnitOwners = require("../../services/unitOwners");
  const data = { ...h.BROKERS.colleague, role: "data_entry" };
  expect(await UnitOwners.canEditOwner(h.pool, data, plain)).toBe(true);
  expect(await UnitOwners.canEditOwner(h.pool, data, vip)).toBe(false);
});

test("a VIP owner is fully hidden from data entry: no list entry, no profile page, no edit", async () => {
  const vip = (await h.query("INSERT INTO unit_owners (agency_id, name, phones, is_private) VALUES ($1, 'Locked VIP', ARRAY['201055555555'], true) RETURNING id", [h.AGENCY_A]))[0].id;
  const { agent } = await signIn(h, h.BROKERS.colleague);
  expect((await agent.get("/app/owners")).text).not.toContain("Locked VIP");
  expect((await agent.get(`/app/owners/${vip}`)).status).toBe(404);
  const csrf = csrfOf((await agent.get("/app/units")).text);
  const edit = await agent.post(`/app/owners/${vip}`).type("form").send({ name: "Renamed", _csrf: csrf });
  expect(edit.status).toBeGreaterThanOrEqual(400);
  const [row] = await h.query("SELECT name FROM unit_owners WHERE id = $1", [vip]);
  expect(row.name).toBe("Locked VIP");
});

test("the laptop side menu lists the role's own places: data entry has no Leads or Deals, a broker has no Team, a team lead gets Team instead of Units", async () => {
  const Html = require("../../web/html");
  const side = (role) => String(Html.sideMenu({ role, agency_id: "a" }, "home", "en"));
  expect(side("data_entry")).not.toContain('href="/app/leads"');
  expect(side("data_entry")).not.toContain('href="/app/deals"');
  expect(side("data_entry")).toContain('href="/app/units"');
  expect(side("broker")).not.toContain('href="/app/team"');
  expect(side("broker")).toContain('href="/app/units"');
  expect(side("team_lead")).toContain('href="/app/team"');
  expect(side("manager")).toContain('href="/app/dashboard"');
  expect(side("broker")).not.toContain('href="/app/dashboard"');
});
