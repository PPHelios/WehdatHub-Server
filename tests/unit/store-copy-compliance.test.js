// tests/unit/store-copy-compliance.test.js — API/push/notification copy contains no website payment steering,
// auto-renewing store subscriptions skip ending-soon reminders, and Billing.priceChange ignores store payments.
"use strict";

const PlanGuard = require("../../lib/planGuard");
const Entitlements = require("../../lib/entitlements");
const AiBlock = require("../../lib/aiBlock");
const CatalogueUpdates = require("../../services/catalogueUpdates");
const Billing = require("../../services/billing");
const BillingNotices = require("../../services/billingNotices");
const Notifications = require("../../lib/notifications");
const { createTestDb } = require("../harness/db");

jest.setTimeout(60000);

const STEER_RE = /(website|الموقع|Billing page|Plan page|\/app\/billing|صفحة الباقة|صفحة الاشتراك|ترقية)/i;

test("surface: 'api' emits neutral copy with zero website/billing-page steering", () => {
  for (const lang of ["ar", "en"]) {
    for (const source of ["blocked", "readonly"]) {
      const t = PlanGuard.refusalText({ source }, lang, { role: "owner" }, { surface: "api" });
      expect(t).not.toMatch(STEER_RE);
    }
    expect(Entitlements.upgradeLine(lang, { owner: true, surface: "api" })).not.toMatch(STEER_RE);
    for (const kind of ["plan", "grace", "trial", "quota"]) {
      expect(AiBlock.text(kind, lang, { owner: true, surface: "api" })).not.toMatch(STEER_RE);
    }
    expect(CatalogueUpdates.errorText({ error: "quota", owner: true }, lang, { surface: "api" })).not.toMatch(STEER_RE);
  }
  // Web defaults stay intact.
  expect(PlanGuard.refusalText({ source: "blocked" }, "en", { role: "owner" })).toMatch(/Billing page/i);
  expect(Entitlements.upgradeLine("en", { owner: true })).toMatch(/Plan page/i);
  expect(AiBlock.text("plan", "en", { owner: true })).toMatch(/Billing page/i);
});

test("notification copy is neutral, remindEnding skips active auto-renewing store subs, and priceChange skips store payments", async () => {
  const { pool: db } = await createTestDb();
  try {
    const now = new Date("2026-12-27T12:00:00Z");
    const inTwoDays = new Date(now.getTime() + 2 * 86400000);
    const { rows: [agStore] } = await db.query(
      `INSERT INTO agencies (name, slug, approval, plan, paid_until, store_provider, store_status, store_auto_renew, store_expires_at)
       VALUES ('Store Solo', 'store-solo-copy', 'approved', 'solo', $1, 'app_store', 'active', true, $1) RETURNING id`,
      [inTwoDays.toISOString()]
    );
    await db.query(
      `INSERT INTO brokers (agency_id, name, phone_number, role, is_active, preferred_lang)
       VALUES ($1, 'Owner One', '201011112222', 'owner', true, 'en')`,
      [agStore.id]
    );
    await db.query(
      `INSERT INTO payments (agency_id, kind, plan, months, amount_egp, received_egp, status, gift, reference, confirmed_at, detail)
       VALUES ($1, 'plan', 'solo', 1, 300, 224, 'confirmed', false, 'RC-COPYTEST0001', $2, '{"channel":"store","store":"app_store"}'::jsonb)`,
      [agStore.id, now.toISOString()]
    );

    expect(await Billing.priceChange(db, agStore.id, { now })).toBeNull();
    const resEnding = await BillingNotices.remindEnding(db, { now });
    expect(resEnding.sent).toBe(0);

    // Web-paid solo agency ending soon receives neutral reminder (no website mention).
    const { rows: [agWeb] } = await db.query(
      `INSERT INTO agencies (name, slug, approval, plan, paid_until)
       VALUES ('Web Solo', 'web-solo-copy', 'approved', 'solo', $1) RETURNING id`,
      [inTwoDays.toISOString()]
    );
    await db.query(
      `INSERT INTO brokers (agency_id, name, phone_number, role, is_active, preferred_lang)
       VALUES ($1, 'Owner Two', '201011113333', 'owner', true, 'en')`,
      [agWeb.id]
    );
    const resWeb = await BillingNotices.remindEnding(db, { now });
    expect(resWeb.sent).toBeGreaterThan(0);

    await Notifications.aiCreditWarning(db, agWeb.id, { level: 100, used: 400, limit: 400, now });
    const { rows: notifs } = await db.query("SELECT title, body FROM notifications WHERE agency_id = $1", [agWeb.id]);
    expect(notifs.length).toBeGreaterThan(0);
    for (const n of notifs) {
      expect(`${n.title || ""} ${n.body || ""}`).not.toMatch(STEER_RE);
    }
  } finally {
    await db.end();
  }
});
