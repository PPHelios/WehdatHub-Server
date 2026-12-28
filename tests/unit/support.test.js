// tests/unit/support.test.js — Pure unit tests for Support Desk rules (labels, unanswered/overdue 4h threshold).
"use strict";

const Support = require("../../services/support");

test("cleanLabel and cleanLabels normalize and deduplicate slugs", () => {
  expect(Support.cleanLabel("  High Priority ")).toBe("high-priority");
  expect(Support.cleanLabel("عاجل جداً")).toBe("عاجل-جداً");
  expect(Support.cleanLabel("bad!chars")).toBeNull();
  expect(Support.cleanLabels("bug, Urgent, BUG, login-issue")).toEqual(["bug", "urgent", "login-issue"]);
});

test("isUnanswered and isOverdue follow the 4-hour rule", () => {
  const now = new Date("2026-12-28T12:00:00Z").getTime();
  const threeHoursAgo = new Date(now - 3 * 3600 * 1000).toISOString();
  const fiveHoursAgo = new Date(now - 5 * 3600 * 1000).toISOString();
  const oneHourAgo = new Date(now - 1 * 3600 * 1000).toISOString();

  expect(Support.isUnanswered({ status: "open", last_user_message_at: threeHoursAgo, last_owner_reply_at: null })).toBe(true);
  expect(Support.isOverdue({ status: "open", last_user_message_at: threeHoursAgo, last_owner_reply_at: null }, now)).toBe(false);
  expect(Support.isOverdue({ status: "open", last_user_message_at: fiveHoursAgo, last_owner_reply_at: null }, now)).toBe(true);
  expect(Support.isUnanswered({ status: "waiting_user", last_user_message_at: fiveHoursAgo, last_owner_reply_at: oneHourAgo })).toBe(false);
  expect(Support.isOverdue({ status: "resolved", last_user_message_at: fiveHoursAgo, last_owner_reply_at: null }, now)).toBe(false);
  expect(Support.isUnanswered({ status: "open", last_user_message_at: oneHourAgo, last_owner_reply_at: threeHoursAgo })).toBe(true);
});
