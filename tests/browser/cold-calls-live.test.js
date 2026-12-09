// tests/browser/cold-calls-live.test.js — P3-08/P3-09: a live row update never bumps the version of a form with unsaved
// typing in its notes box; an offline outcome tap shows a retry message and does not submit a plain form post.
// Small page, no server. Needs Chromium + Playwright.
"use strict";

const path = require("path");
const { chromium } = require("playwright");

jest.setTimeout(120000);

const PAGE = `<!doctype html><html lang="en"><body>
<div data-cc-sheet="s1">
  <p data-cc-notice hidden></p>
  <div data-cc-row="r1"><span data-cc-status>old</span>
    <form id="f" data-cc-ajax method="post" action="/x"><input type="hidden" name="_csrf" value="t"><input type="hidden" name="version" value="1">
      <input name="notes" value="saved note"><button name="status" value="no_answer" type="submit">No answer</button></form>
  </div></div></body></html>`;

let browser, page;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  if (browser) await browser.close();
});
beforeEach(async () => {
  page = await browser.newPage();
  await page.setContent(PAGE);
  await page.evaluate(() => {
    window.__es = [];
    window.EventSource = function () {
      this.handlers = {};
      this.addEventListener = (n, fn) => (this.handlers[n] = fn);
      window.__es.push(this);
    };
    window.__submitted = 0;
    HTMLFormElement.prototype.submit = () => window.__submitted++;
    window.fetch = () => Promise.reject(new Error("offline"));
  });
  await page.addScriptTag({ path: path.join(__dirname, "..", "..", "web", "static", "coldcalls.js") });
});
afterEach(async () => page.close());

const live = (version) => page.evaluate((v) => window.__es[0].handlers.cold_call({ data: JSON.stringify({ row: { id: "r1", status: "no_answer", version: v } }) }), version);
const ver = () => page.$eval('input[name="version"]', (e) => e.value);

test("a live update refreshes the version, but not while the notes box has unsaved typing", async () => {
  await live(2);
  expect(await ver()).toBe("2");
  await page.fill('input[name="notes"]', "typing…");
  await live(3);
  expect(await ver()).toBe("2");
});

test("offline: a retry message shows and no plain form post is made", async () => {
  await page.click('button[name="status"]');
  await page.waitForFunction(() => !document.querySelector("[data-cc-notice]").hidden);
  expect(await page.$eval("[data-cc-notice]", (e) => e.textContent)).toMatch(/try again/i);
  expect(await page.evaluate(() => window.__submitted)).toBe(0);
  expect(await page.$eval('button[name="status"]', (b) => b.disabled)).toBe(false);
});
