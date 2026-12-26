// The configured SMS relay forwards bank alerts to the owner for review; none of them confirms a payment.
"use strict";

const { timingSafeEqual } = require("node:crypto");
const { parseBankSms } = require("../services/bankSmsParser");
const Billing = require("../services/billing");
const BillingNotices = require("../services/billingNotices");
const ErrorReports = require("../lib/errorReports");

const senderKey = (value) => String(value || "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
/** Only an SMS from a bank sender id listed in BANK_SMS_SENDERS is shown as a match for a payment; none listed means no message is. */
const trustedSender = (sender) => {
  const key = senderKey(sender);
  return Boolean(key) && String(process.env.BANK_SMS_SENDERS || "").split(",").some((entry) => senderKey(entry) === key);
};

function register(api, { pool }) {
  api.post("/webhooks/bank-sms", async (req, res) => {
    const secret = process.env.BANK_WEBHOOK_SECRET;
    if (!secret) return res.status(503).json({ error: "sms_disabled" });
    const provided = Buffer.from(req.get("x-bank-webhook-secret") || "");
    const expected = Buffer.from(secret);
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      return res.status(401).json({ error: "unauthorized" });
    }
    const channels = await Billing.paymentChannels(pool);
    if (!channels?.sms) return res.status(503).json({ error: "sms_disabled" });
    const body = req.body || {};
    const text = body.message || body.text || body.body;
    if (typeof text !== "string" || !text.trim() || text.length > 3000) return res.status(422).json({ error: "invalid_message" });
    const sender = String(body.sender || body.from || "Unknown").slice(0, 120);
    const { reference, amount, incoming } = parseBankSms(text);
    const payment = reference ? (await pool.query(
      "SELECT p.*, a.name AS agency_name FROM payments p JOIN agencies a ON a.id = p.agency_id WHERE p.reference = $1",
      [reference]
    )).rows[0] : null;
    const exact = Boolean(incoming && payment && amount === Number(payment.amount_egp) && trustedSender(sender));
    if (exact && payment.status === "confirmed") return res.json({ ok: true, matched: true, payment: reference });
    // An SMS never confirms a payment: the owner reads it and decides. The confirm button comes only with an exact match.
    const waiting = exact && payment.status === "pending";
    const details = [
      "Bank SMS",
      `Sender: ${sender}`,
      `Reference: ${reference || "Unknown"} · Amount: ${amount == null ? "Unknown" : `${amount} EGP`}`,
      payment && `Agency: ${payment.agency_name} · ${payment.kind} ${payment.plan || payment.bundle_id || ""} · Expected: ${payment.amount_egp} EGP · ${payment.status}`,
      (waiting ? "Matches this payment. Check the money arrived, then confirm it." : "Not confirmed. Review the payment in CRM.") + (incoming && payment && !trustedSender(sender) ? " (Sender is not in BANK_SMS_SENDERS.)" : ""),
      text
    ].filter(Boolean).join("\n");
    const keyboard = waiting && channels.telegram ? BillingNotices.paymentKeyboard(payment) : null;
    const sent = await ErrorReports.alertOwner(details, { category: "payments", keyboard }).catch(() => false);
    if (!sent) return res.status(503).json({ error: "telegram_delivery_failed" });
    return res.json({ ok: true, matched: false });
  });
}

module.exports = { register };
