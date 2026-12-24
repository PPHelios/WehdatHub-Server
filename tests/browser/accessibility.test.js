// The accessibility check: the main pages in a real browser, Arabic and English, light and dark, on a phone. It fails on
// serious problems (weak contrast, a button or link with no name, a field with no label). Smaller ones are listed only.
// Run: npm run test:browser
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { chromium } = require("playwright");
const axe = require("axe-core");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const Leads = require("../../services/leads");

process.env.PUBLIC_BASE_URL = "http://127.0.0.1:4572";
jest.setTimeout(600000);

const PAGES = {
  broker: ["/app/", "/app/units", "/app/units/HP-1", "/app/units/new", "/app/search?q=" + encodeURIComponent("شقة للبيع"), "/app/leads", "/app/leads/L-0001", "/app/leads/new", "/app/settings"],
  admin: ["/app/", "/app/dashboard", "/app/team"]
};
const SERIOUS = new Set(["serious", "critical"]);
const LOCAL = /^https?:\/\/127\.0\.0\.1(:\d+)?\//;

let h, server, browser;
beforeAll(async () => {
  h = await createHarness();
  await h.insertListing({ code: "HP-1", compound: "Hyde Park" });
  const broker = (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]))[0];
  await Leads.captureLead(h.pool, broker, { phones: "01012345678", name: "Mona Adel" });
  server = h.app.app.listen(4572);
  browser = await chromium.launch();
});
afterAll(async () => {
  if (browser) await browser.close();
  if (server) server.close();
  await closeHarness();
});

test("main pages have no serious accessibility problem", async () => {
  const serious = new Map(); // rule → first places it showed
  const smaller = new Set();
  for (const scheme of ["light", "dark"]) {
    for (const [who, paths] of Object.entries(PAGES)) {
      const br = h.BROKERS[who];
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: scheme, serviceWorkers: "block", reducedMotion: "reduce" });
      await ctx.route(/.*/, (route) => (LOCAL.test(route.request().url()) ? route.continue() : route.abort()));
      const pg = await ctx.newPage();
      const token = await WebAuth.issueLoginToken(h.pool, { id: br.id, agency_id: br.agency_id });
      await pg.goto(`http://127.0.0.1:4572/app/login/confirm?t=${token}`);
      await Promise.all([pg.waitForURL((u) => !u.pathname.startsWith("/app/login")), pg.click("button[type=submit]")]);
      for (const lang of ["ar", "en"]) {
        for (const path of paths) {
          await pg.goto(`http://127.0.0.1:4572${path}${path.includes("?") ? "&" : "?"}lang=${lang}`, { waitUntil: "networkidle" });
          await pg.evaluate(axe.source);
          const found = await pg.evaluate(() => window.axe.run(document, { runOnly: ["wcag2a", "wcag2aa"], resultTypes: ["violations"] }));
          for (const v of found.violations) {
            const where = `${who} ${lang} ${scheme} ${path.split("?")[0]} ${v.nodes.length}x ${v.nodes.slice(0, 2).map((n) => `${n.target.join(" ")} {${(n.any[0]?.message || "").slice(0, 110)}}`).join(" | ")}`;
            if (!SERIOUS.has(v.impact)) smaller.add(v.id);
            else if (!serious.has(v.id)) serious.set(v.id, [where]);
            else serious.get(v.id).push(where);
          }
        }
      }
      await ctx.close();
    }
  }
  if (smaller.size) process.stdout.write(`smaller accessibility problems, listed only: ${[...smaller].join(", ")}\n`);
  expect([...serious].map(([id, places]) => `${id}\n  ${places.slice(0, Number(process.env.A11Y_SHOW) || 3).join("\n  ")}`)).toEqual([]);
});
