// tests/unit/bank-sms-parser.test.js
"use strict";

const assert = require("node:assert");
const { parseBankSms } = require("../../services/bankSmsParser");

test("parseBankSms: extracts Arabic CIB InstaPay alert", () => {
  const sms = "تم استلام تحويل لحظي بمبلغ 1,990.00 جم في حسابك 1234**** عبر إنستاباي. ملاحظات: WH-7K2X9. الرصيد المتاح: 50,000";
  const res = parseBankSms(sms);
  assert.strictEqual(res.reference, "WH-7K2X9");
  assert.strictEqual(res.amount, 1990);
  assert.strictEqual(res.isBankSms, true);
  assert.strictEqual(res.incoming, true);
});

test("parseBankSms: extracts English QNB InstaPay alert", () => {
  const sms = "Inward IPN transfer of EGP 599.00 credited to your account. Remarks: WH-AB12CD.";
  const res = parseBankSms(sms);
  assert.strictEqual(res.reference, "WH-AB12CD");
  assert.strictEqual(res.amount, 599);
  assert.strictEqual(res.isBankSms, true);
});

test("parseBankSms: handles missing reference but recognizes deposit", () => {
  const sms = "تم استلام تحويل بمبلغ 1075 جم عبر إنستاباي من أحمد علي";
  const res = parseBankSms(sms);
  assert.strictEqual(res.reference, null);
  assert.strictEqual(res.amount, 1075);
  assert.strictEqual(res.isBankSms, true);
});

test("parseBankSms: ignores non-banking spam", () => {
  const sms = "Hello, your order is ready for pickup.";
  const res = parseBankSms(sms);
  assert.strictEqual(res.reference, null);
  assert.strictEqual(res.amount, null);
  assert.strictEqual(res.isBankSms, false);
});

test("outgoing and failed transfers cannot confirm a payment", () => {
  assert.strictEqual(parseBankSms("Transfer sent for EGP 599. WH-AB12CD").incoming, false);
  assert.strictEqual(parseBankSms("Transfer failed before funds were credited. EGP 599. WH-AB12CD").incoming, false);
});

test("an available balance is never used as the deposit amount", () => {
  expect(parseBankSms("Transfer credited. WH-AB12CD. Available balance EGP 599.").amount).toBeNull();
});

test("normalizes Eastern Arabic digits and accepts dotted ج.م", () => {
  const res = parseBankSms("تم إيداع ٥٠٠ ج.م في حسابك WH-AB12CD");
  assert.strictEqual(res.amount, 500);
  assert.strictEqual(res.reference, "WH-AB12CD");
  assert.strictEqual(res.incoming, true);

  const dec = parseBankSms("تم استلام تحويل بمبلغ ١٬٩٩٠٫٥٠ ج.م عبر إنستاباي WH-XY99ZZ");
  assert.strictEqual(dec.amount, 1990.5);
  assert.strictEqual(dec.incoming, true);
});

test("rejects negative amounts and avoids truncating extra decimal digits", () => {
  assert.strictEqual(parseBankSms("Transfer credited -500 EGP WH-AB12CD").amount, null);
  assert.strictEqual(parseBankSms("Transfer credited EGP -500 WH-AB12CD").amount, null);
  assert.strictEqual(parseBankSms("Transfer credited EGP 500.123 WH-AB12CD").amount, null);
  assert.strictEqual(parseBankSms("Transfer credited 500.123 EGP WH-AB12CD").amount, null);
  assert.strictEqual(parseBankSms("Transfer credited EGP 500. WH-AB12CD").amount, 500);
});

test("rejects reversed, refunded, cancelled, non-final and Arabic reversal alerts", () => {
  for (const sms of [
    "Inward IPN transfer WH-AB12CD EGP 500 was reversed",
    "EGP 500 credited refund WH-AB12CD",
    "Inward transfer EGP 500 cancelled WH-AB12CD",
    "EGP 500 declined WH-AB12CD",
    "EGP 500 rejected WH-AB12CD",
    "EGP 500 unsuccessful credit WH-AB12CD",
    "EGP 500 not credited to your account WH-AB12CD",
    "EGP 500 will be credited shortly WH-AB12CD",
    "تم إيداع 500 ج.م معكوس WH-AB12CD",
    "تم استلام تحويل 500 جم ملغي WH-AB12CD",
    "تم إيداع 500 جم استرداد WH-AB12CD"
  ]) {
    assert.strictEqual(parseBankSms(sms).incoming, false, `Expected incoming=false for: ${sms}`);
  }
});
