// tests/web/photo-sort-switch.test.js — AI photo sorting runs only when the platform owner's switch (off by default) and
// the agency owner's switch (on by default) are both on; the unit form asks the broker to arrange photos themselves.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { signIn } = require("../harness/web");
const FakeAI = require("../harness/fake-ai");
const Catalogue = require("../../services/catalogue");
const PriceReading = require("../../services/priceReading");
const Gallery = require("../../services/projectGallery");
const PhotoSort = require("../../services/photoSort");
const Switches = require("../../services/aiSwitches");

jest.setTimeout(60000);

let h;
beforeEach(async () => {
  h = await createHarness();
  FakeAI.reset();
  Switches.clearCache();
});
afterAll(closeHarness);

const row = async (who) => (await h.query("SELECT * FROM brokers WHERE id = $1", [h.BROKERS[who].id]))[0];
const img = (name) => ({ buffer: Buffer.from(`\x89PNG ${name}`), mimetype: "image/png", originalname: `${name}.png` });
const pdf = { buffer: Buffer.from("%PDF-1.4"), mimetype: "application/pdf", originalname: "b.pdf" };

test("no AI call unless both switches are on", async () => {
  const admin = await row("admin");
  const owner = { ...admin, role: "owner" };
  const project = (await Catalogue.saveProject(h.pool, admin, { name: "Badya" })).project;
  await PriceReading.setForAgency(h.pool, admin.agency_id, { enabled: "on", pages_month: "20" });
  let calls = 0;
  FakeAI.respond(() => (calls++, { kind: "render" }));
  const sort = () => Gallery.upload(h.pool, admin, project.id, { files: [img("a")], sort: true });

  expect(await sort()).toEqual({ error: "OFF" }); // platform off by default
  expect(await Gallery.upload(h.pool, admin, project.id, { files: [pdf] })).toEqual({ error: "OFF" });
  expect(await Gallery.upload(h.pool, admin, project.id, { files: [img("b")] })).toMatchObject({ ok: true, ai: false });

  await PhotoSort.setPlatform(h.pool, true);
  await Switches.save(h.pool, owner, { tab_documents: "on", f_doc_reads: "on" }); // agency switch off
  expect(await sort()).toEqual({ error: "OFF" });
  expect(calls).toBe(0);

  await Switches.save(h.pool, owner, { tab_documents: "on", f_doc_reads: "on", f_photo_sort: "on" });
  expect(await sort()).toMatchObject({ ok: true, ai: true });
  expect(calls).toBe(1);
});

test("owner page saves the platform switch; the agency switch is offered only while it is on", async () => {
  const { agent, csrf } = await signIn(h, "admin");
  await h.query("UPDATE brokers SET role = 'owner' WHERE id = $1", [h.BROKERS.admin.id]);
  expect((await agent.get("/app/usage/ai")).text).not.toContain("f_photo_sort");
  // Saving while it is hidden keeps it on.
  await agent.post("/app/usage/ai").type("form").send({ _csrf: csrf, tab_documents: "on" });
  Switches.clearCache();
  expect(await Switches.isOn(h.pool, h.BROKERS.admin.agency_id, "photo_sort")).toBe(true);
  await PhotoSort.setPlatform(h.pool, true);
  expect((await agent.get("/app/usage/ai")).text).toContain("f_photo_sort");
});

test("the unit form asks to arrange the photos, with no AI ordering option", async () => {
  const { agent } = await signIn(h, "broker");
  const page = await agent.get("/app/units/new");
  expect(page.text).toContain("data-photo-order-hint");
  expect(page.text).not.toContain("photo_manual");
});
