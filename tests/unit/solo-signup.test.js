"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/telegram", () => require("../harness/fake-telegram"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const { createHarness, closeHarness } = require("../harness/app");
const { resetConfig } = require("../../config");
const Signup = require("../../services/signup");
const TrialSignup = require("../../services/trialSignup");

jest.setTimeout(90000);

let h;
beforeAll(() => {
  process.env.TELEGRAM_BOT_USERNAME = "Wehdat_Hub_bot";
  process.env.TELEGRAM_BOT_TOKEN = "123:test";
  process.env.WHATSAPP_BUSINESS_PHONE = "201099990000";
  resetConfig();
});

beforeEach(async () => {
  h = await createHarness();
  await Signup.setOpen(h.pool, true);
});

afterEach(async () => {
  await closeHarness(h);
});

describe("TrialSignup WhatsApp send-first & solo/team dynamic tiers", () => {
  test("start with channel whatsapp returns wa.me link with VERIFY token and activates on matching phone", async () => {
    const started = await TrialSignup.start(
      h.pool,
      { agency: "Kareem Solo", name: "Kareem", phone: "01012345678", lang: "ar", tier: "solo", channel: "whatsapp" },
      { waNumber: "201099990000" }
    );
    expect(started.ok).toBe(true);
    expect(started.channel).toBe("whatsapp");
    expect(started.url).toContain("https://wa.me/201099990000?text=");
    expect(started.token).toMatch(/^su_/);

    // Mismatched sender phone fails without consuming token
    const mismatch = await TrialSignup.verifyWhatsApp(h.pool, started.token, "201199998888");
    expect(mismatch.error).toBe("mismatch");

    // Matching sender phone activates agency, owner broker, and allows silent login
    const pendingPoll = await TrialSignup.consumeVerifiedSignup(h.pool, started.pollToken);
    expect(pendingPoll.status).toBe("pending");

    const verified = await TrialSignup.verifyWhatsApp(h.pool, started.token, "201012345678");
    expect(verified.ok).toBe(true);
    expect(verified.agency.name).toBe("Kareem Solo");
    expect(verified.broker.is_active).toBe(true);
    expect(verified.loginCode).toBeUndefined();
    await TrialSignup.purge(h.pool);

    // App poll consumes the verified signup once and rejects replays
    const polled = await TrialSignup.consumeVerifiedSignup(h.pool, started.pollToken);
    expect(polled.status).toBe("verified");
    expect(polled.broker.id).toBe(verified.broker.id);
    expect((await TrialSignup.consumeVerifiedSignup(h.pool, started.pollToken)).status).toBe("expired");

    // Returning WhatsApp-only user can sign in with zero-outbound LOGIN token polling
    const loginStart = await TrialSignup.startWaLogin(h.pool, "01012345678", { waNumber: "201099990000" });
    expect(loginStart.ok).toBe(true);
    expect(loginStart.url).toContain("LOGIN%20li_");
    expect((await TrialSignup.consumeWaLogin(h.pool, loginStart.pollToken)).status).toBe("pending");
    expect((await TrialSignup.verifyWaLogin(h.pool, loginStart.token, "201199998888")).error).toBe("mismatch");
    expect((await TrialSignup.verifyWaLogin(h.pool, loginStart.token, "201012345678")).ok).toBe(true);
    const loginPoll = await TrialSignup.consumeWaLogin(h.pool, loginStart.pollToken);
    expect(loginPoll.status).toBe("verified");
    expect(loginPoll.broker.id).toBe(verified.broker.id);
    expect((await TrialSignup.consumeWaLogin(h.pool, loginStart.pollToken)).status).toBe("expired");

    // A verified request cannot be redeemed after its 15-minute expiry
    const expiredLogin = await TrialSignup.startWaLogin(h.pool, "01012345678", { waNumber: "201099990000" });
    expect((await TrialSignup.verifyWaLogin(h.pool, expiredLogin.token, "201012345678")).ok).toBe(true);
    const pastExpiry = new Date(Date.now() + TrialSignup.TTL_MS + 60_000);
    expect((await TrialSignup.consumeWaLogin(h.pool, expiredLogin.pollToken, { now: pastExpiry })).status).toBe("expired");

    // Reusing the same phone for a second trial is blocked
    const second = await TrialSignup.start(
      h.pool,
      { agency: "Kareem 2", name: "Kareem", phone: "01012345678", lang: "ar", tier: "solo", channel: "whatsapp" },
      { waNumber: "201099990000" }
    );
    expect(second.error).toBe("trial_used");
  });
});
