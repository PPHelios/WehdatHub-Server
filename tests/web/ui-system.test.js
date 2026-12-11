// tests/web/ui-system.test.js — UIS g Phase 1 step 5: ui.css/ui.js are served, linked from signed-in pages, and stay inline-style and eval free
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const fs = require("fs");
const path = require("path");
const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");

jest.setTimeout(60000);

let h;
let web;
beforeAll(async () => {
  h = await createHarness();
  web = h.app.app;
});
afterAll(closeHarness);

const staticDir = path.join(__dirname, "..", "..", "web", "static");
const read = (name) => fs.readFileSync(path.join(staticDir, name), "utf8");

test("ui.css is served as text/css", async () => {
  const { agent } = await signIn(h, "broker");
  const page = await agent.get("/app/");
  const href = page.text.match(/<link rel="stylesheet" href="([^"]*ui\.css[^"]*)">/)[1];
  const r = await request(web).get(href);
  expect(r.status).toBe(200);
  expect(r.headers["content-type"]).toMatch(/text\/css/);
});

test("a logged-in page references ui.css and ui.js", async () => {
  const { agent } = await signIn(h, "broker");
  const page = await agent.get("/app/");
  expect(page.text).toMatch(/<link rel="stylesheet" href="[^"]*ui\.css[^"]*">/);
  expect(page.text).toMatch(/<script src="[^"]*ui\.js[^"]*" defer><\/script>/);
});

test("ui.css has no inline style= attributes", () => {
  expect(read("ui.css")).not.toMatch(/style=/);
});

test("ui.js has no eval( and no innerHTML =", () => {
  const js = read("ui.js");
  expect(js).not.toMatch(/eval\(/);
  expect(js).not.toMatch(/innerHTML =/);
});

test("P28: cross-page fade is opt-in only without reduced motion, short, and aborts are swallowed", () => {
  const css = read("ui.css");
  const block = css.slice(css.indexOf("/* P28 transitions */"));
  expect(block).toMatch(/@media \(prefers-reduced-motion: no-preference\) \{[^}]*@view-transition \{ navigation: auto; \}/);
  expect(block).toMatch(/animation-duration: 0\.1[0-9]*s/);
  expect(read("ui.js")).toMatch(/pagereveal[\s\S]*finished\.catch/);
});
