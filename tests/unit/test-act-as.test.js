// tests/unit/test-act-as.test.js — the test number can act as another person of the test agency; nobody else, and never another agency
"use strict";

const TestRole = require("../../lib/testRole");

const env = { TEST_SWITCH_PHONE: "01119998044", TEST_SWITCH_AGENCY_ID: "agency-test-1" };
const me = () => ({ id: "me", agency_id: "agency-test-1", phone_normalized: "201119998044", role: "owner", name: "Test Owner", preferred_lang: "en" });
const sara = { id: "sara", agency_id: "agency-test-1", name: "Sara", role: "broker", phone_normalized: "201000000002", preferred_lang: "ar" };
const fakePool = (log) => ({
  query: async (sql, params) => {
    log.push([sql, params]);
    if (/FROM brokers WHERE agency_id/.test(sql)) return { rows: [{ id: "sara", name: "Sara", role: "broker" }] };
    return { rows: params[0] === "sara" && params[1] === "agency-test-1" ? [sara] : [] };
  },
});

test("the picker lists the people of the chosen role in the test agency, and picking one makes the session that person", async () => {
  const log = [];
  const session = { broker: me() };
  TestRole.setActing("s1", "sara");
  await TestRole.applyActing(fakePool(log), session, "s1", env);
  expect(session.broker.id).toBe("sara");
  expect(session.broker.preferred_lang).toBe("en"); // the test number's own language
  expect(session.broker.test_real.id).toBe("me");
  expect(session.broker.test_real.test_people).toEqual([{ id: "sara", name: "Sara", role: "broker" }]);
  expect(log[0][1][0]).toBe("agency-test-1");
  expect(TestRole.canSwitch(session.broker, env)).toBe(true); // the pickers stay while acting
});

test("without a pick the session stays the test number, and the list is still loaded", async () => {
  const session = { broker: me() };
  await TestRole.applyActing(fakePool([]), session, "s-none", env);
  expect(session.broker.id).toBe("me");
  expect(session.broker.test_people).toHaveLength(1);
});

test("a person of another agency is refused and the pick is dropped", async () => {
  const session = { broker: me() };
  TestRole.setActing("s2", "stranger");
  await TestRole.applyActing(fakePool([]), session, "s2", env);
  expect(session.broker.id).toBe("me");
  await TestRole.applyActing(fakePool([]), { broker: me() }, "s2", env);
  expect(TestRole.isActing("s2")).toBe(false);
});

test("the platform owner's own accounts are never in the list and never opened, whatever the admin number says", async () => {
  const { resetConfig } = require("../../config");
  process.env.OWNER_BROKER_IDS = "10000000-0000-0000-0000-000000000003";
  resetConfig();
  try {
    const log = [];
    TestRole.setActing("s4", "10000000-0000-0000-0000-000000000003");
    await TestRole.applyActing(fakePool(log), { broker: me() }, "s4", env);
    expect(log).toHaveLength(2);
    for (const [sql, params] of log) {
      expect(sql).toContain("NOT (id = ANY($4::uuid[]))");
      expect(params[3]).toEqual(["10000000-0000-0000-0000-000000000003"]);
    }
  } finally {
    delete process.env.OWNER_BROKER_IDS;
    resetConfig();
  }
});

test("nobody but the test number can act as anyone", async () => {
  TestRole.setActing("s3", "sara");
  const other = { broker: { ...me(), phone_normalized: "201000000009" } };
  await TestRole.applyActing(fakePool([]), other, "s3", env);
  expect(other.broker.id).toBe("me");
  expect(other.broker.test_real).toBeUndefined();
});
