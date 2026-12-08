// tests/web/notification-log-scroll.test.js — the notification log table scrolls sideways inside its box on a phone
// (QA 2026-11-17: the page itself overflowed at 390 px).
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

test("the log table sits in a scroll box", async () => {
  const a = await signIn(h, "admin");
  const res = await a.agent.get("/app/notifications/log?lang=en");
  expect(res.status).toBe(200);
  expect(res.text).toMatch(/<div class="scroll"><table>/);
});

test("the spring clock change includes only the requested Cairo day in the web log", async () => {
  const broker = h.BROKERS.admin;
  await h.query(
    `INSERT INTO notifications (agency_id, broker_id, kind, title, dedupe_key, created_at) VALUES
       ($1, $2, 'match', 'End of Thursday', 'dst:thursday', '2026-04-23T21:59:59Z'),
       ($1, $2, 'match', 'End of Friday', 'dst:friday', '2026-04-24T20:59:59Z'),
       ($1, $2, 'match', 'Start of Saturday', 'dst:saturday', '2026-04-24T21:00:00Z')`,
    [broker.agency_id, broker.id]
  );
  const a = await signIn(h, "admin");
  const res = await a.agent.get("/app/notifications/log?lang=en&from=2026-04-24&to=2026-04-24");
  expect(res.status).toBe(200);
  expect(res.text).toContain("End of Friday");
  expect(res.text).not.toContain("End of Thursday");
  expect(res.text).not.toContain("Start of Saturday");
});
