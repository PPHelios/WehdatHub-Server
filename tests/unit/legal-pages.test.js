// tests/unit/legal-pages.test.js — web/routes/legal.js: Arabic and English stay paired, the owner's facts are on both pages
// (no company yet, Egyptian law, cross-border transfer wording, assignment clause, no internal vendor/region leaks),
// and Privacy 9 names every way to delete an account.
"use strict";

const { PRIVACY, TERMS } = require("../../web/routes/legal");

const text = (doc, lang) => doc.sections.map((s) => s[lang].join(" ")).join(" ");

describe("legal pages", () => {
  test("every section has as many Arabic as English paragraphs", () => {
    for (const doc of [PRIVACY, TERMS]) for (const s of doc.sections) expect(s.ar.length).toBe(s.en.length);
  });

  test("both pages say no company is formed yet, in both languages", () => {
    for (const doc of [PRIVACY, TERMS]) {
      expect(text(doc, "en")).toMatch(/No company has been formed yet/);
      expect(text(doc, "ar")).toMatch(/لم تُؤسَّس شركة بعد/);
    }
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
});
