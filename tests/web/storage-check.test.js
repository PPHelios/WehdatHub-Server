// tests/web/storage-check.test.js — The weekly storage check reports unused photo files (dry run) and deletes them only when switched on.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => ({ ...require("../harness/fake-supabase"), deleteStorageFiles: jest.fn(async () => true) }));

const { createHarness, closeHarness } = require("../harness/app");
const Supabase = require("../../lib/supabase");
const StorageCheck = require("../../services/storageCheck");
const Alerts = require("../../services/systemAlerts");

jest.setTimeout(90000);

let h;
beforeEach(async () => {
  h = await createHarness();
  Supabase.deleteStorageFiles.mockClear();
  await h.query("CREATE SCHEMA IF NOT EXISTS storage");
  await h.query("DROP TABLE IF EXISTS storage.objects");
  await h.query("CREATE TABLE storage.objects (bucket_id text, name text, created_at timestamptz DEFAULT now(), metadata jsonb)");
  const old = "NOW() - INTERVAL '10 days'";
  await h.query(`INSERT INTO storage.objects (bucket_id, name, created_at, metadata) VALUES
    ('listing-images', 'a/used.jpg', ${old}, '{"size": 1000}'), ('listing-images', 'a/orphan.jpg', ${old}, '{"size": 2000}'),
    ('listing-images', 'a/fresh.jpg', NOW(), '{"size": 500}')`);
  await h.query("UPDATE agencies SET logo_url = 'https://x/storage/v1/object/public/listing-images/a/used.jpg' WHERE id = $1", [h.BROKERS.admin.agency_id]);
});
afterEach(() => h.query("DROP TABLE IF EXISTS storage.objects"));
afterAll(closeHarness);

test("a dry run reports old unused files and deletes nothing", async () => {
  const out = await StorageCheck.run(h.pool, { deleteFiles: false });
  expect(out).toMatchObject({ orphans: 1, orphan_bytes: 2000, deleted: 0, dry_run: true });
  expect(Supabase.deleteStorageFiles).not.toHaveBeenCalled();
});

test("with deleting switched on only the old unused file is removed", async () => {
  const out = await StorageCheck.run(h.pool, { deleteFiles: true });
  expect(out.deleted).toBe(1);
  expect(Supabase.deleteStorageFiles).toHaveBeenCalledWith(["a/orphan.jpg"]);
});

test("a broker's avatar is in use, not an orphan", async () => {
  await h.query("INSERT INTO storage.objects (bucket_id, name, created_at, metadata) VALUES ('listing-images', 'avatars/me.jpg', NOW() - INTERVAL '10 days', '{\"size\": 10}')");
  await h.query("UPDATE brokers SET avatar_path = 'avatars/me.jpg' WHERE id = $1", [h.BROKERS.broker.id]);
  expect((await StorageCheck.run(h.pool, { deleteFiles: false })).orphans).toBe(1);
});

describe("on R2 the bucket itself is listed", () => {
  const old = new Date(Date.now() - 10 * 24 * 3600 * 1000);
  let bucket;
  beforeEach(async () => {
    const a = h.BROKERS.admin.agency_id;
    bucket = [
      ...["used_1.jpg", "used_2.jpg", "used_3.jpg"].map((n) => ({ key: `listings/${a}/web/${n}`, size: 10, modified: old })),
      { key: `thumbs/listings/${a}/web/used_1.jpg`, size: 1, modified: old },
      { key: `listings/${a}/web/orphan.jpg`, size: 700, modified: old },
      { key: `listings/${a}/web/fresh.jpg`, size: 5, modified: new Date() },
      { key: `listings/${a}/web/اسم.jpg`, size: 5, modified: old },
      { key: `${a}/brand/logo-1.png`, size: 5, modified: old },
      { key: "maps/egypt.pmtiles", size: 5, modified: old }
    ];
    Supabase.isR2 = true;
    // Two files a page, so the paging is used too.
    Supabase.listFiles = jest.fn(async (prefix, token) => {
      const all = bucket.filter((f) => f.key.startsWith(prefix));
      const from = Number(token || 0);
      return { files: all.slice(from, from + 2), next: from + 2 < all.length ? String(from + 2) : null };
    });
    await h.query("UPDATE agencies SET logo_url = $2 WHERE id = $1", [a, `https://pub.example.com/${a}/brand/logo-1.png`]);
    // One plain key, one inside JSON, one URL-encoded in a draft-like text.
    await h.query("UPDATE brokers SET avatar_path = $2 WHERE id = $1", [h.BROKERS.broker.id, `listings/${a}/web/used_1.jpg`]);
    await h.query("INSERT INTO web_imports (agency_id, broker_id, kind, payload) VALUES ($1, $2, 'group', $3::jsonb)",
      [a, h.BROKERS.broker.id, JSON.stringify({ photos: { 1: [{ url: `listings/${a}/web/used_2.jpg` }] }, link: `https://x/?u=listings%2F${a}%2Fweb%2Fused_3.jpg` })]);
  });
  afterEach(() => { delete Supabase.isR2; delete Supabase.listFiles; delete process.env.R2_CLEANUP_DELETE; delete process.env.STORAGE_CLEANUP_DELETE; });

  test("only the old, unmentioned app file is reported, and the old storage's switch deletes nothing", async () => {
    process.env.STORAGE_CLEANUP_DELETE = "true";
    expect(await StorageCheck.run(h.pool)).toMatchObject({ orphans: 1, orphan_bytes: 700, deleted: 0, dry_run: true });
    expect(Supabase.deleteStorageFiles).not.toHaveBeenCalled();
  });

  test("R2_CLEANUP_DELETE removes it", async () => {
    process.env.R2_CLEANUP_DELETE = "true";
    expect((await StorageCheck.run(h.pool)).deleted).toBe(1);
    expect(Supabase.deleteStorageFiles).toHaveBeenCalledWith([`listings/${h.BROKERS.admin.agency_id}/web/orphan.jpg`]);
  });

  test("nothing is deleted when most files look unused, or when the bucket cannot be read", async () => {
    await h.query("DELETE FROM web_imports");
    await h.query("UPDATE brokers SET avatar_path = NULL");
    expect(await StorageCheck.run(h.pool, { deleteFiles: true })).toMatchObject({ deleted: 0, dry_run: true, suspicious: true });
    Supabase.listFiles = jest.fn(async () => { throw new Error("R2 list 500"); });
    await expect(StorageCheck.run(h.pool, { deleteFiles: true })).rejects.toThrow("R2 list 500");
    expect(Supabase.deleteStorageFiles).not.toHaveBeenCalled();
  });
});

test("the CRM owner is alerted after a dry run that found files", async () => {
  await h.query("INSERT INTO crm_jobs (name, watermark) VALUES ('storage_check', '{\"orphans\": 3, \"bytes\": 3145728, \"dry_run\": true}') ON CONFLICT (name) DO UPDATE SET watermark = EXCLUDED.watermark");
  expect((await Alerts.due(h.pool)).map((a) => a.key).some((k) => k.startsWith("storage_orphans:"))).toBe(true);
});

test("the delete switch accepts stray spaces, case and quotes", () => {
  for (const v of ["true", " true ", "TRUE", "'true'", "1", "yes"]) expect(StorageCheck.deleteSwitchOn(v)).toBe(true);
  for (const v of ["", undefined, "false", "0", "no", "tru"]) expect(StorageCheck.deleteSwitchOn(v)).toBe(false);
});

test("after a run that deleted files the owner sees that deletion ran, not a dry-run prompt", async () => {
  await h.query("INSERT INTO crm_jobs (name, watermark) VALUES ('storage_check', '{\"orphans\": 1, \"bytes\": 2000, \"dry_run\": false, \"deleted\": 1}') ON CONFLICT (name) DO UPDATE SET watermark = EXCLUDED.watermark");
  const keys = (await Alerts.due(h.pool)).map((a) => a.key);
  expect(keys.some((k) => k.startsWith("storage_deleted:"))).toBe(true);
  expect(keys.some((k) => k.startsWith("storage_orphans"))).toBe(false);
});

test("a small copy is in use while its original is, and unused when its original is not", async () => {
  await h.query(`INSERT INTO storage.objects (bucket_id, name, created_at, metadata) VALUES
    ('listing-images', 'thumbs/a/used.jpg', NOW() - INTERVAL '10 days', '{"size": 100}'),
    ('listing-images', 'thumbs/a/orphan.jpg', NOW() - INTERVAL '10 days', '{"size": 300}')`);
  const out = await StorageCheck.run(h.pool, { deleteFiles: true });
  expect(out.deleted).toBe(2);
  expect(Supabase.deleteStorageFiles).toHaveBeenCalledWith(["a/orphan.jpg", "thumbs/a/orphan.jpg"]);
});
