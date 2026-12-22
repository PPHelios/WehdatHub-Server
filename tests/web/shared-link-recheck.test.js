// tests/web/shared-link-recheck.test.js — links already sent stop showing a unit that became private or held back.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const Vis = require("../../lib/visibility");
const Share = require("../../lib/shareLinks");
const Compare = require("../../lib/compareLinks");

jest.setTimeout(60000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

const broker = () => h.BROKERS.broker;

test.each([["is_private = true"], ["compound_state = 'needs_fix'"]])("after %s, share and comparison links hide the unit", async (change) => {
  const one = await h.insertListing({ code: "SL-1", broker_id: broker().id });
  await h.insertListing({ code: "SL-2", broker_id: broker().id });
  const [agency] = await h.query("SELECT slug FROM agencies WHERE id = $1", [h.AGENCY_A]);
  const [unit] = await h.query("SELECT * FROM listings WHERE code = 'SL-1'", []);
  const share = await Vis.run(broker(), () => Share.createShareLink(h.pool, broker(), unit));
  const compare = await Vis.run(broker(), () => Compare.createCompareLink(h.pool, broker(), "SL-1 SL-2"));
  expect(one).toBeTruthy();
  await h.query(`UPDATE listings SET ${change} WHERE code = 'SL-1'`, []);
  const opened = await Share.resolveShareLink(h.pool, agency.slug, "SL-1", share.token);
  expect(opened.listing.status).not.toBe("active");
  const table = await Compare.resolveCompareLink(h.pool, agency.slug, compare.token);
  expect(table.listings.map((u) => u.status === "active")).toEqual([false, true]);
});

test("a viewing link hides a unit that became private; confirming after a reschedule restores the appointment", async () => {
  await h.insertListing({ code: "SL-3", broker_id: broker().id });
  const Leads = require("../../services/leads");
  const Viewings = require("../../services/viewings");
  const { lead } = await Leads.captureLead(h.pool, broker(), { name: "Mona Adel", phone: "01001234567", lawfulBasis: "client_request" }, { quiet: true });
  const at = require("../../domain/leadStages").cairoDayAt(new Date(), 2, 15);
  const made = await Viewings.schedule(h.pool, broker(), lead.ref, { at, listingCode: "SL-3", version: lead.version });
  const token = made.url.split("/app/v/")[1];
  await Viewings.respond(h.pool, token, { action: "reschedule", note: "later" });
  await Viewings.respond(h.pool, token, { action: "confirm" });
  const [row] = await h.query("SELECT follow_up_kind, next_follow_up_at FROM leads WHERE id = $1", [lead.id]);
  expect([row.follow_up_kind, new Date(row.next_follow_up_at).getTime()]).toEqual(["viewing", at.getTime()]);
  await h.query("UPDATE listings SET is_private = true WHERE code = 'SL-3'", []);
  expect((await Viewings.byToken(h.pool, token)).code).toBeNull();
});
