// Screenshots every public feature page at phone width, for review before a change is shown.
// Needs Playwright's Chromium and the screens from capture.test.js.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../../tests/harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../../tests/harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../../tests/harness/fake-supabase"));

const fs = require("fs");
const { createHarness, closeHarness } = require("../../tests/harness/app");
const GUIDES = require("../../web/landing/guides");

const PORT = 4592;
const OUT = process.env.REVIEW_OUT || "/tmp/feature-pages";
process.env.PUBLIC_BASE_URL = `http://127.0.0.1:${PORT}`;
jest.setTimeout(600000);

test("review shots", async () => {
  const h = await createHarness();
  const { chromium } = require("playwright");
  const server = h.app.app.listen(PORT);
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  fs.mkdirSync(OUT, { recursive: true });
  const pg = await browser.newPage({ viewport: { width: 360, height: 740 } });
  const wide = [];
  for (const { slug } of GUIDES) for (const lang of ["ar", "en"]) {
    await pg.goto(`http://127.0.0.1:${PORT}/features/${slug}?lang=${lang}`, { waitUntil: "load" });
    if (await pg.evaluate(() => document.documentElement.scrollWidth > innerWidth)) wide.push(`${slug} ${lang}`);
    await pg.screenshot({ path: `${OUT}/${slug}-${lang}.png`, fullPage: true });
  }
  await browser.close();
  server.close();
  await closeHarness();
  expect(wide).toEqual([]);
});
