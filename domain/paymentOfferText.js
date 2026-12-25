// domain/paymentOfferText.js — The payment offer's shared words, pure: the disclaimer (the one copy for web, PDF, Excel
// and WhatsApp) and why an option is outside the developer's limits.
"use strict";

const FULL = {
  ar: "هذا العرض استرشادي ولأغراض التوضيح فقط، ولا يُعد عقدًا أو التزامًا من أي طرف. الأسعار وأنظمة السداد والمساحات والمواعيد قابلة للتغيير في أي وقت دون إشعار مسبق وفقًا لسياسة المطور أو تغيّر الأسعار، والعبرة بما يرد في العقد النهائي الموقَّع.",
  en: "This offer is indicative and for illustration only. It is not a contract or a commitment by any party. Prices, payment plans, areas and dates may change at any time without prior notice, in line with the developer's policy or price changes. Only the final signed contract is binding."
};
const SHORT = {
  ar: "عرض استرشادي، والأسعار وأنظمة السداد قابلة للتغيير في أي وقت دون إشعار مسبق.",
  en: "Indicative offer. Prices and payment plans may change at any time without prior notice."
};

/** quote.exceptions / offer.reasons, in words. Same copy as the app's r_* strings. */
const REASONS = {
  down_payment: ["المقدم أقل من المسموح", "down payment below the minimum"],
  years: ["سنين التقسيط أكتر من المسموح", "more years than allowed"],
  discount: ["الخصم أكبر من المسموح", "discount above the maximum"],
  frequency: ["دورية القسط مش متاحة", "installment frequency not offered"],
  price: ["السعر أقل من سعر الوحدة", "price below the unit price"],
  maintenance: ["الصيانة أقل من المحدد", "maintenance below the set percentage"],
  terms: ["اتشالت دفعات من النظام الأصلي", "payments removed from the original plan"]
};
const reasonText = (reason, lang) => (REASONS[reason] ? REASONS[reason][lang === "en" ? 1 : 0] : String(reason));

const disclaimer = (lang) => FULL[lang === "en" ? "en" : "ar"];
const disclaimerShort = (lang) => SHORT[lang === "en" ? "en" : "ar"];

module.exports = { disclaimer, disclaimerShort, reasonText };
