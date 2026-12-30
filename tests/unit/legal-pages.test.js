// tests/unit/legal-pages.test.js — web/routes/legal.js: Arabic and English stay paired, the owner's facts are on both pages
// (no company yet, Egyptian law, cross-border transfer wording, assignment clause, no internal vendor/region leaks),
// and Privacy 9 names every way to delete an account.
"use strict";

const { PRIVACY, TERMS, OPERATOR_NOTE } = require("../../web/routes/legal");

const text = (doc, lang) => doc.sections.map((s) => s[lang].join(" ")).join(" ");

describe("legal pages", () => {
  test("every section has as many Arabic as English paragraphs", () => {
    for (const doc of [PRIVACY, TERMS]) for (const s of doc.sections) expect(s.ar.length).toBe(s.en.length);
  });

  test("both pages say no company is formed yet, in both languages", () => {
    expect(OPERATOR_NOTE[1]).toMatch(/run by its founder as an individual.*once a company is formally established/i);
    expect(OPERATOR_NOTE[0]).toMatch(/مؤسسه بصفته الشخصية.*فور تأسيس الشركة رسميًا/);
  });

  test("Egyptian law governs and Privacy has generic Law 151/2020 cross-border transfer wording without vendor leaks", () => {
    expect(text(TERMS, "en")).toMatch(/laws of the Arab Republic of Egypt/);
    expect(text(PRIVACY, "en")).toMatch(/governed by the laws of the Arab Republic of Egypt/);
    expect(text(PRIVACY, "en")).toMatch(/Personal Data Protection Law No\. 151 of 2020/);
    expect(text(PRIVACY, "en")).toMatch(/outside the Arab Republic of Egypt/);
    expect(text(PRIVACY, "ar")).toMatch(/قانون حماية البيانات الشخصية المصري رقم ١٥١ لسنة ٢٠٢٠/);
    expect(text(PRIVACY, "ar")).toMatch(/خارج جمهورية مصر العربية/);
    for (const lang of ["ar", "en"]) {
      expect(text(PRIVACY, lang)).not.toMatch(/Oracle Cloud|Cloudflare R2|PostgreSQL|Google Gemini|OpenStreetMap|Google Maps|Google Firebase|Make\.com/i);
    }
  });

  test("Terms include an assignment and transfer clause in both languages", () => {
    expect(text(TERMS, "en")).toMatch(/transfer or assign this agreement/i);
    expect(text(TERMS, "ar")).toMatch(/نقل هذه الاتفاقية وجميع الحقوق والالتزامات/);
  });

  test("Privacy 9 names the app, the web dashboard, the public page and email; the button opens /delete-account", () => {
    const s = PRIVACY.sections[8];
    expect(s.h[1]).toMatch(/Deleting Your Account/);
    for (const lang of ["ar", "en"]) expect(s[lang].join(" ")).toMatch(/@/);
    expect(s.en.join(" ")).toMatch(/public "Delete account" page/);
    expect(s.en.join(" ")).toMatch(/Settings → App settings → "Delete account"/);
  });

  test("Terms 6 covers billing, Paymob KYC refund policy, auto-renewal, 24h cancellation, store refunds, and deletion; Privacy 6 has no RevenueCat name", () => {
    const t6 = TERMS.sections[5];
    expect(t6.ar.length).toBe(6);
    expect(t6.en.length).toBe(6);
    const en = t6.en.join(" ");
    const ar = t6.ar.join(" ");
    expect(en).toMatch(/final and non-refundable once activated/i);
    expect(en).toMatch(/captured and settled more than once/i);
    expect(en).toMatch(/temporary bank holds/i);
    expect(en).toMatch(/original payment method/i);
    expect(en).toMatch(/90 days/i);
    expect(en).toMatch(/Cash refunds are not permitted/i);
    expect(en).toMatch(/7 business days/i);
    expect(en).toMatch(/7–14 business days/i);
    expect(en).toMatch(/chargeback/i);
    expect(en).toMatch(/proof of service delivery/i);
    expect(en).toMatch(/InstaPay or bank transfer/i);
    expect(en).toMatch(/renew automatically.*24 hours/i);
    expect(en).toMatch(/does not automatically cancel/i);
    expect(en).toMatch(/@/);
    expect(ar).toMatch(/نهائية وغير قابلة للاسترداد/);
    expect(ar).toMatch(/الحجز المؤقت لمعاملة فاشلة/);
    expect(ar).toMatch(/نفس وسيلة الدفع الأصلية/);
    expect(ar).toMatch(/٩٠ يومًا/);
    expect(ar).toMatch(/لا يُسمح بالاسترداد النقدي/);
    expect(ar).toMatch(/٧ أيام عمل/);
    expect(ar).toMatch(/٧ إلى ١٤ يوم عمل/);
    expect(ar).toMatch(/كدليل على تسليم الخدمة/);
    expect(ar).toMatch(/إنستاباي/);
    expect(ar).toMatch(/٢٤ ساعة/);
    expect(ar).toMatch(/لا يُلغي تلقائيًا/);
    const { mountLegal } = require("../../web/routes/legal");
    expect(typeof mountLegal).toBe("function");
    const p6 = PRIVACY.sections[5];
    expect(p6.ar.length).toBe(p6.en.length);
    for (const lang of ["ar", "en"]) {
      expect(p6[lang].join(" ")).not.toMatch(/RevenueCat|Paymob|xPay/i);
      expect(text(TERMS, lang)).not.toMatch(/Paymob|xPay/i);
    }
    expect(p6.en.join(" ")).toMatch(/In-app subscription management providers/i);
    expect(p6.ar.join(" ")).toMatch(/مزودو إدارة الاشتراكات داخل التطبيق/);
    expect(p6.en.join(" ")).toMatch(/payment service providers and their affiliates.*both inside and outside the Arab Republic of Egypt/i);
    expect(p6.ar.join(" ")).toMatch(/مزودي خدمات الدفع والشركات التابعة لهم.*داخل جمهورية مصر العربية وخارجها/);
  });
});
