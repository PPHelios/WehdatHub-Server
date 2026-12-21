// tests/crm/unit-reports.test.js — Broker reports for units they cannot edit directly (grouped duplicates,
// primary excluded, tenant isolation, manager/data_entry review) and confirmed share refreshing availability.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const Reports = require("../../services/unitReports");
const Leads = require("../../services/leads");
const Requests = require("../../services/leadRequests");

jest.setTimeout(60000);

let h;
beforeEach(async () => { h = await createHarness(); });
afterAll(closeHarness);

const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];

test("duplicate broker reports group into one open item; primary units are excluded; another agency cannot see or resolve", async () => {
  const resale = await h.insertListing({ code: "R-1", compound: "Hyde Park", price_value: 8e6 });
  const primary = await h.insertListing({ code: "P-1", compound: "Hyde Park", inventory_type: "developer_model", price_value: 9e6 });
  const broker = await row("broker");
  const colleague = await row("colleague");
  const admin = await row("admin");
  const rival = await row("rival");

  expect(await Reports.report(h.pool, broker, primary, { kind: "price_change", suggestedPrice: 8.5e6 })).toEqual({ error: "primary_not_supported" });
  expect(await Reports.report(h.pool, rival, resale, { kind: "sold" })).toEqual({ error: "not_found" });

  const first = await Reports.report(h.pool, broker, resale, { kind: "price_change", suggestedPrice: 7.5e6, suggestedCurrency: "EGP", note: "Owner lowered" });
  expect(first.ok).toBe(true);
  expect(first.grouped).toBe(false);

  const dup = await Reports.report(h.pool, colleague, resale, { kind: "price_change", suggestedPrice: 7.4e6, note: "Confirmed 7.4M" });
  expect(dup.ok).toBe(true);
  expect(dup.grouped).toBe(true);
  expect(dup.report.id).toBe(first.report.id);
  expect(dup.report.report_count).toBe(2);

  // Regular broker cannot list/resolve the review queue; manager can.
  expect(await Reports.listOpen(h.pool, broker)).toEqual({ error: "forbidden" });
  const open = await Reports.listOpen(h.pool, admin);
  expect(open.ok).toBe(true);
  expect(open.items).toHaveLength(1);
  expect(Number(open.items[0].suggested_price)).toBe(7.4e6);

  // Badge lookup shows the pending report on the listing.
  const badges = await Reports.openForListings(h.pool, h.AGENCY_A, [resale.id]);
  expect(badges.get(resale.id)).toHaveLength(1);

  expect((await Reports.resolve(h.pool, admin, first.report.id, { status: "resolved" })).ok).toBe(true);
  expect((await Reports.listOpen(h.pool, admin)).items).toHaveLength(0);
});

test("confirmShared marks the match sent and refreshes availability only for resale/rental units", async () => {
  const oldTs = new Date("2026-10-01T10:00:00Z");
  const now = new Date("2026-12-21T12:00:00Z");
  const resale = await h.insertListing({ code: "S-1", compound: "Hyde Park", confirmed_at: oldTs.toISOString(), updated_at: oldTs.toISOString() });
  const primary = await h.insertListing({ code: "DEV-S", compound: "Hyde Park", inventory_type: "developer_model", confirmed_at: oldTs.toISOString(), updated_at: oldTs.toISOString() });
  const broker = await row("broker");
  const l = (await Leads.captureLead(h.pool, broker, { phones: "01012345678", name: "Sara" })).lead;
  await Requests.saveRequest(h.pool, broker, l.id, { listing_type: "sale", property_types: ["apartment"], places: [{ kind: "compound", key: "hyde_park" }], price_max: 12e6 });

  const outResale = await Requests.confirmShared(h.pool, broker, l.id, resale, { now });
  expect(outResale).toMatchObject({ ok: true, refreshedAvailability: true });
  const [afterResale] = await h.query("SELECT confirmed_at FROM listings WHERE id = $1", [resale.id]);
  expect(new Date(afterResale.confirmed_at).getTime()).toBe(now.getTime());

  const outPrimary = await Requests.confirmShared(h.pool, broker, l.id, primary, { now });
  expect(outPrimary).toMatchObject({ ok: true, refreshedAvailability: false });
  const [afterPrimary] = await h.query("SELECT confirmed_at FROM listings WHERE id = $1", [primary.id]);
  expect(new Date(afterPrimary.confirmed_at).getTime()).toBe(oldTs.getTime());
});

test("match actions (shortlist/dismiss with reason), pause/resume alerts, fulfil, and paused demand lookup", async () => {
  const unit = await h.insertListing({ code: "ACT-1", compound: "Hyde Park", price_value: 8e6 });
  const broker = await row("broker");
  const l = (await Leads.captureLead(h.pool, broker, { phones: "01012345678", name: "Sara" })).lead;
  const saved = await Requests.saveRequest(h.pool, broker, l.id, { listing_type: "sale", property_types: ["apartment"], places: [{ kind: "compound", key: "hyde_park" }], price_max: 9e6 });
  const reqId = saved.request.id;

  expect((await Requests.setMatchStatus(h.pool, broker, l.id, unit.id, { status: "shortlisted" })).ok).toBe(true);
  expect(await Requests.setMatchStatus(h.pool, broker, l.id, unit.id, { status: "dismissed", dismissReason: "Too far from gate" })).toMatchObject({ ok: true, status: "dismissed", dismissReason: "Too far from gate" });

  // Pause hides from default whoWants; includePaused surfaces it with paused: true.
  expect((await Requests.setAlertsEnabled(h.pool, broker, l.id, reqId, false)).alertsEnabled).toBe(false);
  expect((await Requests.whoWants(h.pool, broker, unit)).total).toBe(0);
  const withPaused = await Requests.whoWants(h.pool, broker, unit, { includePaused: true });
  expect(withPaused.total).toBe(1);
  expect(withPaused.leads[0].paused).toBe(true);

  // Resume works for eligible request; broad request blocks resume.
  expect((await Requests.setAlertsEnabled(h.pool, broker, l.id, reqId, true)).alertsEnabled).toBe(true);
  const broad = await Requests.saveRequest(h.pool, broker, l.id, { listing_type: "sale", property_types: ["apartment"], places: [{ kind: "area", key: "new_cairo" }], price_max: 9e6 });
  expect((await Requests.setAlertsEnabled(h.pool, broker, l.id, broad.request.id, true)).error).toBe("alerts_blocked");

  // Fulfil excludes from active listRequests and whoWants.
  expect((await Requests.fulfilRequest(h.pool, broker, l.id, reqId)).ok).toBe(true);
  expect((await Requests.listRequests(h.pool, broker, l)).map((r) => r.id)).not.toContain(reqId);
});
