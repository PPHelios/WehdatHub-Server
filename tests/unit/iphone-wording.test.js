"use strict";

const { forIphone } = require("../../lib/channels/apppush");

test("iPhones don't get the lines that send people to the website to pay", () => {
  expect(forIphone("Your data is never deleted. Renewals happen on the website.")).toBe("Your data is never deleted.");
  expect(forIphone("بتتحسب المتاحة والمؤرشفة والمباعة. ترقية الباقة من الموقع.")).toBe("بتتحسب المتاحة والمؤرشفة والمباعة.");
  expect(forIphone("A new lead")).toBe("A new lead");
});
