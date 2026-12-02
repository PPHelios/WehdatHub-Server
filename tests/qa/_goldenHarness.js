// tests/qa/_goldenHarness.js — Shared PGlite harness + golden seed helper for tests/qa/*.test.js
"use strict";

jest.mock("../../lib/whatsapp", () => require("../harness/fake-whatsapp"));
jest.mock("../../lib/ai", () => require("../harness/fake-ai"));
jest.mock("../../lib/supabase", () => require("../harness/fake-supabase"));

const request = require("supertest");
const { createHarness, closeHarness } = require("../harness/app");
const WebAuth = require("../../lib/webAuth");
const { seedGolden, verifyGolden } = require("../../scripts/seed-golden");

const FIXED_NOW = new Date("2026-12-25T10:00:00+02:00");

async function bootGolden({ now = new Date() } = {}) {
  const h = await createHarness();
  const seeded = await seedGolden(h.pool, { now });
  const tokens = {};
  async function token(key) {
    if (tokens[key]) return tokens[key];
    const b = seeded.actors[key];
    const code = await WebAuth.issueLoginCode(h.pool, { id: b.id, agency_id: b.agency_id });
    const res = await request(h.app.app).post("/api/v1/auth/code/verify").send({ phone: b.phone_normalized, code });
    tokens[key] = res.body.token;
    return tokens[key];
  }
  const get = async (key, url) => request(h.app.app).get(url).set("Authorization", `Bearer ${await token(key)}`);
  const post = async (key, url, body = {}) => request(h.app.app).post(url).set("Authorization", `Bearer ${await token(key)}`).send(body);
  return { h, seeded, token, get, post, close: () => closeHarness() };
}

module.exports = { FIXED_NOW, bootGolden, verifyGolden };
