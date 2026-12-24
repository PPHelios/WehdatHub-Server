// The speed check: each main page may ask the database a limited number of times, and no more as an agency grows.
// A page that starts asking once per row (or per client request) fails here before it gets slow for a real agency.
// When a change really needs more, raise that page's limit in the table below and say why.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const WebAuth = require("../../lib/webAuth");
const Leads = require("../../services/leads");
const Requests = require("../../services/leadRequests");

jest.setTimeout(120000);
afterAll(() => closeHarness());

const SMALL = 2;
const LARGE = 24;
const GROWTH = 3; // queries a page may add between the small and the large agency

async function fill(h, size) {
  const row = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]))[0];
  for (let i = 1; i <= size; i++) {
    await h.insertListing({ code: `HP-${i}`, compound: "Hyde Park", price_value: 8000000 + i * 1000 });
    const lead = (await Leads.captureLead(h.pool, row, { phones: `010${String(10000000 + i)}`, name: `Client ${i}` })).lead;
    await Requests.saveRequest(h.pool, row, lead.id, { listing_type: "sale", places: [{ kind: "compound", key: "hyde_park" }], price_max: 9000000 + i * 1000 });
  }
}

function counting(pool) {
  const counter = { n: 0 };
  const wrap = (target) => {
    const query = target.query;
    target.query = function (...args) {
      counter.n += 1;
      return query.apply(this, args);
    };
    return () => { target.query = query; };
  };
  const undo = [wrap(pool)];
  const connect = pool.connect;
  pool.connect = async function (...args) {
    const client = await connect.apply(this, args);
    const restore = wrap(client);
    const release = client.release;
    client.release = function (...r) {
      restore();
      client.release = release;
      return release.apply(this, r);
    };
    return client;
  };
  counter.stop = () => { undo.forEach((f) => f()); pool.connect = connect; };
  return counter;
}

const PAGES = [
  // who, name, path, the most queries it may make
  ["broker", "home", "/app/", 62],
  ["broker", "units", "/app/units", 13],
  ["broker", "unit", "/app/units/HP-1", 12],
  ["broker", "unit clients", "/app/units/HP-1/wanted", 11],
  ["broker", "search", "/app/search?q=" + encodeURIComponent("شقة للبيع"), 18],
  ["broker", "leads", "/app/leads", 16],
  ["broker", "lead", "/app/leads/L-0001", 23],
  ["admin", "home (manager)", "/app/", 48],
  ["admin", "dashboard", "/app/dashboard", 69], // +6, fixed: commission numbers, monthly trend, team comparison, ad spend
  ["broker", "app home", "/api/v1/today/home", 62],
  ["broker", "app today", "/api/v1/today", 21],
  ["broker", "app units", "/api/v1/units", 9],
  ["broker", "app unit", "/api/v1/units/HP-1", 12],
  ["broker", "app unit clients", "/api/v1/units/HP-1/matching-leads", 12],
  ["broker", "app leads", "/api/v1/leads", 11]
];

async function measure(size) {
  const h = await createHarness();
  await fill(h, size);
  const agents = {};
  for (const who of ["broker", "admin"]) {
    const web = await signIn(h, who);
    const b = h.BROKERS[who];
    const session = await WebAuth.createSession(h.pool, { id: b.id, agency_id: b.agency_id });
    agents[who] = { web: web.agent, bearer: `Bearer ${session.sid || session}` };
  }
  const counts = {};
  for (const [who, name, path] of PAGES) {
    const call = () => path.startsWith("/api/") ? request(h.app.app).get(path).set("Authorization", agents[who].bearer) : agents[who].web.get(path);
    await call(); // the first visit fills caches
    const counter = counting(h.pool);
    const res = await call();
    counter.stop();
    expect([name, res.status]).toEqual([name, 200]);
    counts[name] = counter.n;
  }
  return counts;
}

test("main pages do a limited amount of database work, the same for a small and a large agency", async () => {
  const small = await measure(SMALL);
  const large = await measure(LARGE);
  const grown = PAGES.map(([, name]) => name).filter((name) => large[name] - small[name] > GROWTH).map((name) => `${name}: ${small[name]} -> ${large[name]}`);
  expect(grown).toEqual([]);
  const over = PAGES.filter(([, name, , limit]) => large[name] > limit).map(([, name, , limit]) => `${name}: ${large[name]} queries, limit ${limit}`);
  expect(over).toEqual([]);
});
