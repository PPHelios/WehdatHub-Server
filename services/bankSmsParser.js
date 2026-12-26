// services/bankSmsParser.js — Parses incoming bank SMS / InstaPay alerts for amount and WH- reference.
"use strict";

const REF_RE = /\bWH-([A-Z0-9]{4,10})\b/i;
const AMOUNT_RE = /(?:EGP|ج\.?م|جنيه|مبلغ)\s*([\d,]+(?:\.\d{1,2})?)(?!\d|\.\d)|(?<![\d.,\-])([\d,]+(?:\.\d{1,2})?)(?!\d|\.\d)\s*(?:EGP|ج\.?م|جنيه)/i;

/**
 * Extracts reference code (WH-XXXXXX) and numeric amount from a bank SMS.
 * @param {string} text
 * @returns {{ reference: string | null, amount: number | null, isBankSms: boolean, incoming: boolean }}
 */
function parseBankSms(text) {
  const str = String(text || "")
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/٫/g, ".")
    .replace(/٬/g, ",")
    .trim();
  if (!str) return { reference: null, amount: null, isBankSms: false, incoming: false };

  const refMatch = REF_RE.exec(str);
  const reference = refMatch ? `WH-${refMatch[1].toUpperCase()}` : null;

  const depositText = str.split(/\b(?:available\s+|current\s+|remaining\s+)?balance\b|الرصيد/i, 1)[0];
  const amtMatch = AMOUNT_RE.exec(depositText);
  let amount = null;
  if (amtMatch) {
    const rawNum = (amtMatch[1] || amtMatch[2] || "").replace(/,/g, "");
    const parsed = parseFloat(rawNum);
    if (Number.isFinite(parsed) && parsed > 0) amount = parsed;
  }

  const isBankSms = /إنستاباي|instapay|ipn|تحويل|transfer|credited|حسابك/i.test(str);

  const incoming = /\bcredited\b|\binward\s+(?:ipn\s+)?transfer\b|إيداع|ايداع|تم إضافة|تم اضافة|تم استلام تحويل/i.test(depositText) &&
    !/\b(?:debited|sent|failed|reversed|refund\w*|cancel\w*|declin\w*|reject\w*|unsuccessful|not\s+credited|will\s+be\s+credited)\b|خصم|فشل|مرفوض|معكوس|ملغ|استرداد/i.test(str);
  return { reference, amount, isBankSms, incoming };
}

module.exports = { parseBankSms };
