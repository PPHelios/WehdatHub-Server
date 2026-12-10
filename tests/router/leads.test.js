// tests/router/leads.test.js — Leads on WhatsApp (Release 3 step 4): contact cards and bare numbers
// ("who is calling?"), «ليد»/lead intake with "I understood" → Confirm, voice, several or no phones,
// forwarded client texts, Q2 duplicates, the AI down, the card buttons and undo, seller → add their unit,
// and the English and Arabic forms of every command. One message per turn throughout.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness, textOf } = require("../harness/app");

jest.setTimeout(60000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

const to = (who, replies) => replies.filter((r) => r.to === h.BROKERS[who].phone);
const ids = (r) => (r.buttons || []).map((b) => b.id).concat((r.sections || []).flatMap((s) => s.rows.map((x) => x.id)));
// A lead card is followed by its own "Add update" prompt (one button); the card is the message under test.
const ADD_UPDATE_PROMPT = /^📝 (تحديث للليد|Add an update)[?؟]$/;
const one = (who, replies) => {
  const mine = to(who, replies).filter((m) => !ADD_UPDATE_PROMPT.test(m.text || ""));
  expect(mine).toHaveLength(1);
  return mine[0];
};
const contact = (who, name, ...phones) =>
  h.send(who, { type: "contacts", contacts: [{ name: { formatted_name: name }, phones: phones.map((p) => ({ phone: p, type: "CELL" })) }] });
const leads = () => h.query("SELECT * FROM leads ORDER BY ref");
const aiCalls = (op) => h.AI.calls.filter((c) => c.operation === op).length;
const extraction = (over = {}) => ({ name: "Ahmed Samir", phones: ["01012345678"], kind: "buyer", source: null, note: null, request: null, ...over });
const tapId = (who, replies, prefix) => {
  const id = ids(one(who, replies)).find((x) => x.startsWith(prefix));
  expect(id).toBeTruthy();
  return id;
};

describe("contact cards and bare numbers (no AI)", () => {
});

describe("«ليد» / lead intake (rules only for text, confirm before saving)", () => {
});

describe("forwards and units", () => {
  test("inside a unit draft a phone is the owner's (draft details), not a lead", async () => {
    await h.text("broker", "اضافة");
    const r = one("broker", await h.text("broker", "01012345678"));
    expect(ids(r).some((x) => x.startsWith("ld:"))).toBe(false);
  });
});

describe("the card buttons and undo", () => {
  async function savedLead(who = "broker", name = "Sara") {
    const offer = await contact(who, name, "01012345678");
    return one(who, await h.tap(who, tapId(who, offer, "ld:save:")));
  }

});

describe("commands in both languages", () => {
  test("cancel clears a lead draft", async () => {
    await h.text("broker", "ليد");
    await h.text("broker", "إلغاء");
    expect(await h.session("broker", "lead_draft")).toBeNull();
  });
});

describe("a forwarded portal enquiry with no number (Phase 6: templates are read by rules)", () => {
});
