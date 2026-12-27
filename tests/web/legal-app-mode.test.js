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
  expect(terms.text).toContain('href="/terms?lang=ar&amp;app=1"');
  expect(terms.text).toContain('href="/privacy?lang=en&amp;app=1"');
  expect(terms.text).toContain('href="/terms?lang=en&amp;app=1"');

  const privacy = await request(h.app.app).get("/privacy?lang=ar&app=1");
  expect(privacy.status).toBe(200);
  expect(privacy.headers["cache-control"]).toBe("private, no-store");
  expect(privacy.text).not.toContain('href="/app/"');
  expect(privacy.text).not.toContain('href="/?lang=');
  expect(privacy.text).toContain('href="/privacy?lang=en&amp;app=1"');
  expect(privacy.text).toContain('href="/delete-account?lang=ar&amp;app=1"');
});

test("web legal pages (no app=1) keep Sign in, Home, public cache, and Vary: Referer", async () => {
  const terms = await request(h.app.app).get("/terms?lang=en");
  expect(terms.status).toBe(200);
  expect(terms.headers["cache-control"]).toBe("public, max-age=3600");
  expect(String(terms.headers.vary || "")).toMatch(/Referer/i);
  expect(terms.text).toContain('href="/app/"');
  expect(terms.text).toContain('href="/?lang=en"');
});
