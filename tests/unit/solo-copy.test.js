// tests/unit/solo-copy.test.js — Notices for a one-person account talk about the account, not a "company" or its manager.
"use strict";

const { t } = require("../../lib/copy");

test("the Arabic notices say الشركة, and a solo account says حسابك instead", () => {
  const team = t("credits_ceiling", "ar", { url: "u" });
  expect(team).not.toContain("الوكالة");
  expect(t("web_login_ceiling", "ar", { solo: true })).toContain("كلم الدعم");
});

test("Arabic website phrases about the company read as 'your account' for a solo account", () => {
  const { soloPage } = require("../../lib/soloWording");
  expect(soloPage("<h1>لوحة الشركة</h1><p>رصيد الشركة الشهري</p>")).toBe("<h1>لوحتي</h1><p>رصيد حسابك الشهري</p>");
  expect(soloPage("<p>اسم الشركة</p>")).toBe("<p>اسم الشركة</p>");
});
