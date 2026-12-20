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
  expect(text).toContain("data-qhelp-search");
  expect(text).toContain("data-qhelp-try");
  expect(text).toContain('data-copy="self"');
  for (const group of GROUPS) {
    expect(text).toContain(`id="q-${group.id}"`);
    expect(text).toContain(`data-qhelp-cat="${group.id}"`);
    for (const item of group.items) expect(text).toContain(item.get[lang === "en" ? 1 : 0].replace(/'/g, "&#39;"));
  }
  expect(text).not.toMatch(/\{(name|client|area|code)\}/);
});

test("signed-in broker sees role filter defaulting to their questions", async () => {
  const { signIn } = require("../harness/web");
  const { agent } = await signIn(h, "broker");
  const { status, text } = await agent.get("/app/guide?tab=questions&lang=en");
  expect(status).toBe(200);
  expect(text).toContain('data-qhelp-my-role="b"');
  expect(text).toContain("data-qhelp-role");
});
