// Map drawer: a late answer for the previous place is dropped, a quick reopen stays open, and a cut list says so.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");

const BASE = "http://127.0.0.1:4593";
process.env.PUBLIC_BASE_URL = BASE;
process.env.MAP_TILES_URL = "https://pub-test.r2.dev/egypt.pmtiles"; // the map page needs one; the request itself is blocked
jest.setTimeout(120000);

let h, browser, server;
beforeAll(async () => {
  require("../../config").resetConfig();
  h = await createHarness();
  const { chromium } = require("playwright");
  browser = await chromium.launch({ args: ["--no-sandbox"] });
  server = h.app.app.listen(4593);
});
afterAll(async () => {
  await browser?.close();
  server?.close();
  await closeHarness();
});

test("only the newest place fills the drawer", async () => {
  const pg = await (await browser.newContext({ serviceWorkers: "block", viewport: { width: 1280, height: 800 } })).newPage();
  const br = h.BROKERS.broker;
  const token = await WebAuth.issueLoginToken(h.pool, { id: br.id, agency_id: br.agency_id });
  await pg.goto(`${BASE}/app/login/confirm?t=${token}`);
  await pg.click("form button[type=submit], form input[type=submit]");
  await pg.waitForLoadState("networkidle");

  const pin = (id, name, lng) => ({ id, n: 86, name, name_en: name, name_ar: name, lat: 30, lng, terms: "" });
  await pg.route("**/*.pmtiles", (r) => r.abort());
  await pg.route("**/app/map/pins**", (r) => r.fulfill({ json: { pins: [pin("one", "One", 31.2), pin("two", "Two", 31.6)], idle: [], total: 172, facets: { types: [] } } }));
  let releaseFirst;
  const held = new Promise((resolve) => (releaseFirst = resolve));
  await pg.route("**/app/map/place/**", async (r) => {
    const first = r.request().url().includes("/place/one");
    if (first) await held;
    await r.fulfill({ contentType: "text/html", body: `<div data-unit="${first ? "OLD-1" : "NEW-1"}">${first ? "OLD-1" : "NEW-1"}</div>` });
  });
  await pg.goto(`${BASE}/app/map`);
  await pg.click('.leaflet-marker-icon[title="One"]');
  await pg.click("[data-drawer-close]");
  await pg.click('.leaflet-marker-icon[title="Two"]');
  await pg.waitForSelector("[data-drawer-limit]");
  const answered = pg.waitForResponse((r) => r.url().includes("/place/one"));
  releaseFirst();
  await answered;
  await pg.waitForTimeout(400); // past the close timer
  const text = await pg.textContent("[data-drawer-body]");
  expect(text).toContain("NEW-1");
  expect(text).not.toContain("OLD-1");
  expect(text).toContain("86");
  expect(await pg.isVisible("[data-map-drawer]")).toBe(true);
});
