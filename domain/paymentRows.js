// domain/paymentRows.js — The name of each row of a payment schedule (the kinds of domain/paymentMath.js), pure: the PDF
// and the web pages read the same words.
"use strict";

const KINDS = {
  down: ["المقدم", "Down payment"],
  cash: ["دفع كاش", "Cash payment"],
  installment: ["قسط", "Installment"],
  milestone: ["دفعة", "Milestone payment"],
  delivery: ["دفعة الاستلام", "Payment at delivery"],
  balance: ["باقي المبلغ", "Balance"],
  maintenance: ["الصيانة", "Maintenance"],
  fee: ["مصاريف", "Fee"],
  owner: ["المدفوع للمالك", "Paid to the owner"],
  transfer: ["رسوم التنازل", "Transfer fee"],
  club: ["اشتراك النادي", "Club fee"]
};

/** "قسط 3", "المقدم", a milestone's or fee's own name when it has one. */
function rowLabel(row, lang = "ar") {
  const own = String(row?.label || "").trim();
  if (own && (row.kind === "milestone" || row.kind === "fee")) return own;
  const names = KINDS[row?.kind];
  if (!names) return own;
  const name = names[lang === "en" ? 1 : 0];
  return row.kind === "installment" && row.n ? `${name} ${row.n}` : name;
}

module.exports = { rowLabel };
