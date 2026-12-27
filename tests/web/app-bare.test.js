"use strict";

const AppBare = require("../../web/appBare");

test("a page opened from the app has no link to prices, and keeps the flag", () => {
  const out = AppBare.bare('<a class="brand" href="/">Hub</a><a href="/#plans">Plans</a><a href="/app/billing">Billing</a><a href="?lang=en">EN</a><a href="/app/guide?page=units#a">Guide</a><a href="mailto:x@y.z">Mail</a>');
  expect(out).toBe('<span class="brand">Hub</span><a href="?lang=en&amp;app=1">EN</a><a href="/app/guide?page=units&amp;app=1#a">Guide</a><a href="mailto:x@y.z">Mail</a>');
});
