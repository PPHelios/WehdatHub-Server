// tests/web/phase4-sharing.test.js — QA phase 4: stopping a client link (S1), client links for held-back units (M1),
// a client's interest on a colleague's lead (M4), a deactivated sharing broker (S3), bulk rounding (M3), owner phone fix (M5).
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const Share = require("../../lib/shareLinks");
const Compare = require("../../lib/compareLinks");
const OpenedLinks = require("../../services/openedLinks");
const Bulk = require("../../services/bulk");
const Owners = require("../../services/unitOwners");
const crypto = require("crypto");

jest.setTimeout(120000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

const BROWSER = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148";
const open = (path) => request(h.app.app).get(path).set("User-Agent", BROWSER);
const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
const hash = (t) => crypto.createHash("sha256").update(t).digest("hex");

async function linked(code = "REV-1") {
  const l = await h.insertListing({ code, price_value: 5e6, area_value: 120 });
  const broker = await row("broker");
  const { token } = await Share.createShareLink(h.pool, broker, l, { channel: "web", lang: "en" });
  return { l, token, path: `/agency-alpha/${code}?s=${token}` };
}

describe("S1: stop a client link", () => {
  test("the owner of the link stops it and the client then gets 404", async () => {
    const { token, path } = await linked();
    expect((await open(path)).status).toBe(200);
    expect(await OpenedLinks.revoke(h.pool, await row("broker"), hash(token))).toEqual({ ok: true, kind: "unit" });
    expect((await open(path)).status).toBe(404);
    const [a] = await h.query("SELECT action FROM audit_logs WHERE action = 'link_revoked'");
    expect(a).toBeTruthy();
  });

  test("another broker, another agency and data entry cannot stop it; a manager can", async () => {
    const { token, path } = await linked();
    const t = hash(token);
    expect(await OpenedLinks.revoke(h.pool, await row("colleague"), t)).toEqual({ error: "not_found" });
    expect(await OpenedLinks.revoke(h.pool, h.BROKERS.rival, t)).toEqual({ error: "not_found" });
    expect((await open(path)).status).toBe(200);
    expect((await OpenedLinks.revoke(h.pool, await row("admin"), t)).ok).toBe(true);
    expect((await open(path)).status).toBe(404);
  });

  test("a comparison link is stopped by its maker only (or a manager)", async () => {
    await h.insertListing({ code: "CMP-1", price_value: 1e6 });
    await h.insertListing({ code: "CMP-2", price_value: 2e6 });
    const broker = await row("broker");
    const { token } = await Compare.createCompareLink(h.pool, broker, ["CMP-1", "CMP-2"], { lang: "en" });
    const path = `/agency-alpha/compare/${token}`;
    expect((await open(path)).status).toBe(200);
    expect(await OpenedLinks.revoke(h.pool, await row("colleague"), hash(token))).toEqual({ error: "not_found" });
    expect(await OpenedLinks.revoke(h.pool, h.BROKERS.rival, hash(token))).toEqual({ error: "not_found" });
    const headers = async (who) => {
      await h.seedBroker(who);
      const actor = h.BROKERS[who];
      const code = await require("../../lib/webAuth").issueLoginCode(h.pool, { id: actor.id, agency_id: actor.agency_id });
      const result = await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: actor.phone, code });
      expect(result.status).toBe(200);
      return { Authorization: "Bearer " + result.body.token };
    };
    const mine = await headers("broker");
    const list = (auth) => request(h.app.app).get("/api/v1/compare").set(auth);
    expect((await list(mine)).body.items).toEqual([expect.objectContaining({ token_hash: hash(token), codes: ["CMP-1", "CMP-2"] })]);
    expect((await list(await headers("colleague"))).body.items).toEqual([]);
    const stopped = await request(h.app.app).post(`/api/v1/opened-links/${hash(token)}/revoke`).set(mine);
    expect(stopped.body.ok).toBe(true);
    expect((await list(mine)).body.items).toEqual([]);
    expect((await open(path)).status).toBe(404);
  });
});

describe("M1 and S2: links for held-back or inactive units", () => {
  test("a link closes when the unit is made private, and keeps working while it waits for compound approval", async () => {
    const { path } = await linked();
    await h.query("UPDATE listings SET is_private = true WHERE code = 'REV-1'");
    expect((await open(path)).status).toBe(410);
    await h.query("UPDATE listings SET is_private = false, compound_state = 'needs_fix' WHERE code = 'REV-1'");
    expect((await open(path)).status).toBe(200);
  });

  test("a new link is refused for a sold or held-back unit", () => {
    expect(Share.unshareable({ status: "sold" })).toBe("not_active");
    expect(Share.unshareable({ status: "active", compound_state: "needs_fix" })).toBe("held_back");
    expect(Share.unshareable({ status: "active", is_private: true })).toBe("held_back");
    expect(Share.unshareable({ status: "active" })).toBeNull();
  });
});

describe("M4, S3, S11: the client's interest form", () => {
  const post = (path, body) => request(h.app.app).post(path).type("form").send(body);

  test("interest from a phone that is a colleague's lead lands on that lead and alerts its broker", async () => {
    const { path } = await linked();
    const colleague = await row("colleague");
    await h.query("UPDATE agencies SET team_style = 'structured' WHERE id = $1", [h.AGENCY_A]).catch(() => {});
    const Leads = require("../../services/leads");
    await Leads.captureLead(h.pool, colleague, { phones: "01011112222", name: "Mona" }, { quiet: true });
    const res = await post(path, { name: "Mona", phone: "01011112222", message: "Still available?" });
    expect(res.status).toBe(303);
    const events = await h.query("SELECT data FROM lead_events WHERE data::text LIKE '%REV-1%'");
    expect(events.length).toBeGreaterThan(0);
    const alerts = await h.query("SELECT broker_id FROM notifications WHERE kind = 'hot_client'");
    expect(alerts.length).toBeGreaterThan(0);
  });

  test("a deactivated sharing broker: the page shows the agency phone and the request goes to a manager", async () => {
    const { path } = await linked();
    await h.query("UPDATE agencies SET phone = '01055556666' WHERE id = $1", [h.AGENCY_A]);
    await h.query("UPDATE brokers SET is_active = false WHERE id = $1", [h.BROKERS.broker.id]);
    const page = await open(path);
    expect(page.text).toContain("01055556666");
    expect(page.text).toContain('id="interest"');
    const res = await post(path, { name: "Sara", phone: "01022223333" });
    expect(res.status).toBe(303);
    const [lead] = await h.query("SELECT assigned_broker_id FROM leads WHERE name = 'Sara'");
    expect(lead).toBeTruthy();
    expect(lead.assigned_broker_id).not.toBe(h.BROKERS.broker.id);
  });
});

describe("M3: bulk percent price change", () => {
  test("a small rent is not rounded to the nearest 1000 and never becomes 0", async () => {
    await h.insertListing({ code: "RENT-1", listing_type: "rent", price_value: 1500 });
    await h.insertListing({ code: "RENT-2", listing_type: "rent", price_value: 400 });
    await h.insertListing({ code: "BIG-1", price_value: 5000000 });
    const out = await Bulk.bulkUpdate(h.pool, await row("admin"), { codes: ["RENT-1", "RENT-2", "BIG-1"], action: "price_pct", pct: 5 });
    const prices = Object.fromEntries((await h.query("SELECT code, price_value FROM listings")).map((r) => [r.code, Number(r.price_value)]));
    expect(prices["RENT-1"]).toBe(1580);
    expect(prices["RENT-2"]).toBe(420);
    expect(prices["BIG-1"]).toBe(5250000);
    expect(out.updated).toHaveLength(3);
  });
});

describe("M5: correcting an owner's phone", () => {
  test("the owner's units carry the new phone so the next edit does not bring the old one back", async () => {
    const admin = await row("admin");
    const o = await Owners.findOrCreate(h.pool, h.AGENCY_A, { phone: "01012345678", name: "Hassan", brokerId: admin.id });
    await h.insertListing({ code: "OWN-1", owner_id: o.id, details: { owner_name: "Hassan", owner_phone: "+201012345678" } });
    const out = await Owners.edit(h.pool, admin, o.id, { name: "Hassan", phone: "01099998888", notes: "", flag: "" });
    expect(out.ok).toBe(true);
    const [u] = await h.query("SELECT details FROM listings WHERE code = 'OWN-1'");
    expect(u.details.owner_phone).toBe("+201099998888");
  });
});
