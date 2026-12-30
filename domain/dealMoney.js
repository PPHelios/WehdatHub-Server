"use strict";

const currencies = new Set(Intl.supportedValuesOf("currency"));
const maxBigint = 9223372036854775807n;

function currencyDigits(currency) {
  if (!currencies.has(currency)) return null;
  return new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits;
}

/** Arabic-Indic and Persian digits to 0-9, and the Arabic decimal and thousands marks to . and a plain comma. */
const latinDigits = (value) => String(value ?? "")
  .replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x0660)
  .replace(/[۰-۹]/g, (d) => d.charCodeAt(0) - 0x06F0)
  .replace(/٫/g, ".").replace(/[٬،]/g, ",");

/** "1,000" and "1 000" are thousands; a lone comma with 1-2 digits after it ("12,5") is a decimal point. */
function cleanAmount(amount) {
  const text = latinDigits(amount).trim().replace(/\s+/g, "");
  if (/^\d+,\d{1,2}$/.test(text)) return text.replace(",", ".");
  return /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(text) ? text.replace(/,/g, "") : text;
}

/** The DB and API exchange decimal strings so large amounts retain every minor unit. */
function parseMinor(amount, currency) {
  const digits = currencyDigits(currency);
  const match = /^(\d{1,19})(?:\.(\d{1,3}))?$/.exec(cleanAmount(amount));
  if (digits === null || !match || (match[2]?.length || 0) > digits) return null;
  const units = BigInt(match[1] + (match[2] || "").padEnd(digits, "0"));
  return units <= maxBigint ? units : null;
}

function payoutOwed(earnMinor, collectedMinor, agreedMinor, paidMinor) {
  return (agreedMinor > 0n ? earnMinor * collectedMinor / agreedMinor : 0n) - paidMinor;
}

function decimalAmount(minor, currency) {
  const digits = currencyDigits(currency);
  const value = String(minor);
  const sign = value.startsWith("-") ? "-" : "";
  const raw = (sign ? value.slice(1) : value).padStart(digits + 1, "0");
  return sign + (digits ? `${raw.slice(0, -digits)}.${raw.slice(-digits)}` : raw);
}

/** EGP minor-unit estimate, rounded once per currency aggregate. Rates are EGP per unit. */
const { CURRENCIES, DEFAULT_RATE } = require("./fx");

function estimateEgp(balances, rates) {
  let totalMinor = 0n;
  const missing = [];
  const appliedRates = {};
  for (const [currency, minor] of Object.entries(balances)) {
    if (currency === "EGP") {
      totalMinor += BigInt(minor);
      continue;
    }
    const rate = String(rates?.[currency] ?? (CURRENCIES.includes(currency) ? DEFAULT_RATE : ""));
    const digits = currencyDigits(currency);
    const match = /^(\d{1,12})(?:\.(\d{1,12}))?$/.exec(rate);
    const fraction = match?.[2] || "";
    const numerator = match ? BigInt(match[1] + fraction) : 0n;
    if (digits === null || numerator <= 0n) {
      if (BigInt(minor) !== 0n) missing.push(currency);
      continue;
    }
    const divisor = 10n ** BigInt(digits + fraction.length);
    const scaled = BigInt(minor) * numerator * 100n;
    const absolute = scaled < 0n ? -scaled : scaled;
    const rounded = (absolute + divisor / 2n) / divisor;
    totalMinor += scaled < 0n ? -rounded : rounded;
    appliedRates[currency] = rate;
  }
  return { totalMinor: totalMinor.toString(), missing, appliedRates };
}

/** Per-currency minor totals as people read them: "40,000 EGP + 1,250.50 USD"; "0 EGP" when there is nothing. */
function amountsText(totals) {
  const parts = Object.entries(totals || {}).filter(([, minor]) => BigInt(minor) !== 0n).map(([currency, minor]) => {
    const [whole, cents] = decimalAmount(minor, currency).split(".");
    return `${whole.replace(/\B(?=(\d{3})+$)/g, ",")}${Number(cents) ? `.${cents}` : ""} ${currency}`;
  });
  return parts.join(" + ") || "0 EGP";
}

/** For screens: "284000.00 EGP" reads as "284,000 EGP" (cents only when there are any), and "284,000 ج.م" in Arabic. */
const moneyWords = (text, en) => String(text).replace(/(\d[\d,]*)(\.\d+)? (EGP|USD|EUR)/g, (_, whole, cents = "", code) =>
  `${Number(whole.replace(/,/g, "")).toLocaleString("en-US")}${/^\.0*$/.test(cents) ? "" : cents} ${!en && code === "EGP" ? "ج.م" : code}`);

module.exports = { moneyWords, latinDigits, currencyDigits, decimalAmount, amountsText, parseMinor, payoutOwed, estimateEgp };
