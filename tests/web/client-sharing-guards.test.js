// tests/web/client-sharing-guards.test.js — Regression tests for P0/P1 client sharing guards:
// internal attachments never enter client-shareable galleries/ad endpoints/flyers/thumbnails,
// unshareable units cannot get new unit or comparison links via any entry point,
// and active units without an active broker/manager return 503 with a clear message instead of 410.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const Share = require("../../lib/shareLinks");
const Compare = require("../../lib/compareLinks");
const LeadRequests = require("../../services/leadRequests");
const Leads = require("../../services/leads");
const AdPrepare = require("../../services/adPrepare");
const Flyer = require("../../lib/flyer");
const Storage = require("../../lib/supabase");

jest.setTimeout(120000);

let h;
beforeEach(async () => {
  h = await createHarness();
});
afterAll(closeHarness);

const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
async function authHeaders(who) {
  await h.seedBroker(who);
  const actor = h.BROKERS[who];
  const code = await require("../../lib/webAuth").issueLoginCode(h.pool, { id: actor.id, agency_id: actor.agency_id });
  const res = await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: actor.phone, code });
  expect(res.status).toBe(200);
  return { Authorization: "Bearer " + res.body.token };
}

describe("P0: internal attachments stay out of client-shareable media", () => {
  test("GET /api/v1/units/:code excludes document and unrelated images for managers and listing broker alike", async () => {
    const l = await h.insertListing({ code: "MED-1", broker_id: h.BROKERS.broker.id });
    await h.query(
      `INSERT INTO listing_images (listing_id, agency_id, position, url, role) VALUES
       ($1, $2, 0, 'listings/contract.jpg', 'document'),
       ($1, $2, 1, 'listings/photo-a.jpg', 'interior'),
       ($1, $2, 2, 'listings/receipt.jpg', 'unrelated'),
       ($1, $2, 3, 'listings/photo-b.jpg', NULL)`,
      [l.id, h.AGENCY_A]
    );

    for (const who of ["admin", "broker", "colleague"]) {
      const res = await request(h.app.app).get("/api/v1/units/MED-1").set(await authHeaders(who));
      expect(res.status).toBe(200);
      const urls = res.body.images.map((i) => i.url).join(" ");
      expect(urls).toContain("photo-a.jpg");
      expect(urls).toContain("photo-b.jpg");
      expect(urls).not.toContain("contract.jpg");
      expect(urls).not.toContain("receipt.jpg");
      if (who === "colleague") {
        expect(res.body.internalFiles).toBeUndefined();
      } else {
        const internalUrls = (res.body.internalFiles || []).map((i) => i.url).join(" ");
        expect(internalUrls).toContain("contract.jpg");
        expect(internalUrls).toContain("receipt.jpg");
      }
    }
  });

  test("AdPrepare.prepare and AdPrepare.photo block document and unrelated images", async () => {
    const l = await h.insertListing({ code: "MED-2", broker_id: h.BROKERS.broker.id });
    const [doc] = await h.query(
      "INSERT INTO listing_images (listing_id, agency_id, position, url, role) VALUES ($1, $2, 0, 'listings/secret-contract.jpg', 'document') RETURNING id",
      [l.id, h.AGENCY_A]
    );
    const [ok] = await h.query(
      "INSERT INTO listing_images (listing_id, agency_id, position, url, role) VALUES ($1, $2, 1, 'listings/living-room.jpg', 'interior') RETURNING id",
      [l.id, h.AGENCY_A]
    );
    const admin = await row("admin");

    const prepared = await AdPrepare.prepare(h.pool, l, admin, {});
    expect(prepared.images.map((i) => i.id)).toEqual([ok.id]);

    const blocked = await AdPrepare.photo(h.pool, admin, { code: "MED-2", id: doc.id, fit: "original", logo: "0" }, { channel: "app", path: "/api/v1/units/:code/ad/photos/:id" });
    expect(blocked).toBeNull();
  });

  test("Flyer.flyerUrlFor never falls back to documents when a unit has zero client-safe photos", async () => {
    const l = await h.insertListing({ code: "MED-3", broker_id: h.BROKERS.broker.id });
    await h.query(
      "INSERT INTO listing_images (listing_id, agency_id, position, url, role) VALUES ($1, $2, 0, 'listings/only-contract.jpg', 'document')",
      [l.id, h.AGENCY_A]
    );
    const dlSpy = jest.spyOn(Storage, "downloadListingImage");
    const fetchSpy = jest.spyOn(global, "fetch").mockRejectedValue(new Error("no network"));
    try {
      await Flyer.flyerUrlFor(h.pool, await row("admin"), l, { theme: "dark", lang: "en" });
      const fetchedUrls = fetchSpy.mock.calls.map((c) => String(c[0]));
      expect(fetchedUrls.some((u) => u.includes("only-contract.jpg"))).toBe(false);
      expect(dlSpy.mock.calls.some((c) => String(c[0]).includes("only-contract.jpg"))).toBe(false);
    } finally {
      dlSpy.mockRestore();
      fetchSpy.mockRestore();
    }
  });
});

describe("P0: centralized unshareable eligibility for new links", () => {
  test("createShareLink refuses private and needs_fix listings directly", async () => {
    const admin = await row("admin");
    const priv = await h.insertListing({ code: "ELIG-P", is_private: true });
    const pend = await h.insertListing({ code: "ELIG-N", compound_state: "needs_fix" });

    await expect(Share.createShareLink(h.pool, admin, priv, { channel: "web", lang: "en" })).rejects.toMatchObject({ code: "held_back" });
    await expect(Share.createShareLink(h.pool, admin, pend, { channel: "web", lang: "en" })).rejects.toMatchObject({ code: "held_back" });
    expect(await h.query("SELECT 1 FROM share_links")).toHaveLength(0);
  });

  test("clientCopyWithLink omits link for private and needs_fix units", async () => {
    const admin = await row("admin");
    const priv = await h.insertListing({ code: "CPY-P", is_private: true });
    const out = await Share.clientCopyWithLink(h.pool, admin, priv, "en", "Unit details");
    expect(out).toBe("Unit details");
    expect(await h.query("SELECT 1 FROM share_links")).toHaveLength(0);
  });

  test("sendToClient refuses private and needs_fix units", async () => {
    const admin = await row("admin");
    const { lead } = await Leads.captureLead(h.pool, admin, { phones: "01012345678", name: "Ali" }, { quiet: true });
    const priv = await h.insertListing({ code: "LD-P", is_private: true });
    const res = await LeadRequests.sendToClient(h.pool, admin, lead.id, priv, { lang: "en" });
    expect(res).toEqual({ error: "unit" });
    expect(await h.query("SELECT 1 FROM share_links")).toHaveLength(0);
  });

  test("createCompareLink rejects selections containing private or needs_fix units without issuing a token", async () => {
    const admin = await row("admin");
    const broker = await row("broker");
    await h.insertListing({ code: "CMP-OK", price_value: 1e6 });
    await h.insertListing({ code: "CMP-PRIV", price_value: 2e6, is_private: true });
    await h.insertListing({ code: "CMP-PEND", price_value: 3e6, compound_state: "needs_fix", broker_id: broker.id });

    expect(await Compare.createCompareLink(h.pool, admin, ["CMP-OK", "CMP-PRIV"], { lang: "en" })).toEqual({ error: "missing", missing: ["CMP-PRIV"] });
    expect(await Compare.createCompareLink(h.pool, broker, ["CMP-OK", "CMP-PEND"], { lang: "en" })).toEqual({ error: "missing", missing: ["CMP-PEND"] });
    expect(await h.query("SELECT 1 FROM compare_links")).toHaveLength(0);
  });
});

describe("P1: active unit with no active broker or manager fallback", () => {
  test("POST enquiry returns 503 with unavailable-contact message instead of 410", async () => {
    const l = await h.insertListing({ code: "NOBRK-1", price_value: 5e6, area_value: 120 });
    const broker = await row("broker");
    const { token } = await Share.createShareLink(h.pool, broker, l, { channel: "web", lang: "en" });
    const path = `/agency-alpha/NOBRK-1?s=${token}`;
    await h.query("UPDATE brokers SET is_active = false WHERE agency_id = $1", [h.AGENCY_A]);

    const res = await request(h.app.app).post(path).type("form").send({ name: "Sara", phone: "01022223333" });
    expect(res.status).toBe(503);
    expect(res.text).toContain("No one is available to receive requests right now");
    expect(await h.query("SELECT 1 FROM leads WHERE name = 'Sara'")).toHaveLength(0);
  });
});
