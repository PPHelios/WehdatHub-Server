// tests/api/aqarPrimeProjects.test.js — Integration tests for /api/v1/catalogue and /api/v1/ask/results against the Aqar Prime large
// dataset (21 projects, including notes-only and incomplete-offer projects).
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const { seedLarge } = require("../../scripts/seed-aqar-prime-large");

jest.setTimeout(180000);

let h;
let agencyId;
let token;
const NOW = new Date("2026-12-12T10:00:00Z");

beforeAll(async () => {
  h = await createHarness();
  agencyId = h.AGENCY_A;
  await seedLarge(h.pool, agencyId, { now: NOW });
  const manager = (await h.query("SELECT id, agency_id, phone_normalized FROM brokers WHERE agency_id = $1 AND role = 'manager' LIMIT 1", [agencyId]))[0];
  const code = await WebAuth.issueLoginCode(h.pool, { id: manager.id, agency_id: manager.agency_id });
  token = (await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: manager.phone_normalized.slice(1), code })).body.token;
});
afterAll(() => closeHarness());

const get = (path, query = {}) => request(h.app.app).get(path).query(query).set("Authorization", `Bearer ${token}`);

describe("Aqar Prime large: /api/v1/catalogue", () => {
  test("returns all 21 projects with offers_count matching offers while keeping existing response shape", async () => {
    const r = await get("/api/v1/catalogue");
    expect(r.status).toBe(200);
    expect(r.body.projects.total).toBe(21);
    expect(r.body.projects.items[0]).toHaveProperty("offers_count");
    expect(r.body.projects.items[0].offers_count).toBe(r.body.projects.items[0].offers);
  });

  test("budget filter falls back to project_offers even when projects.price_from is NULL", async () => {
    const r10 = await get("/api/v1/catalogue", { max: "10000000" });
    expect(r10.status).toBe(200);
    expect(r10.body.projects.total).toBeGreaterThan(0);

    const r50 = await get("/api/v1/catalogue", { max: "50000000" });
    expect(r50.body.projects.total).toBe(19); // 19 of 21 projects have priced offers; 2 have no offers and no price_from
  });

  test("combined bedrooms + maxPrice checks the same offer row", async () => {
    const r = await get("/api/v1/catalogue", { bed: "3", max: "5000000" });
    expect(r.status).toBe(200);
    const ids = r.body.projects.items.map((p) => p.id);
    // One offer must be within budget and be 3 bedrooms, or give no count while its project lists 3 (FIX_PLAN 4.12).
    if (ids.length) {
      const check = await h.query(
        `SELECT DISTINCT o.project_id FROM project_offers o JOIN projects p ON p.id = o.project_id
          WHERE o.agency_id = $1 AND o.project_id = ANY($2::uuid[]) AND o.price <= 5000000
            AND (o.bedrooms = 3 OR (o.bedrooms IS NULL AND 3 = ANY(p.bedroom_options)))`,
        [agencyId, ids]
      );
      expect(check.map((x) => x.project_id).sort()).toEqual([...ids].sort());
    }
  });

  test("multi-word and normalized Arabic search finds projects", async () => {
    const ar = await get("/api/v1/catalogue", { q: "اليجريا كايرو" });
    expect(ar.status).toBe(200);
    expect(ar.body.projects.items.map((p) => p.name_en)).toContain("Allegria");

    const en = await get("/api/v1/catalogue", { q: "allegria cairo" });
    expect(en.status).toBe(200);
    expect(en.body.projects.items.map((p) => p.name_en)).toContain("Allegria");
  });
});

describe("Aqar Prime large: /api/v1/ask/results", () => {
  test("Arabic بمقدم 10% على 8 سنين parses down payment % and years without leaking بمقدم into place_terms", async () => {
    const r = await get("/api/v1/ask/results", { q: "شقة في الشيخ زايد بمقدم 10% على 8 سنين" });
    expect(r.status).toBe(200);
    const placeChip = r.body.chips.find((c) => c.key === "place");
    expect(placeChip?.value?.place_terms || []).not.toContain("بمقدم");
    expect(r.body.chips.some((c) => c.key === "down")).toBe(true);
    expect(r.body.chips.some((c) => c.key === "years")).toBe(true);
    expect(r.body.chips.some((c) => c.key === "type")).toBe(true);
  });

  test("property type chip filters strictly and exposes removable type chip", async () => {
    const withType = await get("/api/v1/ask/results", { q: "فيلا في التجمع" });
    expect(withType.status).toBe(200);
    expect(withType.body.chips.map((c) => c.key)).toContain("type");
    // Every exact offer returned must be a villa
    for (const p of withType.body.projects) {
      for (const o of p.offers) expect(o.type).toMatch(/villa|فيلا/i);
    }
    const dropped = await get("/api/v1/ask/results", { q: "فيلا في التجمع", drop: "type" });
    expect(dropped.body.chips.map((c) => c.key)).not.toContain("type");
    expect(dropped.body.total_projects).toBeGreaterThanOrEqual(withType.body.total_projects);
  });

  test("incomplete/unstructured projects return in incomplete_projects instead of being silently dropped", async () => {
    const r = await get("/api/v1/ask/results", { q: "شقة 3 غرف في التجمع اقل من 15 مليون" });
    expect(r.status).toBe(200);
    expect(r.body).toHaveProperty("total_incomplete");
    expect(Array.isArray(r.body.incomplete_projects)).toBe(true);
    // Exact results and incomplete results never overlap
    const exactIds = new Set(r.body.projects.map((p) => p.id));
    for (const inc of r.body.incomplete_projects) {
      expect(exactIds.has(inc.id)).toBe(false);
      expect(inc.missing.length).toBeGreaterThan(0);
    }
  });
});
