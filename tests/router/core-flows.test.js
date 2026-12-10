// tests/router/core-flows.test.js — Real-router behaviour tests (webhook in → WhatsApp out + DB state)
// Known defects are written as test.failing with their plan ID; each flips to a normal test when fixed.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness, settle, textOf, FALLBACK_AR } = require("../harness/app");

jest.setTimeout(30000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

const searchAnswer = (filters = {}, extra = {}) => ({
  intent: "search",
  filters,
  locations: [],
  location_terms: [],
  ...extra
});

describe("Ingress & identity (SEC-03, SYS)", () => {
  test("unregistered number gets a registration notice", async () => {
    const replies = await h.text({ phone: "201555555555" }, "hello");
    expect(replies).toHaveLength(1);
    expect(replies[0].text).toMatch(/غير مسجل/);
  });

  test("duplicate Meta delivery of the same message id is processed once (SEC-03)", async () => {
    const first = await h.send("broker", { id: "wamid.dup.1", type: "text", text: { body: "مساعدة" } });
    const second = await h.send("broker", { id: "wamid.dup.1", type: "text", text: { body: "مساعدة" } });
    expect(first.length).toBeGreaterThan(0);
    expect(second).toHaveLength(0);
  });

  test("inbound message is recorded and marked completed", async () => {
    await h.send("broker", { id: "wamid.track.1", type: "text", text: { body: "help" } });
    const rows = await h.query("SELECT status FROM inbound_messages WHERE msg_id = 'wamid.track.1'");
    expect(rows[0].status).toBe("completed");
  });

});

describe("Draft lifecycle (DRF)", () => {
  test("A2: tapping Save without a reviewed draft must not create a listing", async () => {
    await h.text("broker", "اضافة");
    await h.text("broker", "شقة في التجمع");
    await h.tap("broker", "draft_confirm");
    const rows = await h.query("SELECT code FROM listings");
    expect(rows).toHaveLength(0);
  });
});

describe("Photos (ING-01)", () => {
  test("U6/Part 2 C: a photo must not also trigger the 'could not determine action' fallback", async () => {
    const replies = await h.photo("broker");
    expect(textOf(replies)).not.toMatch(FALLBACK_AR);
  });
});

describe("Unit lookup & deliverables (ING-04, DEL)", () => {
  test("another agency cannot see the unit (SEC-02)", async () => {
    await h.insertListing({ code: "HP-201" });
    const replies = await h.text("rival", "عميل HP-201");
    expect(textOf(replies)).not.toMatch(/8\.5|٨/);
  });
});

describe("Lifecycle & deletion (LFC, DEL)", () => {
  test("Part 2 C: the delete prompt must not also trigger the fallback bubble", async () => {
    await h.insertListing({ code: "HP-201" });
    expect(textOf(await h.text("broker", "حذف HP-201"))).not.toMatch(FALLBACK_AR);
  });

});

describe("Editing (EDT)", () => {
  test("A4: text sent in edit mode is not treated as a search", async () => {
    await h.insertListing({ code: "HP-201" });
    await h.text("broker", "تعديل HP-201");
    h.AI.respond(() => searchAnswer());
    await h.text("broker", "السعر بقى 9 مليون");
    expect(h.AI.calls.filter((c) => c.operation === "search_parse")).toHaveLength(0);
  });
});

describe("Search (SCH)", () => {
  test("AI outage falls back to the regex parser (SCH-01)", async () => {
    await h.insertListing({ code: "HP-201" });
    h.AI.respond(() => new Error("503 UNAVAILABLE"));
    const replies = await h.text("broker", "شقة 3 غرف");
    expect(replies.length).toBeGreaterThan(0);
  });

  test("B2: small talk does not return random listings", async () => {
    await h.insertListing({ code: "HP-201" });
    h.AI.respond(() => ({ intent: "other", filters: {}, locations: [], location_terms: [] }));
    expect(textOf(await h.text("broker", "شكرا"))).not.toMatch(/HP-201/);
  });
});

describe("Help menu accuracy (U1)", () => {
});
