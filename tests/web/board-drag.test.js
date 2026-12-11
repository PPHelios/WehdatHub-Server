// tests/web/board-drag.test.js — lead board drag: pure slot/column picking, markup hooks kept, board.js linked and CSP-clean.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const fs = require("fs");
const path = require("path");
const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const Leads = require("../../services/leads");
const { pickCol, pickIndex } = require("../../web/static/board.js");

jest.setTimeout(60000);
afterAll(closeHarness);

test("pickIndex finds the slot by card midpoints; pickCol the nearest column (also in the gaps and past the ends)", () => {
  expect(pickIndex([], 50)).toBe(0);
  expect(pickIndex([40, 100, 160], 10)).toBe(0);
  expect(pickIndex([40, 100, 160], 101)).toBe(2);
  expect(pickIndex([40, 100, 160], 999)).toBe(3);
  const cols = [{ left: 0, right: 100 }, { left: 112, right: 212 }];
  expect(pickCol(cols, 50)).toBe(0);
  expect(pickCol(cols, 108)).toBe(1);
  expect(pickCol(cols, 105)).toBe(0);
  expect(pickCol(cols, 900)).toBe(1);
  expect(pickCol(cols, -50)).toBe(0);
  expect(pickCol([], 5)).toBe(-1);
});

test("board page loads board.js, keeps data-lead and the no-JS move form, and cards are keyboard-focusable", async () => {
  const h = await createHarness();
  const [broker] = await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS.broker.id]);
  await Leads.captureLead(h.pool, broker, { phones: "01012345678", name: "Sara Board" });
  const { agent } = await signIn(h, "broker");
  const page = await agent.get("/app/leads/board");
  expect(page.text).toMatch(/<script src="[^"]*board\.js[^"]*" defer><\/script>/);
  expect(page.text).toMatch(/<li class="bcard[^"]*" data-lead="L-0001" tabindex="0">/);
  expect(page.text).toMatch(/<form method="post" action="[^"]*\/stage" class="bmove" hx-post=/);
  const src = page.text.match(/<script src="([^"]*board\.js[^"]*)"/)[1];
  expect((await agent.get(src)).status).toBe(200);
});

test("board.js and its css stay CSP-clean: no eval, no innerHTML, no style attributes", () => {
  const dir = path.join(__dirname, "..", "..", "web", "static");
  const js = fs.readFileSync(path.join(dir, "board.js"), "utf8");
  expect(js).not.toMatch(/eval\(|innerHTML|setAttribute\("style"|cssText/);
});
