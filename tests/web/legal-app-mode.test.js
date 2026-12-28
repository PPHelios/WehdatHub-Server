// tests/web/legal-app-mode.test.js — /terms?app=1 and /privacy?app=1 omit Sign in / Home links and preserve app=1.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");

jest.setTimeout(60000);

let h;
beforeAll(async () => { h = await createHarness(); });
afterAll(closeHarness);

test("app=1 omits Sign in and Home links, disables public caching, and preserves app=1 on nav links", async () => {
  const terms = await request(h.app.app).get("/terms?lang=en&app=1");
  expect(terms.status).toBe(200);
  expect(terms.headers["cache-control"]).toBe("private, no-store");
  expect(terms.text).not.toContain('href="/app/"');
  expect(terms.text).not.toContain('href="/?lang=');
  expect(terms.text).not.toContain('<a class="brand"');
  expect(terms.text).toContain('<span class="brand"');
  expect(terms.text).toContain("data-theme-toggle");
  expect(terms.text).toContain('href="/terms?lang=ar&amp;app=1"');
  expect(terms.text).toContain('href="/privacy?lang=en&amp;app=1"');
  expect(terms.text).toContain('href="/terms?lang=en&amp;app=1"');

  const privacy = await request(h.app.app).get("/privacy?lang=ar&app=1");
  expect(privacy.status).toBe(200);
  expect(privacy.headers["cache-control"]).toBe("private, no-store");
  expect(privacy.text).not.toContain('href="/app/"');
  expect(privacy.text).not.toContain('href="/?lang=');
  expect(privacy.text).not.toContain('<a class="brand"');
  expect(privacy.text).toContain('<span class="brand"');
  expect(privacy.text).toContain("data-theme-toggle");
  expect(privacy.text).toContain('href="/privacy?lang=en&amp;app=1"');
  expect(privacy.text).toContain('href="/delete-account?lang=ar&amp;app=1"');

  const del = await request(h.app.app).get("/delete-account?lang=en&app=1");
  expect(del.status).toBe(200);
  expect(del.headers["cache-control"]).toBe("private, no-store");
  expect(del.text).not.toContain('<a class="brand"');
  expect(del.text).not.toContain('href="/?lang=');
  expect(del.text).toContain('<span class="brand"');
  expect(del.text).toContain("data-theme-toggle");
  expect(del.text).toContain('href="/delete-account?lang=ar&amp;app=1"');
  expect(del.text).toContain('href="/privacy?lang=en&amp;app=1"');
});

test("web legal and delete-account pages keep Sign in, clickable logo, theme toggle, Home, social icons, public cache, and Vary: Referer", async () => {
  const terms = await request(h.app.app).get("/terms?lang=en");
  expect(terms.status).toBe(200);
  expect(terms.headers["cache-control"]).toBe("public, max-age=3600");
  expect(String(terms.headers.vary || "")).toMatch(/Referer/i);
  expect(terms.text).toContain('href="/app/"');
  expect(terms.text).toContain('href="/?lang=en"');
  expect(terms.text).toContain('<a class="brand" translate="no" href="/?lang=en"');
  expect(terms.text).toContain("data-theme-toggle");
  expect(terms.text).toContain('aria-label="Facebook"');
  expect(terms.text).toContain('class="ico ico-social"');

  const del = await request(h.app.app).get("/delete-account?lang=en");
  expect(del.status).toBe(200);
  expect(del.headers["cache-control"]).toBe("public, max-age=3600");
  expect(String(del.headers.vary || "")).toMatch(/Referer/i);
  expect(del.text).toContain('<a class="brand" translate="no" href="/?lang=en"');
  expect(del.text).toContain("data-theme-toggle");
});
