"use strict";

jest.mock("../../services/billing", () => ({ paymentChannels: jest.fn(), confirmPayment: jest.fn() }));
jest.mock("../../services/billingNotices", () => ({ paymentKeyboard: (p) => [[{ text: "ok", callback_data: `pay_ok:${p.id}` }]] }));
jest.mock("../../lib/errorReports", () => ({ alertOwner: jest.fn().mockResolvedValue(true) }));

const Billing = require("../../services/billing");
const ErrorReports = require("../../lib/errorReports");
const { register } = require("../../api/bankSmsWebhook");

let handle;
const pool = { query: jest.fn() };
const previousSecret = process.env.BANK_WEBHOOK_SECRET;
const previousSenders = process.env.BANK_SMS_SENDERS;

beforeEach(() => {
  jest.clearAllMocks();
  process.env.BANK_WEBHOOK_SECRET = "fixture-relay-secret";
  process.env.BANK_SMS_SENDERS = "CIB, Fixture Bank";
  Billing.paymentChannels.mockResolvedValue({ sms: true, telegram: false });
  Billing.confirmPayment.mockResolvedValue({ ok: true });
  pool.query.mockResolvedValue({ rows: [{ id: 1, agency_name: "Fixture Office", status: "pending", amount_egp: 599 }] });
  register({ post: (_path, fn) => { handle = fn; } }, { pool });
});

afterAll(() => {
  if (previousSenders === undefined) delete process.env.BANK_SMS_SENDERS;
  else process.env.BANK_SMS_SENDERS = previousSenders;
  if (previousSecret === undefined) delete process.env.BANK_WEBHOOK_SECRET;
  else process.env.BANK_WEBHOOK_SECRET = previousSecret;
});

async function send(message, secret = process.env.BANK_WEBHOOK_SECRET, sender = "Fixture Bank") {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  await handle({ get: () => secret, body: { sender, message } }, res);
  return res;
}

test("rejects unauthenticated alerts and fails closed without a configured secret", async () => {
  expect((await send("EGP 599 credited", "incorrect")).status).toHaveBeenCalledWith(401);
  delete process.env.BANK_WEBHOOK_SECRET;
  expect((await send("EGP 599 credited")).status).toHaveBeenCalledWith(503);
  expect(ErrorReports.alertOwner).not.toHaveBeenCalled();
  expect(Billing.confirmPayment).not.toHaveBeenCalled();
});

test.each(["EGP 1 credited. WH-AB12CD", "Transfer sent for EGP 599. WH-AB12CD", "Unmatched alert"])(
  "forwards %s for review without confirming",
  async (message) => {
    await send(message);
    expect(ErrorReports.alertOwner).toHaveBeenCalledWith(expect.stringContaining(message), expect.anything());
    expect(Billing.confirmPayment).not.toHaveBeenCalled();
  }
);

test("an exact incoming payment goes to the owner for review and is never confirmed by itself", async () => {
  const res = await send("EGP 599 credited. WH-AB12CD");
  expect(ErrorReports.alertOwner).toHaveBeenCalledWith(expect.stringContaining("Fixture Office"), { category: "payments", keyboard: null });
  expect(Billing.confirmPayment).not.toHaveBeenCalled();
  expect(res.json).toHaveBeenCalledWith({ ok: true, matched: false });
});

test("with Telegram approval on, only an exact match for a waiting payment carries the confirm button", async () => {
  Billing.paymentChannels.mockResolvedValue({ sms: true, telegram: true });
  const keyboard = () => ErrorReports.alertOwner.mock.calls.at(-1)[1].keyboard;
  await send("EGP 599 credited. WH-AB12CD");
  expect(keyboard()).toEqual([[{ text: "ok", callback_data: "pay_ok:1" }]]);
  await send("EGP 1 credited. WH-AB12CD");
  expect(keyboard()).toBeNull();
  await send("EGP 599 credited. WH-AB12CD", undefined, "+201001234567");
  expect(keyboard()).toBeNull();
  expect(Billing.confirmPayment).not.toHaveBeenCalled();
});

test("a repeat for a payment already confirmed is acknowledged without another alert", async () => {
  pool.query.mockResolvedValueOnce({ rows: [{ id: 1, status: "confirmed", amount_egp: 599 }] });
  expect((await send("EGP 599 credited. WH-AB12CD")).json).toHaveBeenCalledWith({ ok: true, matched: true, payment: "WH-AB12CD" });
  expect(ErrorReports.alertOwner).not.toHaveBeenCalled();
});

test("an unmatched deposit with an undelivered review alert asks the relay to retry", async () => {
  ErrorReports.alertOwner.mockResolvedValueOnce(false);
  expect((await send("EGP 1 credited. WH-AB12CD")).status).toHaveBeenCalledWith(503);
  expect(Billing.confirmPayment).not.toHaveBeenCalled();
});

test("a spoofed sender never confirms a payment: the exact text is forwarded for review", async () => {
  const text = "EGP 599 credited. WH-AB12CD";
  for (const sender of ["+201001234567", "Unknown", "", "Fixture Bank Fake", `CIB ${text}`]) {
    await send(text, undefined, sender);
  }
  // a bank name written inside the message text does not make an unknown sender trusted
  await send(`From: CIB. ${text}`, undefined, "+201001234567");
  expect(Billing.confirmPayment).not.toHaveBeenCalled();
  expect(ErrorReports.alertOwner).toHaveBeenCalledTimes(6);
  expect(ErrorReports.alertOwner.mock.calls[0][0]).toContain("Sender is not in BANK_SMS_SENDERS");
});

test("with no sender list configured every bank SMS is review only", async () => {
  delete process.env.BANK_SMS_SENDERS;
  await send("EGP 599 credited. WH-AB12CD");
  expect(Billing.confirmPayment).not.toHaveBeenCalled();
});

test("the sender is matched ignoring case, spaces and punctuation", async () => {
  for (const sender of ["cib", "Fixture-Bank"]) {
    await send("EGP 599 credited. WH-AB12CD", undefined, sender);
    expect(ErrorReports.alertOwner.mock.calls.at(-1)[0]).toContain("Matches this payment");
  }
});
