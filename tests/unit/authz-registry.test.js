// tests/unit/authz-registry.test.js — lib/authz.js and the command registry matchers
"use strict";

const Authz = require("../../lib/authz");
const R = require("../../lib/registry");

test("canEdit: owner or manager role, same agency only", () => {
  const unit = { agency_id: "A", broker_id: "b1" };
  expect(Authz.canEdit({ id: "b1", agency_id: "A", role: "broker" }, unit)).toBe(true);
  expect(Authz.canEdit({ id: "b2", agency_id: "A", role: "broker" }, unit)).toBe(false);
  for (const role of ["admin", "owner", "manager"]) expect(Authz.canEdit({ id: "b2", agency_id: "A", role }, unit)).toBe(true);
  expect(Authz.canEdit({ id: "b1", agency_id: "B", role: "admin" }, unit)).toBe(false);
});

test("there is exactly one canEdit implementation", () => {
  const fs = require("fs");
  const path = require("path");
  const root = path.join(__dirname, "..", "..");
  const files = [...fs.readdirSync(path.join(root, "routes")).map((f) => `routes/${f}`), ...fs.readdirSync(path.join(root, "lib")).map((f) => `lib/${f}`)];
  const defs = files.filter((f) => f.endsWith(".js") && /function canEdit\s*\(/.test(fs.readFileSync(path.join(root, f), "utf8")));
  expect(defs).toEqual(["lib/authz.js"]);
});

test.each([
  ["اتباعت VIL-08", "status", { action: "sold", code: "VIL-08" }],
  ["VIL-08 اتباعت", "status", { action: "sold", code: "VIL-08" }],
  ["أرشفة HP-201", "status", { action: "archive", code: "HP-201" }],
  ["لسه متاحة HP-201", "status", { action: "available", code: "HP-201" }],
  ["سعر HP-201 9 مليون", "price", { code: "HP-201", priceText: "9 مليون" }],
  ["تعديل سعر HP-201 إلى 9 مليون", "price", { code: "HP-201", priceText: "9 مليون" }],
  ["تعديل HP-201 السعر 9 مليون", "edit", { code: "HP-201", instructions: "السعر 9 مليون" }],
  ["تعديل HP-201", "edit", { code: "HP-201", instructions: null }]
])("%s → %s", (text, name, args) => {
  const hit = R.find(text, {});
  expect(hit.command.name).toBe(name);
  expect(hit.args).toEqual(args);
});

test("routes never query CRM tables directly: lead, deal, request, match and notification reads go through role-scoped services", () => {
  const fs = require("fs");
  const path = require("path");
  const root = path.join(__dirname, "..", "..");
  const dirs = ["routes", "web/routes", "web/views"];
  const files = dirs.flatMap((d) => fs.readdirSync(path.join(root, d)).filter((f) => f.endsWith(".js")).map((f) => `${d}/${f}`));
  expect(files.length).toBeGreaterThan(20);
  const TABLES = "leads|lead_events|lead_requests|lead_matches|lead_erasures|deals|deal_splits|notifications|push_subscriptions";
  const direct = new RegExp(`\\b(?:FROM|JOIN|UPDATE|INTO|DELETE\\s+FROM)\\s+(?:${TABLES})\\b`, "i");
  const offenders = files.filter((f) => direct.test(fs.readFileSync(path.join(root, f), "utf8")));
  expect(offenders).toEqual([]);
});

test("sentences that only contain a keyword are not commands", () => {
  for (const t of ["شقة متاحة في التجمع", "عايز فيلا اتباعت قريب", "السعر كام"]) expect(R.find(t, {})).toBeNull();
});

test("'تم' and 'المزيد' are commands only when their session is open", () => {
  expect(R.find("تم", {})).toBeNull();
  expect(R.find("تم", { editOpen: true }).command.name).toBe("edit_done");
  expect(R.find("المزيد", {})).toBeNull();
  expect(R.find("المزيد", { searchOpen: true }).command.name).toBe("more");
});

test("voice only triggers quick updates", () => {
  expect(R.find("تعديل HP-201", {}, { voice: true })).toBeNull();
  expect(R.find("اتباعت HP-201", {}, { voice: true }).command.name).toBe("status");
});

test("canReassignLead: team lead takes an unassigned queued lead to self or team; broker, manager, other agency", () => {
  const tl = { id: "tl", agency_id: "A", role: "team_lead" };
  const free = { agency_id: "A", assigned_broker_id: null };
  // team lead: unassigned lead only when the agency lets brokers see all leads (the queue is then in their view)
  expect(Authz.canReassignLead(tl, free, null, "tl", true)).toBe(true);
  expect(Authz.canReassignLead(tl, free, "tl", "m1", true)).toBe(true);
  expect(Authz.canReassignLead(tl, free, "other", "x", true)).toBe(false);
  expect(Authz.canReassignLead(tl, free, null, null, true)).toBe(false);
  expect(Authz.canReassignLead(tl, free, null, "tl", false)).toBe(false);
  expect(Authz.canReassignLead(tl, { ...free, is_private: true }, null, "tl", true)).toBe(false);
  expect(Authz.canReassignLead(tl, { agency_id: "B", assigned_broker_id: null }, null, "tl", true)).toBe(false);
  // assigned to a colleague outside the team: still refused
  expect(Authz.canReassignLead(tl, { agency_id: "A", assigned_broker_id: "z", assignee_team_lead_id: "q" }, null, "tl", true)).toBe(false);
  // plain broker never; manager always (own agency only)
  expect(Authz.canReassignLead({ id: "b", agency_id: "A", role: "broker" }, free, null, "b", true)).toBe(false);
  expect(Authz.canReassignLead({ id: "m", agency_id: "A", role: "manager" }, free, null, "x")).toBe(true);
  expect(Authz.canReassignLead({ id: "m", agency_id: "B", role: "manager" }, free, null, "x")).toBe(false);
});
