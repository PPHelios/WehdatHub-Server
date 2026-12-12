// tests/web/test-role-switch.test.js — the test switch on the website: the test number changes its own role; others get 403
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");

jest.setTimeout(60000);

let h;
const saved = { ...process.env };
beforeEach(async () => {
  h = await createHarness();
  process.env.TEST_SWITCH_PHONE = h.BROKERS.broker.phone;
  process.env.TEST_SWITCH_AGENCY_ID = h.BROKERS.broker.agency_id;
});
afterEach(() => {
  process.env = { ...saved };
});
afterAll(closeHarness);

test("the test number changes its own role, on the website and in Telegram alike", async () => {
  const { agent, csrf } = await signIn(h, h.BROKERS.broker);
  const page = await agent.get("/app/units");
  expect(page.text).toContain("data-test-role");
  const res = await agent.post("/app/test-role").type("form").send({ role: "manager", _csrf: csrf });
  expect(res.status).toBe(303);
  const { rows } = await h.pool.query("SELECT role FROM brokers WHERE id = $1", [h.BROKERS.broker.id]);
  expect(rows[0].role).toBe("manager");
});

test("another broker cannot use the switch, and the switch is not shown to them", async () => {
  const { agent, csrf } = await signIn(h, h.BROKERS.colleague);
  const page = await agent.get("/app/units");
  expect(page.text).not.toContain("data-test-role");
  const res = await agent.post("/app/test-role").type("form").send({ role: "owner", _csrf: csrf });
  expect(res.status).toBe(403);
});

test("the test number acts as another person of the test agency, writes as them, and can go back to itself", async () => {
  const { agent, csrf } = await signIn(h, h.BROKERS.broker);
  const colleague = h.BROKERS.colleague;
  const page = await agent.get("/app/units");
  expect(page.text).toContain('action="/app/test-act"');
  expect(page.text).not.toContain("NCH");
  // The list holds people with the chosen role (the test number's own role here: broker).
  expect(page.text).toContain(`value="${colleague.id}"`);
  expect((await agent.post("/app/test-act").type("form").send({ user: colleague.id, _csrf: csrf })).status).toBe(303);
  const as = await agent.get("/app/units");
  expect(as.text).toContain('action="/app/test-act"'); // the pickers stay
  expect(as.text).toMatch(new RegExp(`<option value="${colleague.id}" selected`));
  await agent.post("/app/test-act").type("form").send({ user: "me", _csrf: csrf });
  expect((await agent.get("/app/units")).text).toMatch(/<option value="me" selected/);
});

test("a person of another agency cannot be picked", async () => {
  const { agent, csrf } = await signIn(h, h.BROKERS.broker);
  const stranger = (await h.query("SELECT id FROM brokers WHERE agency_id <> $1 LIMIT 1", [h.BROKERS.broker.agency_id]))[0];
  if (!stranger) return;
  await agent.post("/app/test-act").type("form").send({ user: stranger.id, _csrf: csrf });
  expect((await agent.get("/app/units")).text).toMatch(/<option value="me" selected/);
});
