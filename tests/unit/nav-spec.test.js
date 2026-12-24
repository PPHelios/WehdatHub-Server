// tests/unit/nav-spec.test.js — lib/navSpec.js: each role's bar and menu groups (spec-server.md sections 1 and 2),
// and every icon the menu names exists on the website (the app checks the same list on its side).
"use strict";

const Nav = require("../../lib/navSpec");
const { PATHS } = require("../../web/icons");

const who = (role, extra = {}) => ({ id: "b1", role, ...extra });
const barOf = (role, rights) => Nav.forBroker(who(role), { rights }).tabs.map((t) => t.key);
const itemsOf = (role, rights) => Nav.forBroker(who(role), { rights }).groups.flatMap((g) => g.items.map((i) => i.key));
const groupsOf = (role) => Nav.forBroker(who(role)).groups.map((g) => g.key);

test("the bar per role matches the parity table", () => {
  expect(barOf("broker")).toEqual(["leads", "units", "search", "calendar", "more"]);
  expect(barOf("team_lead")).toEqual(["team", "leads", "search", "units", "more"]);
  expect(barOf("manager")).toEqual(["team", "leads", "search", "dashboard", "more"]);
  expect(barOf("admin")).toEqual(["team", "leads", "search", "dashboard", "more"]);
  expect(barOf("owner")).toEqual(["team", "dashboard", "search", "leads", "more"]);
  expect(barOf("data_entry")).toEqual(["units", "search", "add", "owners", "more"]);
});

test("the centre button is the role's main shortcut, and only data entry has Add on the bar", () => {
  const centre = { broker: "search", team_lead: "search", manager: "search", admin: "search", owner: "search", data_entry: "add" };
  for (const [role, key] of Object.entries(centre)) {
    const tabs = Nav.forBroker(who(role)).tabs;
    expect(tabs).toHaveLength(5);
    expect(tabs[2]).toMatchObject({ key, fab: true });
    expect(tabs.filter((t) => t.fab)).toHaveLength(1);
  }
  for (const role of ["broker", "team_lead", "manager", "owner"]) {
    expect(Nav.forBroker(who(role)).groups[0].items[0]).toMatchObject({ key: "add", web: "/app/add", onBar: false });
  }
  expect(itemsOf("data_entry")).not.toContain("add");
});

test("groups come in the spec order and a group with no items for the role is left out", () => {
  const work = ["clients", "inventory", "projects", "search", "tracking", "deals"];
  const mine = ["notifications", "settings"];
  expect(groupsOf("broker")).toEqual([...work, ...mine]);
  expect(groupsOf("team_lead")).toEqual([...work, "team", ...mine]);
  expect(groupsOf("manager")).toEqual([...work, "team", "reports", ...mine]);
  expect(groupsOf("owner")).toEqual([...work, "team", "reports", ...mine]);
  expect(groupsOf("data_entry")).toEqual(["clients", "inventory", "search", ...mine]);
});

test("data entry: no Leases, Projects, Inbox, Leads or agency pages; menu is notifications, settings, guide plus its unit work", () => {
  const items = itemsOf("data_entry");
  for (const k of ["leases", "projects", "inbox", "leads", "deals", "dashboard", "team", "usage", "plan"]) expect(items).not.toContain(k);
  for (const k of ["notifications", "settings", "guide", "units", "search", "owners", "import", "waimport", "insights"]) expect(items).toContain(k); // Price per m² is open to every role (Haytham, 2026-11-16)
  const settings = Nav.forBroker(who("data_entry")).groups.find((g) => g.key === "settings").items.map((i) => i.key);
  expect(settings).toEqual(["settings", "guide"]);
});

test("data entry sees Owners only while the agency allows it", () => {
  expect(barOf("data_entry", { owners: false })).toEqual(["units", "search", "add", "settings", "more"]);
  expect(itemsOf("data_entry", { owners: false })).not.toContain("owners");
  expect(itemsOf("data_entry", { owners: false })).not.toContain("confirm");
  expect(barOf("data_entry", { owners: true })).toContain("owners");
});

test("brokers, team leads, managers and the owner all get Leases, Projects and Inbox (app screens)", () => {
  for (const role of ["broker", "team_lead", "manager", "owner"]) for (const k of ["leases", "projects", "inbox"]) expect(itemsOf(role)).toContain(k);
});

test("Plan & payment is a web-only menu row for managers and the owner (paying is on the website only); Invite has no row", () => {
  for (const role of ["broker", "team_lead", "manager", "owner"]) {
    expect(itemsOf(role)).toContain("usage");
    expect(itemsOf(role)).not.toContain("invite");
  }
  for (const role of ["manager", "owner"]) expect(itemsOf(role)).toContain("plan");
  for (const role of ["broker", "team_lead"]) expect(itemsOf(role)).not.toContain("plan");
  const plan = Nav.forBroker(who("owner")).groups.flatMap((g) => g.items).find((i) => i.key === "plan");
  expect(plan.web).toBe("/app/billing");
  expect(plan.app).toBeNull();
});

test("agency pages are for managers and the owner; a team lead gets Team only; usage is for every work role", () => {
  for (const role of ["manager", "owner"]) for (const k of ["dashboard", "sources", "winloss", "access", "team"]) expect(itemsOf(role)).toContain(k);
  expect(itemsOf("team_lead")).toContain("team");
  for (const k of ["dashboard", "sources", "winloss", "access"]) expect(itemsOf("team_lead")).not.toContain(k);
  for (const k of ["dashboard", "sources", "winloss", "access", "team"]) expect(itemsOf("broker")).not.toContain(k);
  for (const role of ["broker", "team_lead", "manager", "owner"]) expect(itemsOf(role)).toContain("usage");
});

test("the product owner (crm) has the tracking pages and its own account items only", () => {
  const crm = Nav.forBroker(who("broker"), {}); // a plain broker for contrast
  expect(crm.groups.some((g) => g.key === "platform")).toBe(false);
  const cfg = require("../../config");
  const spy = jest.spyOn(require("../../lib/authz"), "isCrmOwner").mockReturnValue(true);
  try {
    const nav = Nav.forBroker(who("owner"));
    expect(nav.role).toBe("crm");
    expect(nav.tabs.map((t) => t.key)).toEqual(["owner", "agencies", "money", "problems", "more"]);
    expect(nav.tabs.map((t) => t.web)).toEqual(["/app/owner", "/app/owner?tab=agencies", "/app/owner?tab=money", "/app/owner?tab=problems", "/app/more"]);
    expect(nav.groups.map((g) => g.key)).toEqual(["notifications", "settings", "platform"]);
    expect(nav.groups.find((g) => g.key === "platform").items.map((i) => i.key)).toEqual(["owner", "ownermap", "ownerqueue", "ownerlibrary", "searchreview"]);
  } finally {
    spy.mockRestore();
  }
  expect(typeof cfg.getConfig).toBe("function");
});

test("items on the bar are flagged so More can leave them out", () => {
  const nav = Nav.forBroker(who("broker"));
  const flat = nav.groups.flatMap((g) => g.items);
  expect(flat.find((i) => i.key === "leads").onBar).toBe(true);
  expect(flat.find((i) => i.key === "units").onBar).toBe(true);
  expect(flat.find((i) => i.key === "map").onBar).toBe(false);
});

test("every item has Arabic and English text, one group, a web path or an app screen, and a unique key", () => {
  const keys = new Set();
  for (const i of Nav.ITEMS) {
    expect(keys.has(i.key)).toBe(false);
    keys.add(i.key);
    expect(i.label.ar).toBeTruthy();
    expect(i.label.en).toBeTruthy();
    expect(Nav.GROUPS.map((g) => g.key)).toContain(i.group);
    expect(Boolean(i.web || i.app)).toBe(true);
    for (const r of i.roles) expect(Nav.ROLES).toContain(r);
  }
});

test("every icon the menu names exists on the website", () => {
  const missing = Nav.iconNames().filter((n) => !PATHS[n]);
  expect(missing).toEqual([]);
});

test("the roles are told apart: admin and manager are managers, an unknown role is a broker", () => {
  expect(Nav.roleOf(who("admin"))).toBe("manager");
  expect(Nav.roleOf(who("Manager"))).toBe("manager");
  expect(Nav.roleOf(who("team_lead"))).toBe("team_lead");
  expect(Nav.roleOf(who("whatever"))).toBe("broker");
  expect(Nav.roleOf(null)).toBe("broker");
});

test("Compare sits under Units (Inventory), and the Projects hub also opens prices and the assistant on projects", () => {
  const nav = Nav.forBroker(who("manager"));
  expect(nav.groups.find((g) => g.key === "inventory").items.map((i) => i.key)).toContain("compare");
  expect(nav.groups.find((g) => g.key === "search").items.map((i) => i.key)).not.toContain("compare");
  expect(nav.hubExtras.projects.map((x) => [x.key, x.web])).toEqual([["insights", "/app/insights"], ["ask", "/app/ask?mode=primary"]]);
  // Every item belongs to exactly one section.
  const all = Nav.SECTIONS.flatMap((s) => s[3]);
  expect(new Set(all).size).toBe(all.length);
  expect(Nav.ITEMS.every((i) => all.includes(i.key))).toBe(true);
});

const rowsOf = (role, surface) => Nav.forBroker(who(role)).groups.flatMap((g) => g.items).filter((i) => i[surface] && !i.onBar && !i.inside).map((i) => i.key);

test("the rows under More per role (approved 2026-12-23)", () => {
  const broker = ["add", "review", "coldcalls", "requests", "owners", "confirm", "projects", "map", "insights", "links", "deals", "settings"];
  const manager = ["add", "review", "calendar", "coldcalls", "requests", "units", "owners", "confirm", "ads", "import", "projects", "map", "insights", "links", "deals", "winloss", "settings", "plan"];
  expect(rowsOf("broker", "web")).toEqual(broker);
  expect(rowsOf("broker", "app")).toEqual(broker);
  expect(rowsOf("team_lead", "web")).toEqual(["add", "review", "calendar", ...broker.slice(2)]);
  expect(rowsOf("manager", "web")).toEqual(manager);
  expect(rowsOf("owner", "web")).toEqual(manager);
  expect(rowsOf("manager", "app")).toEqual(manager.filter((k) => k !== "plan").map((k) => (k === "import" ? "waimport" : k)));
  expect(rowsOf("data_entry", "web")).toEqual(["review", "coldcalls", "confirm", "import", "insights", "settings"]);
});

test("a folded page is always under a page the person has, on the same surface, that is not folded itself", () => {
  for (const role of ["broker", "team_lead", "manager", "owner", "data_entry"]) {
    const items = Nav.forBroker(who(role)).groups.flatMap((g) => g.items);
    for (const i of items.filter((x) => x.inside && x.inside !== "bell")) {
      const parent = items.find((x) => x.key === i.inside);
      expect(parent).toBeTruthy();
      expect(parent.inside).toBeNull();
      for (const surface of ["web", "app"]) if (i[surface]) expect(parent[surface]).toBeTruthy();
    }
  }
});
