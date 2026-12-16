// The guide's Questions tab lists every search question with what it gives back, in Arabic and English, signed out.
"use strict";

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const { GROUPS } = require("../../domain/searchQuestions");

let h;
beforeAll(async () => { h = await createHarness(); });
afterAll(() => closeHarness());

test.each(["ar", "en"])("%s: every group and expected result, with example names only", async (lang) => {
  const { status, text } = await request(h.app.app).get(`/app/guide?tab=questions&lang=${lang}`);
  expect(status).toBe(200);
  for (const group of GROUPS) {
    expect(text).toContain(`id="q-${group.id}"`);
    for (const item of group.items) expect(text).toContain(item.get[lang === "en" ? 1 : 0].replace(/'/g, "&#39;"));
  }
  expect(text).not.toMatch(/\{(name|client|area|code)\}/);
});
