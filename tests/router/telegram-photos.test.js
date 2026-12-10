// tests/router/telegram-photos.test.js — 6.4: unit photos on Telegram. A unit card gets its photos as an album above
// it (hero first, documents left out, at most 10); search results carry a numbered button per unit that opens its album and card (F5); units
// without photos send no album; WhatsApp brokers get no photos (each would cost a credit).
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");

jest.setTimeout(60000);

let h;
beforeEach(async () => {
  h = await createHarness();
  await h.tgLink("broker");
  h.AI.respond(() => ({ intent: "search", filters: { compound: "Hyde Park" } }));
});
afterAll(closeHarness);

async function photos(listing, n, { documentAt = null } = {}) {
  for (let i = 0; i < n; i++) {
    await h.query("INSERT INTO listing_images (listing_id, agency_id, position, url, role) VALUES ($1, $2, $3, $4, $5)", [
      listing.id,
      listing.agency_id,
      i,
      `https://cdn.example.com/${listing.code}/${i}.jpg`,
      i === documentAt ? "document" : null
    ]);
  }
}
const albums = (out) => out.filter((e) => e.method === "sendMediaGroup" || e.method === "sendPhoto");

test("WhatsApp brokers get no photos with cards or results", async () => {
  const u = await h.insertListing({ code: "HP-1" });
  await photos(u, 3);
  const out = [...(await h.text("colleague", "HP-1")), ...(await h.text("colleague", "هايد بارك"))];
  expect(out.some((r) => r.type === "image")).toBe(false);
  expect(h.TG.outbox.filter((e) => e.method === "sendMediaGroup")).toEqual([]);
});
