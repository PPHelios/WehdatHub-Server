// tests/web/store-cross-channel.test.js — storeEligible, store-aware ladderOf, isStoreManaged (incl. paused),
// web Solo double-bill guard, upgrade proration credits web 199 EGP, /app/billing & /app/join notices,
// teamJoin.accept clamping web_paid_until, teamJoin.leave restoring active store sub vs expired eligible, and /me/delete warning.
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const Billing = require("../../services/billing");
const OwnerAgencies = require("../../services/ownerAgencies");
const TeamJoin = require("../../services/teamJoin");
const WebAuth = require("../../lib/webAuth");

jest.setTimeout(60000);

let h;
beforeAll(async () => { h = await createHarness(); });
afterAll(closeHarness);

async function makeAgency(slug, cols = {}) {
  const { rows: [ag] } = await h.pool.query(
    `INSERT INTO agencies (name, slug, approval, plan, paid_until, web_paid_until, trial_ends_at, pilot, extra_seats, store_provider, store_status, store_auto_renew, store_expires_at)
     VALUES ($1, $2, 'approved', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
    [
      `Ag ${slug}`, slug, cols.plan || "solo",
      cols.paid_until || null, cols.web_paid_until || null, cols.trial_ends_at || null,
      Boolean(cols.pilot), cols.extra_seats || 0,
      cols.store_provider || null, cols.store_status || null, Boolean(cols.store_auto_renew), cols.store_expires_at || null
    ]
  );
  const phone = `2010${String(Math.floor(Math.random() * 90000000 + 10000000))}`;
  const { rows: [owner] } = await h.pool.query(
    `INSERT INTO brokers (agency_id, name, phone_number, role, is_active, preferred_lang)
     VALUES ($1, 'Owner', $2, 'owner', true, 'en') RETURNING *`,
    [ag.id, phone]
  );
  return { agencyId: ag.id, owner };
}

test("Billing.storeEligible, isStoreManaged (incl. paused), and store-aware ladderOf", () => {
  const now = new Date("2026-12-27T12:00:00Z");
  const future = new Date(now.getTime() + 10 * 86400000).toISOString();
  const past = new Date(now.getTime() - 86400000).toISOString();

  expect(Billing.storeEligible({ plan: "trial", trial_ends_at: future }, 1, now).eligible).toBe(true);
  expect(Billing.storeEligible({ plan: "trial_team", trial_ends_at: future }, 1, now).eligible).toBe(true);
  expect(Billing.storeEligible({ plan: "team", paid_until: past }, 1, now).eligible).toBe(true);
  expect(Billing.storeEligible({ plan: "solo", pilot: true }, 1, now)).toEqual({ eligible: false, reason: "pilot" });
  expect(Billing.storeEligible({ plan: "team" }, 2, now)).toEqual({ eligible: false, reason: "multi_seat" });
  expect(Billing.storeEligible({ plan: "solo", extra_seats: 1 }, 1, now)).toEqual({ eligible: false, reason: "extra_seats" });
  expect(Billing.storeEligible({ plan: "team", paid_until: future }, 1, now)).toEqual({ eligible: false, reason: "non_solo_paid" });
  expect(Billing.storeEligible({ plan: "solo", paid_until: future, web_paid_until: future }, 1, now)).toEqual({ eligible: false, reason: "web_paid_active" });

  // isStoreManaged includes Play paused even though auto_renew is false.
  expect(Billing.isStoreManaged({ store_provider: "play_store", store_status: "paused", store_auto_renew: false }, now)).toBe(true);
  expect(Billing.isStoreManaged({ store_provider: "app_store", store_status: "active", store_auto_renew: true, store_expires_at: future }, now)).toBe(true);
  expect(Billing.isStoreManaged({ store_provider: "app_store", store_status: "cancelled", store_auto_renew: false, store_expires_at: future }, now)).toBe(false);
  expect(Billing.isStoreManaged({ store_provider: "app_store", store_status: "expired", store_auto_renew: false, store_expires_at: past }, now)).toBe(false);

  // Store-aware ladderOf skips duplicate 3-day full-access grace on expired/refunded when web_paid_until <= now.
  const lExp = Billing.ladderOf({ plan: "solo", paid_until: past, store_provider: "app_store", store_status: "expired" }, now);
  expect(lExp.phase).toBe("readonly");
  const lRef = Billing.ladderOf({ plan: "solo", paid_until: past, store_provider: "app_store", store_status: "refunded" }, now);
  expect(lRef.phase).toBe("readonly");
  const lAfterRo = Billing.ladderOf({ plan: "solo", paid_until: new Date(now.getTime() - 8 * 86400000).toISOString(), store_provider: "app_store", store_status: "expired" }, now);
  expect(lAfterRo.phase).toBe("blocked");
});

test("web Solo blocked while store-managed, Team upgrade allowed & credits web 199 EGP, ownerAgencies maintains web_paid_until", async () => {
  const now = new Date("2026-12-27T12:00:00Z");
  const future = new Date(now.getTime() + 15 * 86400000).toISOString();
  const { agencyId, owner } = await makeAgency("cross-solo", {
    plan: "solo", paid_until: future, store_provider: "play_store", store_status: "paused", store_auto_renew: false, store_expires_at: future
  });

  // Insert a store payment at gross 300 EGP and run keepTerms (must omit terms.price!).
  const { rows: [p] } = await h.pool.query(
    `INSERT INTO payments (agency_id, kind, plan, months, amount_egp, received_egp, status, gift, reference, confirmed_at, detail)
     VALUES ($1, 'plan', 'solo', 1, 300, 224, 'confirmed', false, 'RC-CROSS00000001', $2, '{"channel":"store","store":"play_store"}'::jsonb) RETURNING id`,
    [agencyId, now.toISOString()]
  );
  await Billing.keepTerms(h.pool, p.id, "solo");
  const [kept] = await h.query("SELECT terms FROM payments WHERE id = $1", [p.id]);
  expect(kept.terms.price).toBeUndefined();

  // Web Solo renewal refused with store_managed; Team upgrade allowed.
  const soloReq = await Billing.requestPayment(h.pool, owner, { kind: "plan", plan: "solo", months: 1 }, { now });
  expect(soloReq.error).toBe("store_managed");
  const agency = await Billing.agencyRow(h.pool, agencyId);
  const upQuote = Billing.quoteUpgrade(agency, "team", now);
  expect(upQuote.amount).toBeGreaterThan(0);
  // Team (599) - Solo web list (199) = 400 EGP/mo * (15/30) = 200 EGP (NOT 300 EGP basis!).
  expect(upQuote.detail.fromPerMonth).toBe(199);

  // Billing.priceChange skips store payments.
  expect(await Billing.priceChange(h.pool, agencyId, { now })).toBeNull();

  // OwnerAgencies.setPlan updates web_paid_until alongside paid_until.
  const newEnd = new Date(now.getTime() + 45 * 86400000);
  await OwnerAgencies.setPlan(h.pool, { id: h.BROKERS.admin.id, role: "owner" }, agencyId, { plan: "solo", until: newEnd.toISOString().slice(0, 10) }, { now });
  const updated = await Billing.agencyRow(h.pool, agencyId);
  expect(new Date(updated.web_paid_until).getTime()).toBe(new Date(updated.paid_until).getTime());

  // /me/delete returns hasActiveStoreSubscription when active auto-renewing.
  await h.query("UPDATE agencies SET store_status = 'active', store_auto_renew = true, store_provider = 'app_store', store_expires_at = $2 WHERE id = $1", [agencyId, future]);
  const code = await WebAuth.issueLoginCode(h.pool, { id: owner.id, agency_id: agencyId });
  const tok = (await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: owner.phone_number, code })).body.token;
  const delInfo = await request(h.app.app).get("/api/v1/me/delete").set("Authorization", `Bearer ${tok}`);
  expect(delInfo.status).toBe(200);
  expect(delInfo.body.hasActiveStoreSubscription).toBe(true);
  expect(delInfo.body.storeProvider).toBe("app_store");
});

test("Solo joining a team warns in situation & /app/join, clamps paid_until + web_paid_until, and leaving restores active store sub", async () => {
  const now = new Date();
  const future = new Date(now.getTime() + 20 * 86400000).toISOString();
  const { agencyId: soloId, owner: soloOwner } = await makeAgency("join-solo-active", {
    plan: "solo", paid_until: future, web_paid_until: future,
    store_provider: "app_store", store_status: "active", store_auto_renew: true, store_expires_at: future
  });
  const { agencyId: teamId, owner: teamOwner } = await makeAgency("join-team-dest", {
    plan: "team", paid_until: future
  });

  const joinUrl = await TeamJoin.createInvite(h.pool, teamOwner, soloOwner, { name: soloOwner.name, role: "broker" }, now);
  const token = new URL(joinUrl).searchParams.get("t");

  const sit = await TeamJoin.situation(h.pool, token, soloOwner, { now });
  expect(sit.ok).toBe(true);
  expect(sit.storeSubscription).toMatchObject({ provider: "app_store", status: "active" });

  // Verify /app/join HTML shows store cancellation warning.
  const { agent } = await require("../harness/web").signIn(h, soloOwner);
  const joinPage = await agent.get(`/app/join?t=${token}`);
  expect(joinPage.status).toBe(200);
  expect(joinPage.text).toMatch(/App Store|Google Play/);

  // Accept invite -> clamps both paid_until and web_paid_until.
  const acc = await TeamJoin.accept(h.pool, token, soloOwner, { choice: "keep", now });
  expect(acc.ok).toBe(true);
  expect(acc.orphanedStore).toMatchObject({ provider: "app_store" });
  const closedSolo = await Billing.agencyRow(h.pool, soloId);
  expect(new Date(closedSolo.paid_until).getTime()).toBeLessThanOrEqual(now.getTime() + 2000);
  expect(new Date(closedSolo.web_paid_until).getTime()).toBeLessThanOrEqual(now.getTime() + 2000);

  // Leave team while store subscription is still unexpired -> restores paid_until immediately!
  const [teamBroker] = await h.query("SELECT * FROM brokers WHERE id = $1", [acc.brokerId]);
  const left = await TeamJoin.leave(h.pool, teamBroker, { now });
  expect(left.ok).toBe(true);
  expect(left.restored).toBe(true);
  const reopenedSolo = await Billing.agencyRow(h.pool, soloId);
  expect(new Date(reopenedSolo.paid_until).getTime()).toBe(new Date(future).getTime());

  // Expired store sub after leaving -> storeEligible is true so they can resubscribe via IAP.
  const past = new Date(now.getTime() - 5 * 86400000).toISOString();
  await h.query("UPDATE agencies SET paid_until = $2, web_paid_until = NULL, store_status = 'expired', store_auto_renew = false, store_expires_at = $2 WHERE id = $1", [soloId, past]);
  const expSolo = await Billing.agencyRow(h.pool, soloId);
  expect(Billing.storeEligible(expSolo, 1, now).eligible).toBe(true);
});
